// Pure data model, visual specs, enrichment, summary, and heatmap sorting helpers
// for Research Mode's Research Graph and Concept Heatmap.

import { extractCitationTitle } from './citationSearch.js'
import { citationSource } from './referenceRanking.js'

export const NODE_TYPE_ORDER = ['paper', 'concept', 'tag', 'note', 'figure']

export const NODE_TYPE_SPECS = {
  paper: {
    type: 'paper',
    shape: 'ellipse',
    colorVar: '--rg-node-paper',
    fallback: '#3987e5',
    icon: 'fileText',
    defaultVisible: true,
    labelKey: 'common:researchGraph.nodeType.paper',
  },
  concept: {
    type: 'concept',
    shape: 'diamond',
    colorVar: '--rg-node-concept',
    fallback: '#d97706',
    icon: 'lightbulb',
    defaultVisible: true,
    labelKey: 'common:researchGraph.nodeType.concept',
  },
  tag: {
    type: 'tag',
    shape: 'pill',
    colorVar: '--rg-node-tag',
    fallback: '#b86b52',
    icon: 'tag',
    defaultVisible: true,
    labelKey: 'common:researchGraph.nodeType.tag',
  },
  note: {
    type: 'note',
    shape: 'round-rectangle',
    colorVar: '--rg-node-note',
    fallback: '#5b7aa6',
    icon: 'edit3',
    defaultVisible: false,
    labelKey: 'common:researchGraph.nodeType.note',
  },
  figure: {
    type: 'figure',
    shape: 'triangle',
    colorVar: '--rg-node-figure',
    fallback: '#199e70',
    icon: 'image',
    defaultVisible: false,
    labelKey: 'common:researchGraph.nodeType.figure',
  },
}

export const EDGE_TYPE_ORDER = [
  'user_link',
  'citation',
  'bib_coupling',
  'same_domain',
  'same_method',
  'suggested_link',
  'category',
  'similar_to',
  'has_concept',
  'tagged_with',
  'notes_on',
  'shows_figure',
]

export const USER_LINK_RELATIONS = ['related', 'extends', 'contrasts', 'baseline']

export const GRAPH_LENS_ORDER = ['landscape', 'lineage', 'activity', 'full']

export const COLOR_BY_MODES = ['folder', 'domain', 'method', 'status']

export const DEFAULT_PHYSICS_CONFIG = {
  centerForce: 0.34,
  repelForce: 0.78,
  linkForce: 0.45,
  linkDistance: 168,
  nodeScale: 1.0,
  textFadeThreshold: 0.52,
  showArrows: true,
}

// How strongly two papers are linked, 0-100: the AI relevance of a citation, or the score of an
// automatic link. Null for links that nothing has rated.
export function paperEdgeStrength({ relevance, score }) {
  const value = relevance ?? (score ?? NaN) * 100
  return Number.isFinite(value) ? Math.round(value) : null
}

export const EDGE_TYPE_SPECS = {
  user_link: {
    type: 'user_link',
    lineStyle: 'solid',
    arrow: true,
    curved: true,
    colorVar: '--control-accent',
    fallback: '#3987e5',
    labelKey: 'common:researchGraph.edgeType.user_link',
  },
  citation: {
    type: 'citation',
    lineStyle: 'solid',
    arrow: true,
    curved: false,
    colorVar: '--rg-edge-citation',
    fallback: '#64748b',
    labelKey: 'common:researchGraph.edgeType.citation',
  },
  bib_coupling: {
    type: 'bib_coupling',
    lineStyle: 'dashed',
    arrow: false,
    curved: false,
    colorVar: '--rg-edge-bib-coupling',
    fallback: '#0891b2',
    labelKey: 'common:researchGraph.edgeType.bib_coupling',
  },
  same_domain: {
    type: 'same_domain',
    lineStyle: 'dashed',
    arrow: false,
    curved: false,
    colorVar: '--rg-edge-domain',
    fallback: '#0d9488',
    labelKey: 'common:researchGraph.edgeType.same_domain',
  },
  same_method: {
    type: 'same_method',
    lineStyle: 'dashed',
    arrow: false,
    curved: true,
    colorVar: '--rg-edge-method',
    fallback: '#d97706',
    labelKey: 'common:researchGraph.edgeType.same_method',
  },
  suggested_link: {
    type: 'suggested_link',
    lineStyle: 'dashed',
    arrow: false,
    curved: true,
    colorVar: '--rg-edge-suggested',
    fallback: '#8b5cf6',
    labelKey: 'common:researchGraph.edgeType.suggested_link',
  },
  category: {
    type: 'category',
    lineStyle: 'dashed',
    arrow: false,
    curved: false,
    colorVar: '--rg-edge-category',
    fallback: '#64748b',
    labelKey: 'common:researchGraph.edgeType.category',
  },
  similar_to: {
    type: 'similar_to',
    lineStyle: 'dashed',
    arrow: false,
    curved: true,
    colorVar: '--rg-node-concept',
    fallback: '#d97706',
    labelKey: 'common:researchGraph.edgeType.similar_to',
  },
  has_concept: {
    type: 'has_concept',
    lineStyle: 'dotted',
    arrow: false,
    curved: false,
    colorVar: '--rg-edge-default',
    fallback: '#94a3b8',
    labelKey: 'common:researchGraph.edgeType.has_concept',
  },
  tagged_with: {
    type: 'tagged_with',
    lineStyle: 'dotted',
    arrow: false,
    curved: false,
    colorVar: '--rg-node-tag',
    fallback: '#b86b52',
    labelKey: 'common:researchGraph.edgeType.tagged_with',
  },
  notes_on: {
    type: 'notes_on',
    lineStyle: 'dotted',
    arrow: false,
    curved: false,
    colorVar: '--rg-node-note',
    fallback: '#5b7aa6',
    labelKey: 'common:researchGraph.edgeType.notes_on',
  },
  shows_figure: {
    type: 'shows_figure',
    lineStyle: 'dotted',
    arrow: false,
    curved: false,
    colorVar: '--rg-node-figure',
    fallback: '#199e70',
    labelKey: 'common:researchGraph.edgeType.shows_figure',
  },
}

export function createDefaultNodeTypeVisibility() {
  return Object.fromEntries(
    NODE_TYPE_ORDER.map(type => [type, Boolean(NODE_TYPE_SPECS[type].defaultVisible)]),
  )
}

export function createDefaultEdgeTypeVisibility() {
  return Object.fromEntries(EDGE_TYPE_ORDER.map(type => [type, true]))
}

export function truncateNodeLabel(label, maxLen = 24) {
  const clean = String(label || '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`
}

function parseHexToRgba(hex) {
  const raw = String(hex || '').trim()
  if (!raw.startsWith('#')) return null
  const h = raw.slice(1)
  if (h.length === 3 || h.length === 4) {
    const r = parseInt(h[0] + h[0], 16)
    const g = parseInt(h[1] + h[1], 16)
    const b = parseInt(h[2] + h[2], 16)
    const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1
    return [r, g, b, a]
  }
  if (h.length === 6 || h.length === 8) {
    const r = parseInt(h.slice(0, 2), 16)
    const g = parseInt(h.slice(2, 4), 16)
    const b = parseInt(h.slice(4, 6), 16)
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
    return [r, g, b, a]
  }
  return null
}

function parseRgbString(str) {
  const match = String(str || '')
    .trim()
    .match(/^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i)
  if (!match) return null
  const r = Math.max(0, Math.min(255, Math.round(Number(match[1]))))
  const g = Math.max(0, Math.min(255, Math.round(Number(match[2]))))
  const b = Math.max(0, Math.min(255, Math.round(Number(match[3]))))
  let a = 1
  if (match[4] !== undefined) {
    a = match[4].endsWith('%') ? parseFloat(match[4]) / 100 : parseFloat(match[4])
    if (!Number.isFinite(a)) a = 1
  }
  return [r, g, b, Math.max(0, Math.min(1, a))]
}

function rgbToHex(r, g, b) {
  const clamp = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`
}

/**
 * Convert CSS color strings (including 8-digit #rrggbbaa / 4-digit #rgba / rgba())
 * into an opaque 6-digit #rrggbb color guaranteed valid in Cytoscape 3.x.
 * Semi-transparent colors are alpha-composited over bgBaseHex.
 */
export function normalizeCytoscapeColor(value, fallback = '#64748b', bgBaseHex = '#ffffff') {
  const parsed = parseHexToRgba(value) || parseRgbString(value)
  if (!parsed || parsed.some(v => !Number.isFinite(v))) {
    const fb = parseHexToRgba(fallback) || parseRgbString(fallback)
    return fb ? rgbToHex(fb[0], fb[1], fb[2]) : '#64748b'
  }
  const [r, g, b, a] = parsed
  if (a >= 0.995) return rgbToHex(r, g, b)
  const bg = parseHexToRgba(bgBaseHex) || parseRgbString(bgBaseHex) || [255, 255, 255, 1]
  return rgbToHex(
    r * a + bg[0] * (1 - a),
    g * a + bg[1] * (1 - a),
    b * a + bg[2] * (1 - a),
  )
}

export function nodeShapeSvg(shape, color, size = 12) {
  const safeColor = color || 'currentColor'
  const s = Number(size) || 12
  if (shape === 'diamond') {
    return `<svg class="rg-shape-svg" width="${s}" height="${s}" viewBox="0 0 14 14" aria-hidden="true"><polygon points="7,1 13,7 7,13 1,7" fill="${safeColor}"/></svg>`
  }
  if (shape === 'triangle') {
    return `<svg class="rg-shape-svg" width="${s}" height="${s}" viewBox="0 0 14 14" aria-hidden="true"><polygon points="7,1.5 13,12.5 1,12.5" fill="${safeColor}"/></svg>`
  }
  if (shape === 'round-rectangle') {
    return `<svg class="rg-shape-svg" width="${s}" height="${s}" viewBox="0 0 14 14" aria-hidden="true"><rect x="2" y="2" width="10" height="10" rx="2.5" fill="${safeColor}"/></svg>`
  }
  if (shape === 'pill') {
    return `<svg class="rg-shape-svg" width="${Math.round(s * 1.25)}" height="${s}" viewBox="0 0 18 14" aria-hidden="true"><rect x="1" y="3" width="16" height="8" rx="4" fill="${safeColor}"/></svg>`
  }
  if (shape === 'hexagon') {
    return `<svg class="rg-shape-svg" width="${s}" height="${s}" viewBox="0 0 14 14" aria-hidden="true"><polygon points="7,1 12.5,4 12.5,10 7,13 1.5,10 1.5,4" fill="none" stroke="${safeColor}" stroke-width="1.6" stroke-dasharray="2.2 1.4"/></svg>`
  }
  return `<svg class="rg-shape-svg" width="${s}" height="${s}" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" fill="${safeColor}"/></svg>`
}

export function edgeSampleSvg(spec, color) {
  const safeColor = color || 'currentColor'
  const dash = spec.lineStyle === 'dashed' ? '4 2.5' : spec.lineStyle === 'dotted' ? '1.5 2.5' : ''
  const dashAttr = dash ? ` stroke-dasharray="${dash}"` : ''
  if (spec.curved) {
    return `<svg class="rg-edge-svg" width="24" height="12" viewBox="0 0 24 12" fill="none" aria-hidden="true"><path d="M2 9 Q12 1 22 9" stroke="${safeColor}" stroke-width="1.6" stroke-linecap="round"${dashAttr}/></svg>`
  }
  if (spec.arrow) {
    return `<svg class="rg-edge-svg" width="24" height="12" viewBox="0 0 24 12" fill="none" aria-hidden="true"><line x1="2" y1="6" x2="17" y2="6" stroke="${safeColor}" stroke-width="1.6" stroke-linecap="round"${dashAttr}/><polygon points="22,6 16,2.8 16,9.2" fill="${safeColor}"/></svg>`
  }
  return `<svg class="rg-edge-svg" width="24" height="12" viewBox="0 0 24 12" fill="none" aria-hidden="true"><line x1="2" y1="6" x2="22" y2="6" stroke="${safeColor}" stroke-width="1.6" stroke-linecap="round"${dashAttr}/></svg>`
}

/**
 * Enrich raw graph nodes/edges with semantic degree, normalized importance (0..10),
 * hub markers for semantic zoom, concise labels, and reading/favorite state.
 */
export function enrichGraphElements(graphData, { favoriteIds = new Set(), memoCountByDoc = {} } = {}) {
  const rawNodes = Array.isArray(graphData?.nodes) ? graphData.nodes : []
  const rawEdges = Array.isArray(graphData?.edges) ? graphData.edges : []

  const semanticDegree = new Map()
  const totalDegree = new Map()
  const conceptPaperCount = new Map()
  const citationDegree = new Map()

  const inc = (map, key, delta = 1) => map.set(key, (map.get(key) || 0) + delta)

  for (const edge of rawEdges) {
    if (!edge?.source || !edge?.target) continue
    inc(totalDegree, edge.source)
    inc(totalDegree, edge.target)
    if (edge.type === 'shows_figure' || edge.type === 'notes_on') continue
    inc(semanticDegree, edge.source)
    inc(semanticDegree, edge.target)
    if (edge.type === 'citation') {
      inc(citationDegree, edge.source)
      inc(citationDegree, edge.target)
    }
    if (edge.type === 'has_concept') {
      if (String(edge.target).startsWith('concept:')) inc(conceptPaperCount, edge.target)
      else if (String(edge.source).startsWith('concept:')) inc(conceptPaperCount, edge.source)
    }
  }

  const rawPaperScores = []
  const rawConceptScores = []
  const citedByOthers = new Set()
  for (const edge of rawEdges) {
    if (edge?.type === 'citation' && edge.source && edge.target && edge.source !== edge.target) {
      citedByOthers.add(edge.target)
    }
  }

  const interimNodes = rawNodes.map(node => {
    const id = node.id
    const deg = semanticDegree.get(id) || 0
    const allDeg = totalDegree.get(id) || 0
    let rawScore = deg

    if (node.type === 'paper') {
      rawScore = deg + (citationDegree.get(id) || 0) * 1.5
      rawPaperScores.push({ id, score: rawScore })
    } else if (node.type === 'concept') {
      const papers = conceptPaperCount.get(id) || 0
      const questions = Number(node.question_count || 0)
      rawScore = papers * 2 + questions + deg * 0.5
      rawConceptScores.push({ id, score: rawScore })
    }

    const isRead = node.type === 'paper' ? Boolean(node.read) : false
    const isFavorite = node.type === 'paper' && node.doc_id ? favoriteIds.has(node.doc_id) : false
    const memoCount = node.type === 'paper'
      ? Math.max(Number(node.memo_count || 0), Number(memoCountByDoc[node.doc_id] || 0))
      : 0
    const hasNotes = node.type === 'paper' ? memoCount > 0 : false
    const readingSeconds = node.type === 'paper' ? Number(node.reading_seconds || 0) : 0
    const highlightCount = node.type === 'paper' ? Number(node.highlight_count || 0) : 0
    const questionCount = Number(node.question_count || 0)
    const activityScore = node.type === 'paper'
      ? computePaperActivityScore({
          read: isRead,
          reading_seconds: readingSeconds,
          memo_count: memoCount,
          highlight_count: highlightCount,
          question_count: questionCount,
          pages_read: Number(node.pages_read || 0),
        })
      : 0
    const primaryTopic = node.type === 'paper' ? extractPrimaryTopic(node) : null
    const paperDomain = node.type === 'paper' ? extractPaperDomain(node) : null
    const paperMethod = node.type === 'paper' ? extractPaperMethod(node) : null
    const isUnreadPrerequisite = node.type === 'paper' && !isRead && citedByOthers.has(id)
    const isBridge = node.type === 'concept' || node.type === 'tag'
      ? (node.type === 'concept' ? (conceptPaperCount.get(id) || 0) >= 2 : deg >= 2)
      : true

    return {
      ...node,
      memo_count: node.type === 'paper' ? memoCount : node.memo_count,
      semanticDegree: deg,
      totalDegree: allDeg,
      paperCount: node.type === 'concept' ? (conceptPaperCount.get(id) || 0) : undefined,
      rawImportance: rawScore,
      activityScore,
      primaryTopic,
      paperDomain,
      paperMethod,
      isBridge,
      isUnreadPrerequisite,
      shortLabel: truncateNodeLabel(node.label, node.type === 'paper' ? 24 : 20),
      isRead,
      isFavorite,
      hasNotes,
    }
  })

  const maxPaper = Math.max(1, ...rawPaperScores.map(p => p.score))
  const maxConcept = Math.max(1, ...rawConceptScores.map(c => c.score))

  // Top hub papers (up to 6) and hub concepts (up to 6) get low-zoom labels.
  const hubPaperIds = new Set(
    [...rawPaperScores]
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.min(6, rawPaperScores.length))
      .map(p => p.id),
  )
  const hubConceptIds = new Set(
    [...rawConceptScores]
      .filter(c => c.score >= 2)
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map(c => c.id),
  )

  const nodes = interimNodes.map(node => {
    let importance = 0
    let isHub = false
    if (node.type === 'paper') {
      importance = Math.round((node.rawImportance / maxPaper) * 10 * 10) / 10
      isHub = hubPaperIds.has(node.id)
    } else if (node.type === 'concept') {
      importance = Math.round((node.rawImportance / maxConcept) * 10 * 10) / 10
      isHub = hubConceptIds.has(node.id)
    } else if (node.type === 'tag') {
      importance = Math.min(10, node.semanticDegree * 2)
    }
    return {
      ...node,
      importance,
      isHub,
    }
  })

  return {
    nodes,
    edges: rawEdges.map(edge => ({ ...edge })),
    folders: Array.isArray(graphData?.folders) ? graphData.folders.map(f => ({ ...f })) : [],
    sync_status: graphData?.sync_status ? { ...graphData.sync_status } : null,
  }
}

/**
 * Compute graph-wide summary metrics for the left Overview card and unselected
 * right-panel Graph Summary Brief.
 */
export function computeGraphSummary(graphData) {
  const nodes = Array.isArray(graphData?.nodes) ? graphData.nodes : []
  const edges = Array.isArray(graphData?.edges) ? graphData.edges : []

  const nodeCounts = Object.fromEntries(NODE_TYPE_ORDER.map(t => [t, 0]))
  const edgeCounts = Object.fromEntries(EDGE_TYPE_ORDER.map(t => [t, 0]))
  const clusterTopics = new Set()

  const semanticDegree = new Map()
  const paperToPaperDegree = new Map()
  const conceptPapers = new Map()

  const inc = (map, key) => map.set(key, (map.get(key) || 0) + 1)

  for (const node of nodes) {
    if (nodeCounts[node.type] !== undefined) nodeCounts[node.type]++
  }

  for (const edge of edges) {
    if (edgeCounts[edge.type] !== undefined) edgeCounts[edge.type]++
    if (edge.type === 'category' && edge.category) clusterTopics.add(edge.category)
    if (edge.type === 'same_domain' && edge.shared_domain) clusterTopics.add(`domain:${edge.shared_domain}`)
    if (edge.type === 'same_method' && edge.shared_method) clusterTopics.add(`method:${edge.shared_method}`)
    if (edge.type !== 'shows_figure' && edge.type !== 'notes_on') {
      inc(semanticDegree, edge.source)
      inc(semanticDegree, edge.target)
    }
    if (
      edge.type === 'citation' ||
      edge.type === 'bib_coupling' ||
      edge.type === 'same_domain' ||
      edge.type === 'same_method' ||
      edge.type === 'category'
    ) {
      inc(paperToPaperDegree, edge.source)
      inc(paperToPaperDegree, edge.target)
    }
    if (edge.type === 'has_concept') {
      if (String(edge.target).startsWith('concept:')) inc(conceptPapers, edge.target)
      else if (String(edge.source).startsWith('concept:')) inc(conceptPapers, edge.source)
    }
  }

  const hubConcepts = nodes
    .filter(n => n.type === 'concept')
    .map(n => {
      const paperCount = conceptPapers.get(n.id) || 0
      const questionCount = Number(n.question_count || 0)
      return {
        id: n.id,
        label: n.label,
        paperCount,
        questionCount,
        score: paperCount * 2 + questionCount,
      }
    })
    .sort((a, b) => b.score - a.score || b.paperCount - a.paperCount || String(a.label || '').localeCompare(String(b.label || '')))
    .slice(0, 5)

  const hubPapers = nodes
    .filter(n => n.type === 'paper' && (semanticDegree.get(n.id) || 0) > 0)
    .map(n => ({
      id: n.id,
      docId: n.doc_id,
      label: n.label,
      degree: semanticDegree.get(n.id) || 0,
      paperLinks: paperToPaperDegree.get(n.id) || 0,
      isRead: Boolean(n.read || n.isRead),
    }))
    .sort((a, b) => b.degree - a.degree || b.paperLinks - a.paperLinks || String(a.label || '').localeCompare(String(b.label || '')))
    .slice(0, 3)

  const isolatedPapers = nodes
    .filter(n => n.type === 'paper' && (semanticDegree.get(n.id) || 0) === 0)
    .map(n => ({ id: n.id, docId: n.doc_id, label: n.label }))

  return {
    nodeCounts,
    edgeCounts,
    totalEdges: edges.length,
    clusterCount: clusterTopics.size,
    hubConcepts,
    hubPapers,
    isolatedPapers,
  }
}

function cosineSimilarity(vecA, vecB) {
  let dot = 0
  let magA = 0
  let magB = 0
  for (let i = 0; i < vecA.length; i++) {
    const a = vecA[i] || 0
    const b = vecB[i] || 0
    dot += a * b
    magA += a * a
    magB += b * b
  }
  if (magA === 0 || magB === 0) return 0
  return dot / (Math.sqrt(magA) * Math.sqrt(magB))
}

function greedySimilarityOrder(items, vectorForItem) {
  if (items.length <= 2) return [...items]
  const vectors = items.map(vectorForItem)
  const totals = vectors.map(v => v.reduce((sum, x) => sum + x, 0))
  let startIdx = 0
  for (let i = 1; i < totals.length; i++) {
    if (totals[i] > totals[startIdx]) startIdx = i
  }
  const visited = new Set([startIdx])
  const order = [startIdx]
  while (order.length < items.length) {
    const prevVec = vectors[order[order.length - 1]]
    let bestIdx = -1
    let bestSim = -1
    for (let i = 0; i < items.length; i++) {
      if (visited.has(i)) continue
      const sim = cosineSimilarity(prevVec, vectors[i])
      if (sim > bestSim || (sim === bestSim && (bestIdx === -1 || totals[i] > totals[bestIdx]))) {
        bestSim = sim
        bestIdx = i
      }
    }
    visited.add(bestIdx)
    order.push(bestIdx)
  }
  return order.map(idx => items[idx])
}

/**
 * Classify a Concept Heatmap concept into Research Graph's Domain vs Methodology axis.
 * Returns 'domain' | 'method' | 'other'.
 */
export function classifyHeatmapConceptAxis(concept) {
  const axis = String(concept?.axis || '').trim().toLowerCase()
  if (axis === 'domain' || axis === 'method') return axis
  const kind = String(concept?.kind || '').trim().toLowerCase()
  if (kind === 'task' || kind === 'dataset') return 'domain'
  if (kind === 'method' || kind === 'theory') return 'method'
  return 'other'
}

function readHeatmapPaperAxis(paper, axis) {
  if (!paper) return ''
  if (axis === 'domain') {
    return String(paper.domain || paper.domains?.[0] || '').trim()
  }
  if (axis === 'method') {
    return String(paper.method || paper.methods?.[0] || '').trim()
  }
  return ''
}

function compareOptionalLabel(a, b) {
  if (a && !b) return -1
  if (!a && b) return 1
  return a.localeCompare(b)
}

/**
 * Sort and optionally axis-filter Concept Heatmap rows/columns non-destructively.
 * sortMode: 'default' | 'cluster' | 'domain' | 'method' | 'category' | 'concept'
 * axisFilter: 'all' | 'domain' | 'method'
 */
export function sortHeatmapMatrix(
  data,
  { sortMode = 'default', sortConceptId = null, axisFilter = 'all' } = {},
) {
  const normalizedAxis = (axisFilter === 'domain' || axisFilter === 'method') ? axisFilter : 'all'
  const allConcepts = Array.isArray(data?.concepts) ? [...data.concepts] : []
  const concepts = normalizedAxis === 'all'
    ? allConcepts
    : allConcepts.filter(c => classifyHeatmapConceptAxis(c) === normalizedAxis)
  const papers = Array.isArray(data?.papers) ? [...data.papers] : []
  const rawCells = Array.isArray(data?.cells) ? data.cells : []
  const visibleConceptIds = new Set(concepts.map(c => String(c.concept_id)))
  const cells = normalizedAxis === 'all'
    ? rawCells
    : rawCells.filter(cell => visibleConceptIds.has(String(cell.concept_id)))

  const scoreMap = new Map()
  const paperTotal = new Map()
  for (const cell of cells) {
    const key = `${cell.doc_id}:${cell.concept_id}`
    const val = Number(cell.score || 0)
    scoreMap.set(key, val)
    paperTotal.set(cell.doc_id, (paperTotal.get(cell.doc_id) || 0) + val)
  }

  if (sortMode === 'concept' && sortConceptId != null) {
    const targetId = String(sortConceptId)
    papers.sort((a, b) => {
      const sa = scoreMap.get(`${a.doc_id}:${targetId}`) || 0
      const sb = scoreMap.get(`${b.doc_id}:${targetId}`) || 0
      if (sb !== sa) return sb - sa
      const ta = paperTotal.get(a.doc_id) || 0
      const tb = paperTotal.get(b.doc_id) || 0
      if (tb !== ta) return tb - ta
      return String(a.title || '').localeCompare(String(b.title || ''))
    })
    return { concepts, papers, cells }
  }

  if (sortMode === 'domain' || sortMode === 'method') {
    const primaryAxis = sortMode
    const secondaryAxis = sortMode === 'domain' ? 'method' : 'domain'
    papers.sort((a, b) => {
      const primaryCmp = compareOptionalLabel(
        readHeatmapPaperAxis(a, primaryAxis),
        readHeatmapPaperAxis(b, primaryAxis),
      )
      if (primaryCmp !== 0) return primaryCmp
      const secondaryCmp = compareOptionalLabel(
        readHeatmapPaperAxis(a, secondaryAxis),
        readHeatmapPaperAxis(b, secondaryAxis),
      )
      if (secondaryCmp !== 0) return secondaryCmp
      const totalDiff = (paperTotal.get(b.doc_id) || 0) - (paperTotal.get(a.doc_id) || 0)
      if (totalDiff !== 0) return totalDiff
      return String(a.title || '').localeCompare(String(b.title || ''))
    })
    if (normalizedAxis === 'all') {
      const axisRank = primaryAxis === 'domain'
        ? { domain: 0, method: 1, other: 2 }
        : { method: 0, domain: 1, other: 2 }
      concepts.sort((a, b) => (
        (axisRank[classifyHeatmapConceptAxis(a)] ?? 2) -
        (axisRank[classifyHeatmapConceptAxis(b)] ?? 2)
      ))
    }
    return { concepts, papers, cells }
  }

  if (sortMode === 'category') {
    papers.sort((a, b) => {
      const ca = (a.category || '').trim()
      const cb = (b.category || '').trim()
      if (ca && !cb) return -1
      if (!ca && cb) return 1
      const cmp = ca.localeCompare(cb)
      if (cmp !== 0) return cmp
      return (paperTotal.get(b.doc_id) || 0) - (paperTotal.get(a.doc_id) || 0)
    })
    return { concepts, papers, cells }
  }

  if (sortMode === 'cluster') {
    const orderedPapers = greedySimilarityOrder(
      papers,
      paper => concepts.map(c => scoreMap.get(`${paper.doc_id}:${c.concept_id}`) || 0),
    )
    const orderedConcepts = greedySimilarityOrder(
      concepts,
      concept => orderedPapers.map(p => scoreMap.get(`${p.doc_id}:${concept.concept_id}`) || 0),
    )
    return { concepts: orderedConcepts, papers: orderedPapers, cells }
  }

  return { concepts, papers, cells }
}

const ROLE_TO_PAPER_TAGS_FIELD = {
  primary_topic: 'primary_topics',
  domain: 'domains',
  method: 'methods',
}

function readTagItemName(item) {
  if (!item) return ''
  if (typeof item === 'string') return item.trim()
  if (typeof item === 'object' && typeof item.name === 'string') return item.name.trim()
  return ''
}

/**
 * Extract structured paper tags grouped by ontology role (`primary_topic`,
 * `domain`, `method`) plus legacy `categories` fallback for papers without v2 tags.
 */
export function extractStructuredTagGroups(nodes) {
  const groups = {
    primary_topic: new Set(),
    domain: new Set(),
    method: new Set(),
    legacy: new Set(),
  }

  for (const node of nodes || []) {
    if (node.type === 'tag' && node.label) {
      const role = groups[node.role] ? node.role : 'legacy'
      groups[role].add(String(node.label).trim())
      continue
    }
    if (node.type !== 'paper') continue
    const pt = node.paper_tags
    let hasStructured = false
    if (pt && typeof pt === 'object') {
      for (const [role, field] of Object.entries(ROLE_TO_PAPER_TAGS_FIELD)) {
        for (const item of pt[field] || []) {
          const name = readTagItemName(item)
          if (name) {
            groups[role].add(name)
            hasStructured = true
          }
        }
      }
    }
    if (!hasStructured) {
      for (const cat of node.categories || []) {
        const name = String(cat || '').trim()
        if (name) groups.legacy.add(name)
      }
    }
  }

  const sortAlpha = set => [...set].sort((a, b) => a.localeCompare(b))
  return {
    primary_topic: sortAlpha(groups.primary_topic),
    domain: sortAlpha(groups.domain),
    method: sortAlpha(groups.method),
    legacy: sortAlpha(groups.legacy),
  }
}

/**
 * Compute visible node IDs for a structured tag filter (`"role::name"` or legacy `"name"`).
 * Keeps matching papers AND their direct 1-hop neighbors so unrelated concepts/tags/figures
 * never float orphaned on canvas. Returns null when no tag filter is active.
 */
export function computeTagFilteredSubgraphIds(graphData, filterValue) {
  if (!filterValue || filterValue === 'all') return null
  const nodes = Array.isArray(graphData?.nodes) ? graphData.nodes : []
  const edges = Array.isArray(graphData?.edges) ? graphData.edges : []

  let role = 'legacy'
  let name = String(filterValue)
  if (name.includes('::')) {
    const idx = name.indexOf('::')
    role = name.slice(0, idx)
    name = name.slice(idx + 2)
  }

  const matchingTagNodeIds = new Set(
    nodes
      .filter(n => n.type === 'tag' && n.label === name && (role === 'legacy' || n.role === role))
      .map(n => n.id),
  )

  const matchingPaperIds = new Set()
  for (const node of nodes) {
    if (node.type !== 'paper') continue
    const pt = node.paper_tags
    if (role !== 'legacy' && pt && typeof pt === 'object') {
      const fields = role === 'domain'
        ? ['domains', 'subdomains']
        : role === 'method'
          ? ['methods', 'specific_methods']
          : [ROLE_TO_PAPER_TAGS_FIELD[role]].filter(Boolean)
      const matched = fields.some(field =>
        (pt[field] || []).some(item => readTagItemName(item) === name),
      )
      if (matched) {
        matchingPaperIds.add(node.id)
        continue
      }
    }
    if (role === 'domain' && (node.paperDomain || extractPaperDomain(node)) === name) {
      matchingPaperIds.add(node.id)
      continue
    }
    if (role === 'method' && (node.paperMethod || extractPaperMethod(node)) === name) {
      matchingPaperIds.add(node.id)
      continue
    }
    if (role === 'legacy' && (node.categories || []).includes(name)) {
      matchingPaperIds.add(node.id)
    }
  }

  // Also match papers directly linked to a matching Tag node.
  if (matchingTagNodeIds.size > 0) {
    for (const edge of edges) {
      if (edge.type !== 'tagged_with') continue
      if (matchingTagNodeIds.has(edge.target) && String(edge.source).startsWith('paper:')) {
        matchingPaperIds.add(edge.source)
      } else if (matchingTagNodeIds.has(edge.source) && String(edge.target).startsWith('paper:')) {
        matchingPaperIds.add(edge.target)
      }
    }
  }

  const visibleIds = new Set(matchingPaperIds)
  for (const edge of edges) {
    if (matchingPaperIds.has(edge.source)) visibleIds.add(edge.target)
    if (matchingPaperIds.has(edge.target)) visibleIds.add(edge.source)
  }
  return visibleIds
}

/**
 * Group a paper node's neighbors by actual edge semantics so the detail panel
 * distinguishes outgoing citations, incoming citations, shared primary topics,
 * concepts, tags, notes, and figures.
 */
export function categorizePaperRelations(paperId, neighborNodes, connectedEdges) {
  const nodeById = new Map((neighborNodes || []).map(n => [n.id, n]))
  const buckets = {
    userLinks: [],
    suggestedLinks: [],
    cites: [],
    citedBy: [],
    bibCoupling: [],
    bothAxes: [],
    sameDomain: [],
    sameMethod: [],
    sharedTopic: [],
    concepts: [],
    tags: [],
    notes: [],
    figures: [],
  }
  const seen = Object.fromEntries(Object.keys(buckets).map(k => [k, new Set()]))
  const domainByOther = new Map()
  const methodByOther = new Map()

  for (const edge of connectedEdges || []) {
    const otherId = edge.source === paperId ? edge.target : edge.target === paperId ? edge.source : null
    if (!otherId) continue
    const node = nodeById.get(otherId)
    if (!node) continue

    if (edge.type === 'user_link') {
      const key = `${edge.source}->${edge.target}`
      if (seen.userLinks.has(key)) continue
      seen.userLinks.add(key)
      buckets.userLinks.push({
        node,
        edge,
        direction: edge.source === paperId ? 'outgoing' : 'incoming',
        relation: edge.relation || edge.detail?.relation || 'related',
        note: edge.note || edge.detail?.note || '',
      })
    } else if (edge.type === 'suggested_link') {
      if (seen.suggestedLinks.has(node.id)) continue
      seen.suggestedLinks.add(node.id)
      buckets.suggestedLinks.push({
        node,
        edge,
        axis: edge.axis || 'lexical',
        score: Number(edge.score || 0),
        reason: edge.reason || '',
        sharedDomains: Array.isArray(edge.shared_domains) ? edge.shared_domains : [],
        sharedMethods: Array.isArray(edge.shared_methods) ? edge.shared_methods : [],
        sharedConcepts: Array.isArray(edge.shared_concepts) ? edge.shared_concepts : [],
        sharedTerms: Array.isArray(edge.shared_terms) ? edge.shared_terms : [],
      })
    } else if (edge.type === 'citation') {
      const bucketKey = edge.source === paperId ? 'cites' : 'citedBy'
      if (seen[bucketKey].has(node.id)) continue
      seen[bucketKey].add(node.id)
      const refNum = edge.ref_num ?? edge.detail?.ref_num ?? null
      const relation = edge.relation || edge.detail?.relation || null
      const context = edge.context || edge.detail?.context || ''
      buckets[bucketKey].push({ node, edge, refNum, relation, context })
    } else if (edge.type === 'bib_coupling') {
      if (seen.bibCoupling.has(node.id)) continue
      seen.bibCoupling.add(node.id)
      buckets.bibCoupling.push({
        node,
        edge,
        sharedRefCount: Number(edge.shared_ref_count || 0),
        score: Number(edge.score || 0),
        reason: edge.reason || '',
      })
    } else if (edge.type === 'same_domain') {
      if (!domainByOther.has(node.id)) {
        domainByOther.set(node.id, {
          node,
          edge,
          domain: edge.shared_domain || (Array.isArray(edge.shared_domains) ? edge.shared_domains[0] : '') || '',
          domains: Array.isArray(edge.shared_domains) ? edge.shared_domains : [],
          methods: Array.isArray(edge.shared_methods) ? edge.shared_methods : [],
          axis: edge.axis || 'domain',
          verified: Boolean(edge.verified),
          score: Number(edge.score || 0),
          reason: edge.reason || '',
        })
      }
    } else if (edge.type === 'same_method') {
      if (!methodByOther.has(node.id)) {
        methodByOther.set(node.id, {
          node,
          edge,
          method: edge.shared_method || (Array.isArray(edge.shared_methods) ? edge.shared_methods[0] : '') || '',
          methods: Array.isArray(edge.shared_methods) ? edge.shared_methods : [],
          domains: Array.isArray(edge.shared_domains) ? edge.shared_domains : [],
          axis: edge.axis || 'method',
          verified: Boolean(edge.verified),
          score: Number(edge.score || 0),
          reason: edge.reason || '',
        })
      }
    } else if (edge.type === 'category') {
      if (seen.sharedTopic.has(node.id)) continue
      seen.sharedTopic.add(node.id)
      buckets.sharedTopic.push({ node, edge, topic: edge.category || '' })
    } else if (edge.type === 'has_concept') {
      if (seen.concepts.has(node.id)) continue
      seen.concepts.add(node.id)
      buckets.concepts.push({ node, edge })
    } else if (edge.type === 'tagged_with') {
      if (seen.tags.has(node.id)) continue
      seen.tags.add(node.id)
      buckets.tags.push({ node, edge, role: edge.role || node.role || '' })
    } else if (edge.type === 'notes_on') {
      if (seen.notes.has(node.id)) continue
      seen.notes.add(node.id)
      buckets.notes.push({ node, edge })
    } else if (edge.type === 'shows_figure') {
      if (seen.figures.has(node.id)) continue
      seen.figures.add(node.id)
      buckets.figures.push({ node, edge })
    }
  }

  // Promote papers matching BOTH domain and methodology into `bothAxes` so they aren't duplicated
  const bothIds = new Set()
  for (const [otherId, domEntry] of domainByOther.entries()) {
    const methEntry = methodByOther.get(otherId)
    if (methEntry || domEntry.axis === 'both') {
      bothIds.add(otherId)
      buckets.bothAxes.push({
        node: domEntry.node,
        edge: domEntry.edge,
        domain: domEntry.domain,
        method: methEntry?.method || domEntry.methods[0] || '',
        verified: Boolean(domEntry.verified || methEntry?.verified),
        score: Math.max(domEntry.score, methEntry?.score || 0),
        reason: domEntry.reason || methEntry?.reason || '',
      })
    } else {
      buckets.sameDomain.push(domEntry)
    }
  }
  for (const [otherId, methEntry] of methodByOther.entries()) {
    if (bothIds.has(otherId)) continue
    if (methEntry.axis === 'both') {
      buckets.bothAxes.push({
        node: methEntry.node,
        edge: methEntry.edge,
        domain: methEntry.domains[0] || '',
        method: methEntry.method,
        verified: Boolean(methEntry.verified),
        score: methEntry.score,
        reason: methEntry.reason || '',
      })
    } else {
      buckets.sameMethod.push(methEntry)
    }
  }

  return buckets
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'using',
  'based', 'via', 'towards', 'toward', 'paper', 'papers', 'study', 'method',
  'approach', 'model', 'models', 'learning', 'neural', 'network', 'networks',
])

function extractKeywords(text) {
  const words = String(text || '')
    .toLowerCase()
    .match(/[a-z0-9가-힣]{2,}/g) || []
  const tokens = new Set()
  for (const w of words) {
    if (w.length >= 3 && !STOP_WORDS.has(w)) tokens.add(w)
  }
  return tokens
}

/**
 * Build temporary ghost recommendation nodes and soft edges linking each AI
 * recommended paper to the 1-2 closest papers in the user's library.
 */
export function buildRecommendationGhostElements(recommendations, graphData) {
  const recs = Array.isArray(recommendations) ? recommendations : []
  const nodes = Array.isArray(graphData?.nodes) ? graphData.nodes : []
  const edges = Array.isArray(graphData?.edges) ? graphData.edges : []
  const papers = nodes.filter(n => n.type === 'paper')
  if (recs.length === 0 || papers.length === 0) return { nodes: [], edges: [] }

  const conceptLabelById = new Map(
    nodes.filter(n => n.type === 'concept' || n.type === 'tag').map(n => [n.id, n.label || '']),
  )
  const paperContextTokens = new Map()
  for (const paper of papers) {
    const pieces = [paper.label || '', ...(paper.categories || [])]
    for (const edge of edges) {
      if (edge.source === paper.id && conceptLabelById.has(edge.target)) {
        pieces.push(conceptLabelById.get(edge.target))
      } else if (edge.target === paper.id && conceptLabelById.has(edge.source)) {
        pieces.push(conceptLabelById.get(edge.source))
      }
    }
    paperContextTokens.set(paper.id, extractKeywords(pieces.join(' ')))
  }

  const fallbackPaper = [...papers].sort(
    (a, b) => Number(b.importance || 0) - Number(a.importance || 0),
  )[0]

  const ghostNodes = []
  const ghostEdges = []

  recs.forEach((rec, idx) => {
    const title = String(rec?.title || '').trim()
    if (!title) return
    const recId = `rec:${idx}`
    ghostNodes.push({
      id: recId,
      type: 'recommendation',
      label: title,
      shortLabel: truncateNodeLabel(title, 22),
      reason: rec.reason || '',
      url: rec.url || '',
      year: rec.year ?? null,
      venue: rec.venue || '',
      authors: rec.authors || '',
      isGhost: true,
      importance: 5,
    })

    const recTokens = extractKeywords(`${title} ${rec.reason || ''}`)
    const scored = papers
      .map(paper => {
        const tokens = paperContextTokens.get(paper.id) || new Set()
        let overlap = 0
        recTokens.forEach(tok => { if (tokens.has(tok)) overlap++ })
        return { paper, overlap }
      })
      .filter(s => s.overlap > 0)
      .sort((a, b) => b.overlap - a.overlap || Number(b.paper.importance || 0) - Number(a.paper.importance || 0))
      .slice(0, 2)

    const targets = scored.length > 0 ? scored.map(s => s.paper) : [fallbackPaper]
    targets.forEach((targetPaper, tIdx) => {
      ghostEdges.push({
        id: `rec-edge:${idx}:${tIdx}`,
        source: recId,
        target: targetPaper.id,
        type: 'recommended_for',
        isGhost: true,
      })
    })
  })

  return { nodes: ghostNodes, edges: ghostEdges }
}

/**
 * Temporary nodes for the most related references of one paper that the user does not have yet,
 * each linked to the paper with the reason it is cited.
 */
export function buildRelatedReferenceGhostElements(paperNodeId, ranking) {
  const docId = paperNodeId.replace(/^paper:/, '')
  const nodes = []
  const edges = []
  for (const key of ranking.top || []) {
    const item = ranking.items[key]
    if (item.library_doc_id) continue
    const label = extractCitationTitle(item.text) || item.text
    const id = `ref:${docId}:${key}`
    const evaluation = { evaluated: true, relevance: item.score, relation: item.relation, reason: item.reason, concepts: item.concepts }
    nodes.push({
      id, type: 'recommendation', isGhost: true, label, shortLabel: truncateNodeLabel(label, 22), ...citationSource(item.text, label),
      ...evaluation, rank: item.rank, refKey: key, sourceDocId: docId, linkedDocIds: [docId], url: '', importance: 5,
    })
    edges.push({ source: paperNodeId, target: id, type: 'citation', isGhost: true, ref_num: key, ...evaluation })
  }
  return { nodes, edges }
}

/**
 * Map backend `/library/graph/gaps` items to concrete Cytoscape node IDs.
 */
export function collectGapNodeIds(gaps) {
  const nodeIds = new Set()
  const items = []
  for (const gap of gaps || []) {
    if (!gap || typeof gap !== 'object') continue
    let nodeId = null
    if (gap.type === 'low_question_concept' && gap.concept_id != null) {
      nodeId = `concept:${gap.concept_id}`
    } else if (gap.type === 'no_notes_paper' && gap.doc_id) {
      nodeId = `paper:${gap.doc_id}`
    }
    if (nodeId) {
      nodeIds.add(nodeId)
      items.push({ ...gap, nodeId })
    }
  }
  return { nodeIds, items }
}

export function pushNavHistory(history, index, nodeId, maxLen = 24) {
  if (!nodeId) return { history, index }
  if (index >= 0 && history[index] === nodeId) return { history, index }
  const next = history.slice(0, index + 1)
  next.push(nodeId)
  if (next.length > maxLen) {
    next.splice(0, next.length - maxLen)
  }
  return { history: next, index: next.length - 1 }
}

export function extractPaperDomain(paperNode) {
  const pt = paperNode?.paper_tags
  if (pt && typeof pt === 'object') {
    for (const field of ['domains', 'subdomains', 'primary_topics']) {
      if (Array.isArray(pt[field]) && pt[field].length > 0) {
        const first = pt[field][0]
        const name = typeof first === 'string' ? first : first?.name
        if (name && String(name).trim() && String(name).trim() !== 'Other') return String(name).trim()
      }
    }
  }
  if (Array.isArray(paperNode?.categories) && paperNode.categories.length > 0) {
    const first = String(paperNode.categories[0] || '').trim()
    if (first && first !== 'Other') return first
  }
  return null
}

export function extractPaperMethod(paperNode) {
  const pt = paperNode?.paper_tags
  if (pt && typeof pt === 'object') {
    for (const field of ['methods', 'specific_methods']) {
      if (Array.isArray(pt[field]) && pt[field].length > 0) {
        const first = pt[field][0]
        const name = typeof first === 'string' ? first : first?.name
        if (name && String(name).trim() && String(name).trim() !== 'Other') return String(name).trim()
      }
    }
  }
  return null
}

export function extractPrimaryTopic(paperNode) {
  const pt = paperNode?.paper_tags
  if (pt && typeof pt === 'object' && Array.isArray(pt.primary_topics) && pt.primary_topics.length > 0) {
    const first = pt.primary_topics[0]
    const name = typeof first === 'string' ? first : first?.name
    if (name && String(name).trim()) return String(name).trim()
  }
  if (Array.isArray(paperNode?.categories) && paperNode.categories.length > 0) {
    const first = String(paperNode.categories[0] || '').trim()
    if (first) return first
  }
  return null
}

export function computePaperActivityScore(paper) {
  if (!paper) return 0
  const mins = Math.min(180, Number(paper.reading_seconds || 0) / 60)
  const memos = Number(paper.memo_count || 0)
  const highlights = Number(paper.highlight_count || 0)
  const questions = Number(paper.question_count || 0)
  const pages = Number(paper.pages_read || 0)
  const readBonus = paper.read ? 2.5 : 0
  const raw = readBonus + Math.log1p(mins) * 1.4 + memos * 1.8 + highlights * 0.5 + questions * 1.5 + Math.log1p(pages) * 0.6
  return Math.min(10, Math.round(raw * 10) / 10)
}

export function getLensPreset(lens) {
  if (lens === 'lineage') {
    return {
      nodeTypes: { paper: true, concept: false, tag: false, note: false, figure: false },
      edgeTypes: {
        user_link: true,
        citation: true,
        bib_coupling: true,
        same_domain: false,
        same_method: false,
        suggested_link: false,
        category: false,
        similar_to: false,
        has_concept: false,
        tagged_with: false,
        notes_on: false,
        shows_figure: false,
      },
      hideLeafNodes: true,
    }
  }
  if (lens === 'activity') {
    return {
      nodeTypes: { paper: true, concept: false, tag: false, note: true, figure: false },
      edgeTypes: {
        user_link: true,
        citation: true,
        bib_coupling: true,
        same_domain: true,
        same_method: true,
        suggested_link: false,
        category: false,
        similar_to: false,
        has_concept: false,
        tagged_with: false,
        notes_on: true,
        shows_figure: false,
      },
      hideLeafNodes: true,
    }
  }
  if (lens === 'full') {
    return {
      nodeTypes: { paper: true, concept: true, tag: true, note: true, figure: true },
      edgeTypes: createDefaultEdgeTypeVisibility(),
      hideLeafNodes: false,
    }
  }
  // 'landscape' (default Obsidian Paper Map): clean papers + bridge concepts/tags + domain/method/lineage links
  return {
    nodeTypes: { paper: true, concept: true, tag: true, note: false, figure: false },
    edgeTypes: createDefaultEdgeTypeVisibility(),
    hideLeafNodes: true,
  }
}

const TOPIC_COLOR_PALETTE = [
  '#4f86f7',
  '#e07a5f',
  '#2a9d8f',
  '#c084fc',
  '#e9a825',
  '#38bdf8',
  '#f472b6',
  '#84cc16',
]

function hashStringIdx(str, modulo) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h) % Math.max(1, modulo)
}

/**
 * Compute Obsidian-style paper group colors and legend items by 'folder',
 * 'topic', or 'status'.
 */
export function buildPaperColorGroups(nodes, { colorBy = 'folder', palette = {} } = {}) {
  const papers = (nodes || []).filter(n => n.type === 'paper')
  const colorByNodeId = new Map()
  const groupKeyByNodeId = new Map()
  const groupsMap = new Map()
  const fallbackPaper = palette.paper || '#4f86f7'
  const mutedNeutral = palette.edgeDefault || '#7c8aa5'

  const registerGroup = (key, label, color, filterType, filterValue) => {
    let entry = groupsMap.get(key)
    if (!entry) {
      entry = { key, label, color, count: 0, filterType, filterValue }
      groupsMap.set(key, entry)
    }
    entry.count += 1
    return entry
  }

  for (const p of papers) {
    if (colorBy === 'folder') {
      if (p.folder_id && p.folder_name) {
        const col = normalizeCytoscapeColor(p.folder_color || fallbackPaper, fallbackPaper, palette.bgCanvas || '#111827')
        colorByNodeId.set(p.id, col)
        groupKeyByNodeId.set(p.id, `folder:${p.folder_id}`)
        registerGroup(`folder:${p.folder_id}`, p.folder_name, col, 'folder', p.folder_id)
      } else {
        colorByNodeId.set(p.id, mutedNeutral)
        groupKeyByNodeId.set(p.id, 'folder:__none__')
        registerGroup('folder:__none__', '__unfiled__', mutedNeutral, 'folder', '__none__')
      }
    } else if (colorBy === 'status') {
      if (p.isFavorite) {
        const col = palette.warning || '#d97706'
        colorByNodeId.set(p.id, col)
        groupKeyByNodeId.set(p.id, 'status:favorite')
        registerGroup('status:favorite', '__status_favorite__', col, 'status', 'favorite')
      } else if (p.isRead) {
        const col = palette.success || '#199e70'
        colorByNodeId.set(p.id, col)
        groupKeyByNodeId.set(p.id, 'status:read')
        registerGroup('status:read', '__status_read__', col, 'status', 'read')
      } else if (Number(p.reading_seconds || 0) > 0 || Number(p.pages_read || 0) > 0 || Number(p.memo_count || 0) > 0) {
        const col = palette.accent || '#3987e5'
        colorByNodeId.set(p.id, col)
        groupKeyByNodeId.set(p.id, 'status:reading')
        registerGroup('status:reading', '__status_reading__', col, 'status', 'reading')
      } else {
        colorByNodeId.set(p.id, mutedNeutral)
        groupKeyByNodeId.set(p.id, 'status:unread')
        registerGroup('status:unread', '__status_unread__', mutedNeutral, 'status', 'unread')
      }
    } else if (colorBy === 'method') {
      const method = p.paperMethod || extractPaperMethod(p)
      if (method) {
        const col = TOPIC_COLOR_PALETTE[hashStringIdx(`m:${method}`, TOPIC_COLOR_PALETTE.length)]
        colorByNodeId.set(p.id, col)
        groupKeyByNodeId.set(p.id, `method:${method}`)
        registerGroup(`method:${method}`, method, col, 'method', method)
      } else {
        colorByNodeId.set(p.id, mutedNeutral)
        groupKeyByNodeId.set(p.id, 'method:__none__')
        registerGroup('method:__none__', '__untagged__', mutedNeutral, 'method', '__none__')
      }
    } else if (colorBy === 'domain') {
      const domain = p.paperDomain || extractPaperDomain(p)
      if (domain) {
        const col = TOPIC_COLOR_PALETTE[hashStringIdx(`d:${domain}`, TOPIC_COLOR_PALETTE.length)]
        colorByNodeId.set(p.id, col)
        groupKeyByNodeId.set(p.id, `domain:${domain}`)
        registerGroup(`domain:${domain}`, domain, col, 'domain', domain)
      } else {
        colorByNodeId.set(p.id, mutedNeutral)
        groupKeyByNodeId.set(p.id, 'domain:__none__')
        registerGroup('domain:__none__', '__untagged__', mutedNeutral, 'domain', '__none__')
      }
    } else {
      const topic = p.primaryTopic || extractPrimaryTopic(p)
      if (topic) {
        const col = TOPIC_COLOR_PALETTE[hashStringIdx(topic, TOPIC_COLOR_PALETTE.length)]
        colorByNodeId.set(p.id, col)
        groupKeyByNodeId.set(p.id, `topic:${topic}`)
        registerGroup(`topic:${topic}`, topic, col, 'topic', topic)
      } else {
        colorByNodeId.set(p.id, mutedNeutral)
        groupKeyByNodeId.set(p.id, 'topic:__none__')
        registerGroup('topic:__none__', '__untagged__', mutedNeutral, 'topic', '__none__')
      }
    }
  }

  const groups = [...groupsMap.values()].sort((a, b) => {
    const aMisc = a.key.endsWith(':__none__') ? 1 : 0
    const bMisc = b.key.endsWith(':__none__') ? 1 : 0
    return aMisc - bMisc || b.count - a.count
  })

  return { colorByNodeId, groupKeyByNodeId, groups }
}

/**
 * Compute topological citation lineage levels (foundational cited papers at level 0,
 * follow-up citing papers on higher levels) plus unread prerequisite mapping.
 */
export function computeCitationLineage(nodes, edges) {
  const papers = (nodes || []).filter(n => n.type === 'paper')
  const paperMap = new Map(papers.map(p => [p.id, p]))
  const citedBy = new Map(papers.map(p => [p.id, new Set()]))
  const cites = new Map(papers.map(p => [p.id, new Set()]))

  for (const e of edges || []) {
    if (e?.type !== 'citation') continue
    if (!paperMap.has(e.source) || !paperMap.has(e.target) || e.source === e.target) continue
    // citation edge: source (newer citing paper) -> target (older cited paper)
    cites.get(e.source).add(e.target)
    citedBy.get(e.target).add(e.source)
  }

  const citedPaperIds = new Set()
  for (const p of papers) {
    if (cites.get(p.id).size > 0 || citedBy.get(p.id).size > 0) citedPaperIds.add(p.id)
  }

  const levels = new Map()
  const roots = [...citedPaperIds].filter(id => cites.get(id).size === 0)
  const seeds = roots.length > 0
    ? roots
    : [...citedPaperIds].sort((a, b) => cites.get(a).size - cites.get(b).size).slice(0, 1)

  const queue = []
  for (const id of seeds) {
    levels.set(id, 0)
    queue.push(id)
  }
  while (queue.length > 0) {
    const cur = queue.shift()
    const curLvl = levels.get(cur) || 0
    for (const nextId of citedBy.get(cur) || []) {
      const nextLvl = curLvl + 1
      if (!levels.has(nextId) || (nextLvl > levels.get(nextId) && nextLvl <= papers.length)) {
        levels.set(nextId, nextLvl)
        queue.push(nextId)
      }
    }
  }

  const maxCitedLevel = levels.size > 0 ? Math.max(...levels.values()) : -1
  const unlinkedLevel = maxCitedLevel + 1
  for (const p of papers) {
    if (!levels.has(p.id)) levels.set(p.id, unlinkedLevel)
  }

  const unreadPrerequisiteIds = new Set()
  const prerequisitesByPaper = new Map()
  for (const p of papers) {
    const prereqs = [...cites.get(p.id)]
      .map(id => paperMap.get(id))
      .filter(Boolean)
    prerequisitesByPaper.set(p.id, prereqs)
    for (const pre of prereqs) {
      if (!pre.isRead && !pre.read) unreadPrerequisiteIds.add(pre.id)
    }
  }

  return { levels, unreadPrerequisiteIds, prerequisitesByPaper, maxLevel: unlinkedLevel }
}

/**
 * Compute Obsidian Local Graph neighborhood around `centerId` within `depth` hops.
 */
export function computeLocalSubgraph(nodes, edges, centerId, depth = 1) {
  const validNodeIds = new Set((nodes || []).map(n => n.id))
  if (!centerId || !validNodeIds.has(centerId)) {
    return { nodeIds: new Set(), edgeIndices: new Set() }
  }
  const adj = new Map()
  ;(edges || []).forEach((e, idx) => {
    if (!e?.source || !e?.target || !validNodeIds.has(e.source) || !validNodeIds.has(e.target)) return
    if (!adj.has(e.source)) adj.set(e.source, [])
    if (!adj.has(e.target)) adj.set(e.target, [])
    adj.get(e.source).push({ next: e.target, idx })
    adj.get(e.target).push({ next: e.source, idx })
  })

  const visited = new Set([centerId])
  let frontier = [centerId]
  const maxDepth = Math.max(1, Math.min(3, Number(depth) || 1))
  for (let step = 0; step < maxDepth; step++) {
    const nextFrontier = []
    for (const cur of frontier) {
      for (const { next } of adj.get(cur) || []) {
        if (!visited.has(next)) {
          visited.add(next)
          nextFrontier.push(next)
        }
      }
    }
    frontier = nextFrontier
    if (frontier.length === 0) break
  }

  const edgeIndices = new Set()
  ;(edges || []).forEach((e, idx) => {
    if (visited.has(e.source) && visited.has(e.target)) edgeIndices.add(idx)
  })
  return { nodeIds: visited, edgeIndices }
}

/**
 * Priority-sorted 2D bounding-box label culling.
 * Guarantees zero overlapping text labels on screen at any zoom level.
 * Each candidate: { id, x, y, width, height, priority, forceShow? }.
 * Returns the subset of candidates that fit without colliding.
 */
export function placeLabelsWithoutOverlap(candidates, { padX = 10, padY = 6 } = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) return []
  const sorted = [...candidates].sort((a, b) => (b.priority || 0) - (a.priority || 0))
  const placed = []
  const boxes = []

  for (const cand of sorted) {
    const halfW = (Number(cand.width) || 0) / 2 + padX
    const halfH = (Number(cand.height) || 0) / 2 + padY
    const box = {
      x1: cand.x - halfW,
      y1: cand.y - halfH,
      x2: cand.x + halfW,
      y2: cand.y + halfH,
    }
    if (!cand.forceShow) {
      let overlaps = false
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i]
        if (box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1) {
          overlaps = true
          break
        }
      }
      if (overlaps) continue
    }
    boxes.push(box)
    placed.push(cand)
  }
  return placed
}

/**
 * Collect the focused node, ranked related papers, and associated graph data
 * (concepts, tags, notes, figures, user links, citations) for the Research Graph
 * right-sidebar AI Q&A context.
 */
export function collectGraphChatContext(graphData, nodeId = null, { maxRelatedPapers = 5, activeNode = null, excluded = null } = {}) {
  const nodes = Array.isArray(graphData?.nodes) ? graphData.nodes : []
  const edges = Array.isArray(graphData?.edges) ? graphData.edges : []
  const nodeById = new Map(nodes.map(n => [n.id, n]))
  const paperNodes = nodes.filter(n => n.type === 'paper')
  const paperByDocId = new Map(paperNodes.map(p => [p.doc_id, p]))

  const focusNode = activeNode || (nodeId ? nodeById.get(nodeId) : null) || null

  // Index edges for fast neighborhood & 2-hop shared concept/tag lookups
  const conceptToPaperIds = new Map()
  const paperToConceptIds = new Map()
  const similarConceptMap = new Map()
  const tagToPaperIds = new Map()
  const paperToTagEntries = new Map()
  const paperToNotes = new Map()
  const paperToFigures = new Map()
  const directPaperEdges = new Map() // paperId -> [{ otherId, edge, direction }]

  const pushMapList = (map, key, val) => {
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(val)
  }

  for (const e of edges) {
    if (!e?.source || !e?.target) continue
    const { source, target, type } = e
    if (type === 'has_concept') {
      pushMapList(conceptToPaperIds, target, source)
      pushMapList(paperToConceptIds, source, target)
    } else if (type === 'similar_to') {
      pushMapList(similarConceptMap, source, target)
      pushMapList(similarConceptMap, target, source)
    } else if (type === 'tagged_with') {
      pushMapList(tagToPaperIds, target, source)
      pushMapList(paperToTagEntries, source, { tagId: target, role: e.role || 'legacy' })
    } else if (type === 'notes_on') {
      const noteNode = nodeById.get(source)
      if (noteNode) pushMapList(paperToNotes, target, noteNode)
    } else if (type === 'shows_figure') {
      const figNode = nodeById.get(source)
      if (figNode) pushMapList(paperToFigures, target, figNode)
    } else if (
      type === 'user_link' ||
      type === 'citation' ||
      type === 'bib_coupling' ||
      type === 'same_domain' ||
      type === 'same_method' ||
      type === 'category' ||
      type === 'suggested_link'
    ) {
      pushMapList(directPaperEdges, source, { otherId: target, edge: e, direction: 'out' })
      pushMapList(directPaperEdges, target, { otherId: source, edge: e, direction: 'in' })
    }
  }

  const collectRelatedPapersForPaper = (centerPaperId) => {
    const candidates = new Map() // paperId -> entry
    const addCandidate = (otherPaperId, score, relationType, detail = '') => {
      if (!otherPaperId || otherPaperId === centerPaperId) return
      const pNode = nodeById.get(otherPaperId)
      if (!pNode || pNode.type !== 'paper' || !pNode.doc_id) return
      let entry = candidates.get(otherPaperId)
      if (!entry) {
        entry = {
          docId: pNode.doc_id,
          nodeId: pNode.id,
          label: pNode.label || pNode.doc_id,
          year: pNode.year || null,
          importance: Number(pNode.importance || 0),
          score: 0,
          relationType,
          relationDetail: detail,
          reasons: [],
        }
        candidates.set(otherPaperId, entry)
      }
      if (score > entry.score) {
        entry.score = score
        entry.relationType = relationType
        entry.relationDetail = detail
      } else {
        entry.score = Math.min(200, entry.score + Math.round(score * 0.15))
      }
      const reasonKey = `${relationType}:${detail}`
      if (!entry.reasons.some(r => `${r.type}:${r.detail}` === reasonKey)) {
        entry.reasons.push({ type: relationType, detail })
      }
    }

    // 1. Direct edges: user_link, citation, bib_coupling, same_domain, same_method, category, suggested_link
    const directDomainSeen = new Set()
    const directMethodSeen = new Set()
    for (const item of directPaperEdges.get(centerPaperId) || []) {
      const { otherId, edge, direction } = item
      if (edge.type === 'user_link') {
        addCandidate(otherId, 100, 'user_link', edge.relation || 'related')
      } else if (edge.type === 'citation') {
        addCandidate(
          otherId,
          85,
          direction === 'out' ? 'cites' : 'cited_by',
          edge.ref_num != null ? `[${edge.ref_num}]` : '',
        )
      } else if (edge.type === 'bib_coupling') {
        addCandidate(otherId, 78, 'bib_coupling', edge.shared_ref_count ? `${edge.shared_ref_count}` : '')
      } else if (edge.type === 'same_domain') {
        directDomainSeen.add(otherId)
        const baseScore = edge.axis === 'both' ? 82 : (edge.verified ? 74 : 68)
        const relType = edge.axis === 'both' ? 'domain_and_method' : 'same_domain'
        addCandidate(otherId, baseScore, relType, edge.shared_domain || '')
      } else if (edge.type === 'same_method') {
        directMethodSeen.add(otherId)
        const baseScore = edge.axis === 'both' ? 82 : (edge.verified ? 70 : 64)
        const relType = edge.axis === 'both' ? 'domain_and_method' : 'same_method'
        addCandidate(otherId, baseScore, relType, edge.shared_method || '')
      } else if (edge.type === 'category') {
        addCandidate(otherId, 52, 'category', edge.category || '')
      } else if (edge.type === 'suggested_link') {
        addCandidate(otherId, 55, 'suggested_link', edge.reason || '')
      }
    }
    for (const pid of directDomainSeen) {
      if (directMethodSeen.has(pid)) {
        const entry = candidates.get(pid)
        if (entry && entry.score < 84 && entry.relationType !== 'user_link' && entry.relationType !== 'cites' && entry.relationType !== 'cited_by') {
          entry.score = Math.max(entry.score, 82)
          entry.relationType = 'domain_and_method'
        }
      }
    }

    // 2. Shared concepts (direct + 1-hop similar_to concepts)
    const centerConceptIds = new Set(paperToConceptIds.get(centerPaperId) || [])
    const expandedConceptIds = new Set(centerConceptIds)
    for (const cid of centerConceptIds) {
      for (const simId of similarConceptMap.get(cid) || []) {
        expandedConceptIds.add(simId)
      }
    }
    const sharedConceptsByPaper = new Map()
    for (const cid of expandedConceptIds) {
      const cNode = nodeById.get(cid)
      const cLabel = cNode?.label || ''
      const isDirect = centerConceptIds.has(cid)
      for (const pid of conceptToPaperIds.get(cid) || []) {
        if (pid === centerPaperId) continue
        if (!sharedConceptsByPaper.has(pid)) sharedConceptsByPaper.set(pid, [])
        if (cLabel && !sharedConceptsByPaper.get(pid).includes(cLabel)) {
          sharedConceptsByPaper.get(pid).push(cLabel)
        }
        addCandidate(pid, isDirect ? 48 : 38, 'shared_concept', cLabel)
      }
    }
    for (const [pid, names] of sharedConceptsByPaper.entries()) {
      const entry = candidates.get(pid)
      if (entry && names.length > 1) {
        entry.score = Math.min(200, entry.score + (names.length - 1) * 8)
        if (entry.relationType === 'shared_concept') {
          entry.relationDetail = names.slice(0, 2).join(', ')
        }
      }
    }

    // 3. Shared structured tags (specific method tags only — never vague primary_topic or broad domain)
    for (const { tagId, role } of paperToTagEntries.get(centerPaperId) || []) {
      if (role !== 'method') continue
      const tNode = nodeById.get(tagId)
      const label = (tNode?.label || '').trim()
      if (!label || label === 'Other' || label === 'Supervised Learning' || label === 'Self-Supervised Learning') continue
      for (const pid of tagToPaperIds.get(tagId) || []) {
        if (pid === centerPaperId) continue
        addCandidate(pid, 34, 'same_method', label)
      }
    }

    return [...candidates.values()]
      .sort((a, b) => b.score - a.score || b.importance - a.importance || a.label.localeCompare(b.label))
      .slice(0, maxRelatedPapers)
  }

  const collectPaperData = (paperId) => {
    const concepts = [...new Set(paperToConceptIds.get(paperId) || [])]
      .map(id => nodeById.get(id))
      .filter(Boolean)
    const tags = [...new Map((paperToTagEntries.get(paperId) || []).map(x => [x.tagId, x])).values()]
      .map(x => {
        const tn = nodeById.get(x.tagId)
        return tn ? { ...tn, role: x.role || tn.role } : null
      })
      .filter(Boolean)
    const notes = paperToNotes.get(paperId) || []
    const figures = paperToFigures.get(paperId) || []
    const userLinks = []
    const cites = []
    const citedBy = []
    for (const item of directPaperEdges.get(paperId) || []) {
      const other = nodeById.get(item.otherId)
      if (!other) continue
      if (item.edge.type === 'user_link') {
        userLinks.push({ targetLabel: other.label, relation: item.edge.relation || 'related', note: item.edge.note || '' })
      } else if (item.edge.type === 'citation') {
        if (item.direction === 'out') cites.push({ label: other.label, refNum: item.edge.ref_num ?? null })
        else citedBy.push({ label: other.label, refNum: item.edge.ref_num ?? null })
      }
    }
    return { concepts, tags, notes, figures, userLinks, cites, citedBy }
  }

  // Case 1: Paper node
  if (focusNode?.type === 'paper' && focusNode.doc_id) {
    // This text names the related papers, so the ones the user took out (`excluded` doc ids) go first.
    const relatedPapers = collectRelatedPapersForPaper(focusNode.id).filter(rp => !excluded?.has(rp.docId))
    const data = collectPaperData(focusNode.id)
    const lines = [`Focused Paper: ${focusNode.label || focusNode.doc_id}`]
    if (relatedPapers.length) {
      lines.push('Related Papers in Graph:')
      relatedPapers.forEach(rp => {
        lines.push(`- ${rp.label} (${rp.relationType}${rp.relationDetail ? `: ${rp.relationDetail}` : ''})`)
      })
    }
    return {
      scope: 'paper',
      focusNode,
      primaryDocId: focusNode.doc_id,
      primaryPaper: focusNode,
      relatedPapers,
      ...data,
      similarConcepts: [],
      graphContextText: lines.join('\n'),
    }
  }

  // Case 2: Note or Figure node -> focus on its parent paper + that paper's related papers
  if ((focusNode?.type === 'note' || focusNode?.type === 'figure') && focusNode.doc_id) {
    const parentPaper = paperByDocId.get(focusNode.doc_id) || nodeById.get(`paper:${focusNode.doc_id}`) || null
    const relatedPapers = parentPaper ? collectRelatedPapersForPaper(parentPaper.id) : []
    const data = parentPaper ? collectPaperData(parentPaper.id) : {
      concepts: [], tags: [], notes: [], figures: [], userLinks: [], cites: [], citedBy: [],
    }
    const lines = [
      focusNode.type === 'note'
        ? `Focused Note (p.${focusNode.page ?? '?'}): ${focusNode.content || focusNode.label || ''}`
        : `Focused Figure/Table (${focusNode.label || ''}, p.${focusNode.page ?? '?'}): ${focusNode.caption || ''}`,
    ]
    if (focusNode.sentence_text) lines.push(`Highlighted Sentence: ${focusNode.sentence_text}`)
    if (parentPaper) lines.push(`Parent Paper: ${parentPaper.label}`)
    return {
      scope: focusNode.type,
      focusNode,
      primaryDocId: focusNode.doc_id,
      primaryPaper: parentPaper,
      relatedPapers,
      ...data,
      similarConcepts: [],
      graphContextText: lines.join('\n'),
    }
  }

  // Case 3: Concept or Tag node
  if (focusNode?.type === 'concept' || focusNode?.type === 'tag') {
    const isConcept = focusNode.type === 'concept'
    const similarConcepts = isConcept
      ? [...new Set(similarConceptMap.get(focusNode.id) || [])].map(id => nodeById.get(id)).filter(Boolean)
      : []
    const directPids = isConcept
      ? (conceptToPaperIds.get(focusNode.id) || [])
      : (tagToPaperIds.get(focusNode.id) || [])
    const paperMap = new Map()
    for (const pid of directPids) {
      const pNode = nodeById.get(pid)
      if (!pNode || pNode.type !== 'paper' || !pNode.doc_id) continue
      paperMap.set(pid, {
        docId: pNode.doc_id,
        nodeId: pNode.id,
        label: pNode.label || pNode.doc_id,
        year: pNode.year || null,
        importance: Number(pNode.importance || 0),
        score: 90,
        relationType: isConcept ? 'has_concept' : 'tagged_with',
        relationDetail: focusNode.label || '',
        reasons: [{ type: isConcept ? 'has_concept' : 'tagged_with', detail: focusNode.label || '' }],
      })
    }
    if (isConcept) {
      for (const sim of similarConcepts) {
        for (const pid of conceptToPaperIds.get(sim.id) || []) {
          if (paperMap.has(pid)) continue
          const pNode = nodeById.get(pid)
          if (!pNode || pNode.type !== 'paper' || !pNode.doc_id) continue
          paperMap.set(pid, {
            docId: pNode.doc_id,
            nodeId: pNode.id,
            label: pNode.label || pNode.doc_id,
            year: pNode.year || null,
            importance: Number(pNode.importance || 0),
            score: 60,
            relationType: 'similar_to',
            relationDetail: sim.label || '',
            reasons: [{ type: 'similar_to', detail: sim.label || '' }],
          })
        }
      }
    }
    const relatedPapers = [...paperMap.values()]
      .sort((a, b) => b.score - a.score || b.importance - a.importance)
      .slice(0, maxRelatedPapers + 1)
    const notes = relatedPapers.flatMap(rp => paperToNotes.get(rp.nodeId) || [])
    const figures = relatedPapers.flatMap(rp => paperToFigures.get(rp.nodeId) || [])
    const lines = [
      `Focused ${isConcept ? 'Concept' : 'Research Tag'}: ${focusNode.label || ''}${focusNode.kind ? ` (${focusNode.kind})` : ''}${focusNode.role ? ` (${focusNode.role})` : ''}`,
    ]
    if (similarConcepts.length) {
      lines.push(`Similar Concepts: ${similarConcepts.map(c => c.label).join(', ')}`)
    }
    return {
      scope: focusNode.type,
      focusNode,
      primaryDocId: null,
      primaryPaper: null,
      relatedPapers,
      concepts: isConcept ? [focusNode, ...similarConcepts] : [],
      tags: isConcept ? [] : [focusNode],
      notes,
      figures,
      userLinks: [],
      cites: [],
      citedBy: [],
      similarConcepts,
      graphContextText: lines.join('\n'),
    }
  }

  // Case 4: Recommendation ghost node
  if (focusNode?.type === 'recommendation') {
    const linkedDocIds = Array.isArray(focusNode.linkedDocIds) ? focusNode.linkedDocIds : []
    const relatedPapers = linkedDocIds
      .map(docId => paperByDocId.get(docId))
      .filter(Boolean)
      .slice(0, maxRelatedPapers + 1)
      .map(pNode => ({
        docId: pNode.doc_id,
        nodeId: pNode.id,
        label: pNode.label || pNode.doc_id,
        year: pNode.year || null,
        importance: Number(pNode.importance || 0),
        score: 80,
        relationType: 'recommended_for',
        relationDetail: '',
        reasons: [{ type: 'recommended_for', detail: '' }],
      }))
    const lines = [
      `Focused Recommended Paper (not yet in library): ${focusNode.label || ''}`,
      focusNode.reason ? `Recommendation Reason: ${focusNode.reason}` : '',
    ].filter(Boolean)
    return {
      scope: 'recommendation',
      focusNode,
      primaryDocId: null,
      primaryPaper: null,
      relatedPapers,
      concepts: [],
      tags: [],
      notes: [],
      figures: [],
      userLinks: [],
      cites: [],
      citedBy: [],
      similarConcepts: [],
      graphContextText: lines.join('\n'),
    }
  }

  // Case 5: Whole graph overview (no node selected)
  const topPapers = [...paperNodes]
    .sort((a, b) => Number(b.importance || 0) - Number(a.importance || 0))
    .slice(0, maxRelatedPapers)
    .map(pNode => ({
      docId: pNode.doc_id,
      nodeId: pNode.id,
      label: pNode.label || pNode.doc_id,
      year: pNode.year || null,
      importance: Number(pNode.importance || 0),
      score: 50,
      relationType: 'overview_hub',
      relationDetail: '',
      reasons: [],
    }))
  const summary = computeGraphSummary(graphData || { nodes: [], edges: [] })
  const overviewConcepts = summary.hubConcepts.slice(0, 8).map(c => ({ id: c.id, label: c.label }))
  const allNotes = nodes.filter(n => n.type === 'note')
  const allFigures = nodes.filter(n => n.type === 'figure')
  const overviewLines = [
    `Whole Research Graph Overview: ${paperNodes.length} papers, ${edges.length} edges.`,
    overviewConcepts.length ? `Top Hub Concepts: ${overviewConcepts.map(c => c.label).join(', ')}` : '',
    summary.isolatedPapers.length ? `Isolated Papers: ${summary.isolatedPapers.length}` : '',
  ].filter(Boolean)
  return {
    scope: 'overview',
    focusNode: null,
    primaryDocId: null,
    primaryPaper: null,
    relatedPapers: topPapers,
    concepts: overviewConcepts,
    tags: nodes.filter(n => n.type === 'tag').slice(0, 8),
    notes: allNotes,
    figures: allFigures,
    userLinks: [],
    cites: [],
    citedBy: [],
    similarConcepts: [],
    graphContextText: overviewLines.join('\n'),
  }
}

/**
 * Compute an intent-driven perspective subgraph around a set of matched nodes
 * (e.g., from search). Includes all matched nodes plus 1-hop connected papers
 * (so matching a concept/tag/note pulls in its papers) and bridge concepts/tags
 * connecting those papers.
 */
export function computeSearchSubgraph(nodes, edges, matchedNodeIds) {
  const validIds = new Set((nodes || []).map(n => n.id))
  const nodeById = new Map((nodes || []).map(n => [n.id, n]))
  const seeds = new Set((matchedNodeIds || []).filter(id => validIds.has(id)))
  if (seeds.size === 0) return new Set()

  const included = new Set(seeds)
  const focusedPapers = new Set()
  for (const id of seeds) {
    const n = nodeById.get(id)
    if (n?.type === 'paper') focusedPapers.add(id)
  }

  // Pull in papers connected directly to matched concepts/tags/notes/figures
  for (const e of edges || []) {
    if (!e?.source || !e?.target) continue
    if (seeds.has(e.source) && validIds.has(e.target)) {
      const targetNode = nodeById.get(e.target)
      if (targetNode?.type === 'paper') {
        included.add(e.target)
        focusedPapers.add(e.target)
      }
    }
    if (seeds.has(e.target) && validIds.has(e.source)) {
      const sourceNode = nodeById.get(e.source)
      if (sourceNode?.type === 'paper') {
        included.add(e.source)
        focusedPapers.add(e.source)
      }
    }
  }

  // Include shared bridge concepts/tags connecting 2+ focused papers
  if (focusedPapers.size >= 2) {
    const bridgeCounts = new Map()
    for (const e of edges || []) {
      if (e?.type !== 'has_concept' && e?.type !== 'tagged_with') continue
      if (focusedPapers.has(e.source) && validIds.has(e.target)) {
        bridgeCounts.set(e.target, (bridgeCounts.get(e.target) || 0) + 1)
      }
    }
    for (const [bridgeId, count] of bridgeCounts.entries()) {
      if (count >= 2) included.add(bridgeId)
    }
  }

  return included
}
