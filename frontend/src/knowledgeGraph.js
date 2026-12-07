import cytoscape from 'cytoscape'
import fcose from 'cytoscape-fcose'
import {
  createDefaultNodeTypeVisibility,
  createDefaultEdgeTypeVisibility,
  normalizeCytoscapeColor,
} from './researchGraphModel.js'

cytoscape.use(fcose)

const SEMANTIC_ZOOM_LOW = 0.72
const SEMANTIC_ZOOM_HIGH = 1.28

export function getGraphPalette(targetEl = null) {
  const el = targetEl || document.body || document.documentElement
  const style = getComputedStyle(el)
  const rootStyle = getComputedStyle(document.documentElement)
  const read = (prop, fallback) =>
    style.getPropertyValue(prop).trim() || rootStyle.getPropertyValue(prop).trim() || fallback

  const isLight = Boolean(document.body?.classList?.contains('light-theme'))
  const defaultBase = isLight ? '#ffffff' : '#0f1219'
  const bgBase = normalizeCytoscapeColor(read('--bg-base', defaultBase), defaultBase, defaultBase)
  const norm = (prop, fallback) => normalizeCytoscapeColor(read(prop, fallback), fallback, bgBase)

  const accent = norm('--control-accent', '#3987e5')
  const success = norm('--success', '#199e70')
  const warning = norm('--warning', '#d97706')
  const error = norm('--error', '#dc2626')
  const borderStrong = norm('--border-strong', isLight ? '#cbd5e1' : '#334155')

  return {
    bgBase,
    bgCanvas: norm('--bg-elevated', isLight ? '#f8fafc' : '#171923'),
    bgPanel: norm('--bg-panel', isLight ? '#ffffff' : '#1e2230'),
    borderStrong,
    textPrimary: norm('--text-primary', isLight ? '#0f172a' : '#f1f5f9'),
    textSecondary: norm('--text-secondary', isLight ? '#475569' : '#cbd5e1'),
    accent,
    success,
    warning,
    error,
    paper: norm('--rg-node-paper', accent),
    concept: norm('--rg-node-concept', warning),
    note: norm('--rg-node-note', isLight ? '#5b7aa6' : '#6e8cb8'),
    figure: norm('--rg-node-figure', success),
    tag: norm('--rg-node-tag', isLight ? '#b86b52' : '#c97a63'),
    edgeCitation: norm('--rg-edge-citation', isLight ? '#64748b' : '#94a3b8'),
    edgeBibCoupling: norm('--rg-edge-bib-coupling', isLight ? '#0891b2' : '#22d3ee'),
    edgeDomain: norm('--rg-edge-domain', isLight ? '#0d9488' : '#2dd4bf'),
    edgeMethod: norm('--rg-edge-method', isLight ? '#d97706' : '#fbbf24'),
    edgeCategory: norm('--rg-edge-category', isLight ? '#64748b' : '#7b8aa0'),
    edgeDefault: norm('--rg-edge-default', isLight ? '#94a3b8' : '#64748b'),
  }
}

export function buildGraphStylesheet(palette) {
  return [
    {
      selector: 'node',
      style: {
        label: '',
        'font-family': 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        'text-events': 'no',
        'transition-property': 'opacity, border-color, border-width, width, height',
        'transition-duration': '160ms',
      },
    },
    {
      selector: 'node[type="paper"]',
      style: {
        shape: 'ellipse',
        'background-color': palette.paper,
        'background-opacity': 0.82,
        width: 'mapData(importance, 0, 10, 20, 34)',
        height: 'mapData(importance, 0, 10, 20, 34)',
        'border-width': 1.5,
        'border-color': palette.bgCanvas,
      },
    },
    {
      selector: 'node[type="paper"][?isRead]',
      style: {
        'background-opacity': 1,
        'border-width': 2.8,
        'border-color': palette.success,
      },
    },
    {
      selector: 'node[type="paper"][?isFavorite]',
      style: {
        'background-opacity': 1,
        'border-width': 3.8,
        'border-style': 'double',
        'border-color': palette.warning,
      },
    },
    {
      selector: 'node[type="concept"]',
      style: {
        shape: 'diamond',
        'background-color': palette.concept,
        width: 'mapData(importance, 0, 10, 16, 28)',
        height: 'mapData(importance, 0, 10, 16, 28)',
        'border-width': 1.2,
        'border-color': palette.bgCanvas,
      },
    },
    {
      selector: 'node[type="note"]',
      style: {
        shape: 'round-rectangle',
        'background-color': palette.note,
        width: 14,
        height: 14,
        'border-width': 1,
        'border-color': palette.bgCanvas,
      },
    },
    {
      selector: 'node[type="figure"]',
      style: {
        shape: 'triangle',
        'background-color': palette.figure,
        width: 15,
        height: 15,
        'border-width': 1,
        'border-color': palette.bgCanvas,
      },
    },
    {
      selector: 'node[type="tag"]',
      style: {
        shape: 'round-rectangle',
        'background-color': palette.tag,
        width: 'mapData(importance, 0, 10, 18, 26)',
        height: 13,
        'border-width': 1,
        'border-color': palette.bgCanvas,
      },
    },
    {
      selector: 'node[type="recommendation"]',
      style: {
        shape: 'hexagon',
        'background-color': palette.bgPanel,
        'background-opacity': 0.92,
        width: 24,
        height: 24,
        'border-width': 2,
        'border-style': 'dashed',
        'border-color': palette.accent,
        label: 'data(shortLabel)',
        'font-size': 10,
        'font-weight': 600,
        color: palette.accent,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 5,
        'text-max-width': '124px',
        'text-wrap': 'ellipsis',
        'text-background-color': palette.bgCanvas,
        'text-background-opacity': 0.9,
        'text-background-padding': '2.5px',
        'text-background-shape': 'roundrectangle',
        'z-index': 15,
      },
    },
    {
      selector: 'edge',
      style: {
        'curve-style': 'bezier',
        opacity: 0.72,
        'transition-property': 'opacity, line-color, width',
        'transition-duration': '160ms',
      },
    },
    {
      selector: 'edge[type="citation"]',
      style: {
        'line-style': 'solid',
        'target-arrow-shape': 'triangle',
        'arrow-scale': 0.85,
        width: 1.5,
        'line-color': palette.edgeCitation,
        'target-arrow-color': palette.edgeCitation,
        opacity: 0.88,
      },
    },
    {
      selector: 'edge[type="bib_coupling"]',
      style: {
        'line-style': 'dashed',
        width: 1.5,
        'line-color': palette.edgeBibCoupling,
        opacity: 0.82,
      },
    },
    {
      selector: 'edge[type="same_domain"]',
      style: {
        'line-style': 'dashed',
        width: 1.6,
        'line-color': palette.edgeDomain,
        opacity: 0.84,
      },
    },
    {
      selector: 'edge[type="same_method"]',
      style: {
        'line-style': 'dashed',
        width: 1.6,
        'line-color': palette.edgeMethod,
        opacity: 0.84,
      },
    },
    {
      selector: 'edge[type="category"]',
      style: {
        'line-style': 'dashed',
        width: 'mapData(weight, 1, 4, 1.1, 2.4)',
        'line-color': palette.edgeCategory,
        opacity: 0.78,
      },
    },
    {
      selector: 'edge[type="has_concept"]',
      style: {
        'line-style': 'dotted',
        width: 1.1,
        'line-color': palette.edgeDefault,
        opacity: 0.65,
      },
    },
    {
      selector: 'edge[type="notes_on"]',
      style: {
        'line-style': 'dotted',
        width: 1.1,
        'line-color': palette.note,
        opacity: 0.68,
      },
    },
    {
      selector: 'edge[type="shows_figure"]',
      style: {
        'line-style': 'dotted',
        width: 1.0,
        'line-color': palette.figure,
        opacity: 0.62,
      },
    },
    {
      selector: 'edge[type="similar_to"]',
      style: {
        'line-style': 'dashed',
        width: 1.4,
        'line-color': palette.concept,
        'curve-style': 'unbundled-bezier',
        'control-point-distances': 18,
        opacity: 0.85,
      },
    },
    {
      selector: 'edge[type="tagged_with"]',
      style: {
        'line-style': 'dotted',
        width: 1.0,
        'line-color': palette.tag,
        opacity: 0.62,
      },
    },
    {
      selector: 'edge[type="recommended_for"]',
      style: {
        'line-style': 'dashed',
        width: 1.3,
        'line-color': palette.accent,
        opacity: 0.65,
      },
    },
    {
      selector: 'node.kg-layer-hidden, edge.kg-layer-hidden',
      style: {
        display: 'none',
      },
    },
    {
      selector: 'node.kg-layer-hidden.kg-focus-revealed, edge.kg-layer-hidden.kg-focus-revealed, node.kg-layer-hidden.kg-search-revealed, edge.kg-layer-hidden.kg-search-revealed, node.kg-layer-hidden.kg-gap-revealed',
      style: {
        display: 'element',
      },
    },
    {
      selector: 'node.kg-filter-hidden, edge.kg-filter-hidden, edge.kg-edge-layer-hidden, node.kg-isolate-hidden, edge.kg-isolate-hidden',
      style: {
        display: 'none',
      },
    },
    {
      selector: 'node.kg-label-visible',
      style: {
        label: 'data(shortLabel)',
        'font-size': 10,
        'font-weight': 500,
        color: palette.textSecondary,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 5,
        'text-max-width': '118px',
        'text-wrap': 'ellipsis',
        'text-background-color': palette.bgCanvas,
        'text-background-opacity': 0.9,
        'text-background-padding': '2.5px',
        'text-background-shape': 'roundrectangle',
        'z-index': 10,
      },
    },
    {
      selector: 'node[type="paper"].kg-label-visible',
      style: {
        'font-size': 10.5,
        'font-weight': 600,
        color: palette.textPrimary,
      },
    },
    {
      selector: 'node.kg-neighbor-label',
      style: {
        label: 'data(shortLabel)',
        'font-size': 10.5,
        'font-weight': 600,
        color: palette.textPrimary,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 5,
        'text-max-width': '132px',
        'text-wrap': 'ellipsis',
        'text-background-color': palette.bgPanel,
        'text-background-opacity': 0.95,
        'text-background-padding': '3px',
        'text-background-shape': 'roundrectangle',
        'text-border-width': 0.75,
        'text-border-color': palette.borderStrong,
        'text-border-opacity': 0.75,
        'z-index': 25,
      },
    },
    {
      selector: '.kg-dimmed',
      style: {
        opacity: 0.14,
      },
    },
    {
      selector: 'node.kg-dimmed',
      style: {
        'text-opacity': 0.12,
      },
    },
    {
      selector: 'node.kg-gap-highlight',
      style: {
        'border-width': 3.5,
        'border-style': 'dashed',
        'border-color': palette.error,
        'underlay-color': palette.warning,
        'underlay-padding': 6,
        'underlay-opacity': 0.24,
        label: 'data(shortLabel)',
        'font-size': 10.5,
        'font-weight': 600,
        color: palette.textPrimary,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 5,
        'text-background-color': palette.bgPanel,
        'text-background-opacity': 0.95,
        'text-background-padding': '3px',
        'text-background-shape': 'roundrectangle',
        'z-index': 35,
      },
    },
    {
      selector: 'node.kg-pinned',
      style: {
        'underlay-color': palette.textPrimary,
        'underlay-padding': 4,
        'underlay-opacity': 0.18,
      },
    },
    {
      selector: 'node[type="paper"]:selected',
      style: {
        'border-width': 3,
        'border-style': 'solid',
        'border-color': palette.accent,
        'underlay-color': palette.accent,
        'underlay-padding': 4,
        'underlay-opacity': 0.16,
      },
    },
    {
      selector: 'node.kg-multi-selected',
      style: {
        opacity: 1,
        'text-opacity': 1,
        'border-width': 3.5,
        'border-style': 'solid',
        'border-color': palette.accent,
        'underlay-color': palette.accent,
        'underlay-padding': 6,
        'underlay-opacity': 0.24,
        'z-index': 45,
      },
    },
    {
      selector: 'edge.kg-edge-selected',
      style: {
        width: 3,
        'line-color': palette.accent,
        'target-arrow-color': palette.accent,
        opacity: 1,
        'z-index': 45,
      },
    },
    {
      selector: 'node.kg-path-node',
      style: {
        'border-width': 3.2,
        'border-style': 'solid',
        'border-color': palette.accent,
        'underlay-color': palette.accent,
        'underlay-padding': 5,
        'underlay-opacity': 0.2,
        label: 'data(shortLabel)',
        'font-size': 10.5,
        'font-weight': 700,
        color: palette.textPrimary,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 5,
        'text-background-color': palette.bgPanel,
        'text-background-opacity': 0.96,
        'text-background-padding': '3px',
        'text-background-shape': 'roundrectangle',
        'text-border-width': 1,
        'text-border-color': palette.accent,
        'text-border-opacity': 0.9,
        'z-index': 55,
      },
    },
    {
      selector: 'edge.kg-path-edge',
      style: {
        width: 3,
        'line-color': palette.accent,
        'target-arrow-color': palette.accent,
        opacity: 1,
        'z-index': 50,
      },
    },
    {
      selector: 'node.kg-selected',
      style: {
        'border-width': 3,
        'border-style': 'solid',
        'border-color': palette.textPrimary,
        label: 'data(shortLabel)',
        'font-size': 11,
        'font-weight': 700,
        color: palette.textPrimary,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 6,
        'text-background-color': palette.bgPanel,
        'text-background-opacity': 0.96,
        'text-background-padding': '3.5px',
        'text-background-shape': 'roundrectangle',
        'text-border-width': 1,
        'text-border-color': palette.textPrimary,
        'text-border-opacity': 0.85,
        'z-index': 40,
      },
    },
    {
      selector: 'node.kg-search-match',
      style: {
        'border-width': 2.8,
        'border-style': 'solid',
        'border-color': palette.success,
        label: 'data(shortLabel)',
        'font-size': 10.5,
        'font-weight': 600,
        color: palette.textPrimary,
        'text-valign': 'bottom',
        'text-halign': 'center',
        'text-margin-y': 5,
        'text-background-color': palette.bgPanel,
        'text-background-opacity': 0.96,
        'text-background-padding': '3px',
        'text-background-shape': 'roundrectangle',
        'text-border-width': 1,
        'text-border-color': palette.success,
        'text-border-opacity': 0.9,
        'z-index': 50,
      },
    },
    {
      selector: 'node.kg-hover',
      style: {
        label: 'data(label)',
        'font-size': 11,
        'font-weight': 600,
        color: palette.textPrimary,
        'text-opacity': 1,
        'text-wrap': 'wrap',
        'text-max-width': '176px',
        'text-valign': 'top',
        'text-halign': 'center',
        'text-margin-y': -7,
        'text-background-color': palette.bgPanel,
        'text-background-opacity': 0.98,
        'text-background-padding': '5px',
        'text-background-shape': 'roundrectangle',
        'text-border-width': 1,
        'text-border-color': palette.borderStrong,
        'text-border-opacity': 1,
        'z-index': 999,
      },
    },
  ]
}

/**
 * Cytoscape 3.x marks styleDirty lazily inside batch/class updates without
 * flushing styleCache['visible']. Call this before reading ele.visible() or :visible.
 */
export function flushGraphStyles(cy) {
  if (!cy || cy.destroyed()) return
  const eles = cy.elements()
  if (typeof eles.dirtyStyleCache === 'function') eles.dirtyStyleCache()
  if (typeof eles.cleanStyle === 'function') eles.cleanStyle()
  else cy.style().update()
}

export function updateSemanticLabels(cy) {
  if (!cy || cy.destroyed()) return
  flushGraphStyles(cy)
  const zoom = cy.zoom()
  cy.batch(() => {
    cy.nodes().forEach(node => {
      if (!node.visible() || node.data('isGhost')) {
        node.removeClass('kg-label-visible')
        return
      }
      const data = node.data()
      let show = false
      if (zoom >= SEMANTIC_ZOOM_HIGH) {
        show = true
      } else if (zoom >= SEMANTIC_ZOOM_LOW) {
        show = data.type === 'paper' || Boolean(data.isHub)
      } else {
        show = Boolean(data.isHub)
      }
      if (show) node.addClass('kg-label-visible')
      else node.removeClass('kg-label-visible')
    })
  })
}

function positionRevealedSatellites(anchorNode, hiddenChildren, baseRadius = 56) {
  if (!anchorNode || !hiddenChildren || hiddenChildren.length === 0) return
  const center = anchorNode.position()
  const count = hiddenChildren.length
  const perRing = 10
  hiddenChildren.forEach((child, idx) => {
    const ring = Math.floor(idx / perRing)
    const indexInRing = idx % perRing
    const totalInRing = Math.min(perRing, count - ring * perRing)
    const radius = baseRadius + ring * 26
    const angle = (Math.PI * 2 * indexInRing) / Math.max(1, totalInRing) - Math.PI / 2 + ring * 0.3
    child.position({
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    })
  })
}

function collectVisibleHopNeighborhood(node, hops = 1) {
  let frontier = node.collection()
  let visited = node.collection()
  for (let step = 0; step < Math.max(1, hops); step++) {
    const incidentEdges = frontier.connectedEdges().filter(e => e.visible())
    const nextNodes = incidentEdges.connectedNodes().filter(n => n.visible())
    visited = visited.union(incidentEdges).union(nextNodes)
    frontier = nextNodes
  }
  return visited
}

export function applyNodeLayerVisibility(
  cy,
  visibleNodeTypes,
  { focusedPaperNode = null, relayout = false, onSelectedHidden = null } = {},
) {
  if (!cy || cy.destroyed()) return
  const visibility = { ...createDefaultNodeTypeVisibility(), ...(visibleNodeTypes || {}) }

  let selectionCleared = false
  cy.batch(() => {
    cy.elements().removeClass('kg-focus-revealed')
    cy.nodes().forEach(node => {
      if (node.data('isGhost')) return
      const type = node.data('type')
      const isVisible = visibility[type] !== false
      if (isVisible) node.removeClass('kg-layer-hidden')
      else node.addClass('kg-layer-hidden')
    })

    const focusPaperVisible =
      focusedPaperNode &&
      focusedPaperNode.length &&
      focusedPaperNode.data('type') === 'paper' &&
      !focusedPaperNode.hasClass('kg-layer-hidden') &&
      !focusedPaperNode.hasClass('kg-filter-hidden')

    if (focusPaperVisible) {
      const hiddenSatellites = focusedPaperNode
        .neighborhood('node')
        .filter(
          n =>
            n.hasClass('kg-layer-hidden') &&
            !n.hasClass('kg-filter-hidden') &&
            (n.data('type') === 'figure' || n.data('type') === 'note'),
        )
      if (hiddenSatellites.length > 0) {
        positionRevealedSatellites(focusedPaperNode, hiddenSatellites)
        hiddenSatellites.addClass('kg-focus-revealed')
        focusedPaperNode.edgesWith(hiddenSatellites).addClass('kg-focus-revealed')
      }
    }

    const selected = cy.nodes('.kg-selected')
    if (selected.length && selected.every(n => n.hasClass('kg-layer-hidden') && !n.hasClass('kg-focus-revealed'))) {
      cy.elements().removeClass('kg-dimmed kg-selected kg-neighbor-label kg-focus-revealed kg-isolate-hidden')
      selectionCleared = true
    }
  })

  flushGraphStyles(cy)

  if (selectionCleared && typeof onSelectedHidden === 'function') {
    onSelectedHidden()
  }

  if (relayout) {
    runGraphLayout(cy, { quality: 'default', animate: true })
  } else {
    updateSemanticLabels(cy)
  }
}

export function applyEdgeLayerVisibility(cy, visibleEdgeTypes) {
  if (!cy || cy.destroyed()) return
  const visibility = { ...createDefaultEdgeTypeVisibility(), ...(visibleEdgeTypes || {}) }
  cy.batch(() => {
    cy.edges().forEach(edge => {
      if (edge.data('isGhost')) return
      const type = edge.data('type')
      if (visibility[type] !== false) edge.removeClass('kg-edge-layer-hidden')
      else edge.addClass('kg-edge-layer-hidden')
    })
  })
  flushGraphStyles(cy)
}

export function applySubgraphFocus(cy, node, { hops = 1, isolate = false } = {}) {
  if (!cy || cy.destroyed() || !node || !node.length) return
  flushGraphStyles(cy)
  const neighborhood = collectVisibleHopNeighborhood(node, hops)

  cy.batch(() => {
    cy.elements().removeClass('kg-selected kg-edge-selected kg-neighbor-label kg-dimmed kg-isolate-hidden kg-path-node kg-path-edge')
    if (isolate) {
      cy.elements().difference(neighborhood).addClass('kg-isolate-hidden')
    } else {
      cy.elements().addClass('kg-dimmed')
      neighborhood.removeClass('kg-dimmed')
    }
    node.addClass('kg-selected')
    neighborhood.nodes().filter(n => n.id() !== node.id()).addClass('kg-neighbor-label')
  })

  flushGraphStyles(cy)
  if (isolate) {
    cy.fit(neighborhood, 54)
  }
  updateSemanticLabels(cy)
}

export function clearSubgraphIsolate(cy) {
  if (!cy || cy.destroyed()) return
  cy.batch(() => {
    cy.elements().removeClass('kg-isolate-hidden')
  })
  flushGraphStyles(cy)
  updateSemanticLabels(cy)
}

export function findAndHighlightShortestPath(cy, startId, endId) {
  if (!cy || cy.destroyed() || !startId || !endId || startId === endId) {
    return { found: false, nodes: [], edges: [] }
  }
  flushGraphStyles(cy)
  const startNode = cy.getElementById(startId)
  const endNode = cy.getElementById(endId)
  if (!startNode.length || !endNode.length || !startNode.visible() || !endNode.visible()) {
    clearPathHighlight(cy)
    return { found: false, nodes: [], edges: [] }
  }

  const realVisible = cy.elements(':visible').filter(ele => !ele.data('isGhost'))
  const dijkstra = realVisible.dijkstra(startNode, () => 1, false)
  const dist = dijkstra.distanceTo(endNode)
  if (!Number.isFinite(dist) || dist === Infinity) {
    clearPathHighlight(cy)
    return { found: false, nodes: [], edges: [] }
  }

  const path = dijkstra.pathTo(endNode)
  const orderedNodes = []
  const orderedEdges = []
  path.forEach(ele => {
    if (ele.isNode()) orderedNodes.push(ele.data())
    else if (ele.isEdge()) orderedEdges.push(ele.data())
  })

  cy.batch(() => {
    cy.elements().removeClass('kg-selected kg-edge-selected kg-neighbor-label kg-path-node kg-path-edge').addClass('kg-dimmed')
    path.removeClass('kg-dimmed')
    path.nodes().addClass('kg-path-node')
    path.edges().addClass('kg-path-edge')
  })
  flushGraphStyles(cy)
  cy.fit(path, 68)
  return { found: true, nodes: orderedNodes, edges: orderedEdges }
}

export function clearPathHighlight(cy) {
  if (!cy || cy.destroyed()) return
  cy.batch(() => {
    cy.elements().removeClass('kg-path-node kg-path-edge kg-dimmed kg-selected kg-edge-selected kg-neighbor-label')
  })
  flushGraphStyles(cy)
  updateSemanticLabels(cy)
}

export function applyKnowledgeGapsHighlight(cy, gapNodeIds) {
  if (!cy || cy.destroyed()) return
  const idSet = gapNodeIds instanceof Set ? gapNodeIds : new Set(gapNodeIds || [])
  cy.batch(() => {
    cy.elements().removeClass('kg-gap-highlight kg-gap-revealed')
    if (idSet.size === 0) return
    idSet.forEach(id => {
      const node = cy.getElementById(id)
      if (!node || !node.length) return
      if (node.hasClass('kg-layer-hidden')) node.addClass('kg-gap-revealed')
      node.addClass('kg-gap-highlight')
    })
  })
  flushGraphStyles(cy)
  const highlighted = cy.nodes('.kg-gap-highlight:visible')
  if (highlighted.length > 0) {
    cy.fit(highlighted, 68)
  }
}

export function clearKnowledgeGapsHighlight(cy) {
  if (!cy || cy.destroyed()) return
  cy.batch(() => {
    cy.elements().removeClass('kg-gap-highlight kg-gap-revealed')
  })
  flushGraphStyles(cy)
  updateSemanticLabels(cy)
}

export function repositionGhostNodes(cy) {
  if (!cy || cy.destroyed()) return
  const ghostNodes = cy.nodes('[?isGhost]')
  if (ghostNodes.length === 0) return
  const byAnchor = new Map()
  ghostNodes.forEach(node => {
    const firstTarget = node.connectedEdges().connectedNodes().filter(n => !n.data('isGhost')).first()
    if (firstTarget && firstTarget.length) {
      const list = byAnchor.get(firstTarget.id()) || { anchor: firstTarget, nodes: [] }
      list.nodes.push(node)
      byAnchor.set(firstTarget.id(), list)
    }
  })
  byAnchor.forEach(({ anchor, nodes }) => {
    positionRevealedSatellites(anchor, nodes, 88)
  })
}

export function setRecommendationGhostElements(cy, ghostData, { onSelectedRemoved = null } = {}) {
  if (!cy || cy.destroyed()) return
  const removedSelected = cy.nodes('[?isGhost].kg-selected').length > 0
  cy.batch(() => {
    cy.elements('[?isGhost]').remove()
    if (removedSelected) {
      cy.elements().removeClass('kg-dimmed kg-selected kg-edge-selected kg-neighbor-label kg-isolate-hidden')
    }
  })
  const ghostNodes = Array.isArray(ghostData?.nodes) ? ghostData.nodes : []
  const ghostEdges = Array.isArray(ghostData?.edges) ? ghostData.edges : []
  if (ghostNodes.length === 0) {
    flushGraphStyles(cy)
    updateSemanticLabels(cy)
    if (removedSelected && typeof onSelectedRemoved === 'function') onSelectedRemoved()
    return
  }

  cy.add([
    ...ghostNodes.map(n => ({ data: n })),
    ...ghostEdges.map(e => ({ data: e })),
  ])

  repositionGhostNodes(cy)
  flushGraphStyles(cy)
  cy.fit(cy.elements(':visible'), 48)
}

export function toggleNodePin(cy, nodeId) {
  if (!cy || cy.destroyed() || !nodeId) return false
  const node = cy.getElementById(nodeId)
  if (!node || !node.length) return false
  if (node.locked()) {
    node.unlock()
    node.removeClass('kg-pinned')
    return false
  }
  node.lock()
  node.addClass('kg-pinned')
  return true
}

export function zoomGraphCentered(cy, factor) {
  if (!cy || cy.destroyed() || !Number.isFinite(factor) || factor <= 0) return
  const current = cy.zoom()
  const next = Math.max(cy.minZoom(), Math.min(cy.maxZoom(), current * factor))
  cy.zoom({
    level: next,
    renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 },
  })
}

export function exportGraphPng(cy, container = null) {
  if (!cy || cy.destroyed()) return null
  const palette = getGraphPalette(container || document.body)
  return cy.png({ full: true, scale: 2, bg: palette.bgCanvas })
}

export function runGraphLayout(
  cy,
  { name = 'fcose', quality = 'default', animate = true, fit = true, focusNodeId = null } = {},
) {
  if (!cy || cy.destroyed()) return null
  flushGraphStyles(cy)
  const visibleElements = cy.elements(':visible').filter(ele => !ele.data('isGhost'))
  const target = visibleElements.length > 0 ? visibleElements : cy.elements()
  if (target.length === 0) return null

  let opts
  if (name === 'lineage') {
    // Citation edges are directed `citing_paper (newer) -> cited_paper (older)`.
    // Place foundational (older/cited) papers at the top (level 0) and follow-up
    // citing papers below (선행 → 후속), anchoring non-paper nodes around their papers.
    const visibleNodes = target.nodes()
    const visiblePapers = visibleNodes.filter('[type="paper"]')
    const citationEdges = target.edges('[type="citation"]')

    const citedBy = new Map() // foundational paperId -> Set<citing paperId>
    const citesCount = new Map() // paperId -> number of visible papers it cites
    visiblePapers.forEach(p => {
      citedBy.set(p.id(), new Set())
      citesCount.set(p.id(), 0)
    })
    citationEdges.forEach(e => {
      const citingId = e.source().id()
      const citedId = e.target().id()
      if (citedBy.has(citedId) && citesCount.has(citingId) && citingId !== citedId) {
        citedBy.get(citedId).add(citingId)
        citesCount.set(citingId, (citesCount.get(citingId) || 0) + 1)
      }
    })

    const citedPaperIds = new Set()
    citationEdges.forEach(e => {
      citedPaperIds.add(e.source().id())
      citedPaperIds.add(e.target().id())
    })

    const levels = new Map()
    const roots = [...citedPaperIds].filter(id => (citesCount.get(id) || 0) === 0)
    const seedRoots = roots.length > 0 ? roots : [...citedPaperIds].sort((a, b) => (citesCount.get(a) || 0) - (citesCount.get(b) || 0)).slice(0, 1)

    const queue = []
    seedRoots.forEach(id => {
      levels.set(id, 0)
      queue.push(id)
    })
    while (queue.length > 0) {
      const curId = queue.shift()
      const curLvl = levels.get(curId) || 0
      const followUps = citedBy.get(curId) || new Set()
      followUps.forEach(nextId => {
        const nextLvl = curLvl + 1
        if (!levels.has(nextId) || (nextLvl > levels.get(nextId) && nextLvl <= visiblePapers.length)) {
          levels.set(nextId, nextLvl)
          queue.push(nextId)
        }
      })
    }

    const maxCitedLevel = levels.size > 0 ? Math.max(...levels.values()) : -1
    const unlinkedLevel = maxCitedLevel + 1
    visiblePapers.forEach(p => {
      if (!levels.has(p.id())) levels.set(p.id(), unlinkedLevel)
    })

    const rowsByLevel = new Map()
    visiblePapers.forEach(p => {
      const lvl = levels.get(p.id()) ?? unlinkedLevel
      if (!rowsByLevel.has(lvl)) rowsByLevel.set(lvl, [])
      rowsByLevel.get(lvl).push(p)
    })

    const positions = {}
    const rowSpacing = 155
    const colSpacing = 165
    ;[...rowsByLevel.keys()].sort((a, b) => a - b).forEach(lvl => {
      const row = rowsByLevel.get(lvl)
      row.sort((a, b) => Number(b.data('importance') || 0) - Number(a.data('importance') || 0))
      const startX = -((row.length - 1) * colSpacing) / 2
      row.forEach((paper, idx) => {
        positions[paper.id()] = paper.locked()
          ? { ...paper.position() }
          : { x: startX + idx * colSpacing, y: lvl * rowSpacing }
      })
    })

    const otherNodes = visibleNodes.filter('[type!="paper"]')
    const satellitesByPaper = new Map()
    const detachedOthers = []
    otherNodes.forEach(n => {
      if (n.locked()) {
        positions[n.id()] = { ...n.position() }
        return
      }
      const linkedPapers = n.connectedEdges().connectedNodes().filter(p => p.data('type') === 'paper' && positions[p.id()])
      if (linkedPapers.length === 1) {
        const pid = linkedPapers[0].id()
        if (!satellitesByPaper.has(pid)) satellitesByPaper.set(pid, [])
        satellitesByPaper.get(pid).push(n)
      } else if (linkedPapers.length > 1) {
        let sx = 0
        let sy = 0
        linkedPapers.forEach(p => {
          sx += positions[p.id()].x
          sy += positions[p.id()].y
        })
        positions[n.id()] = {
          x: sx / linkedPapers.length + ((n.id().length % 5) - 2) * 14,
          y: sy / linkedPapers.length + 44,
        }
      } else {
        detachedOthers.push(n)
      }
    })

    satellitesByPaper.forEach((sats, pid) => {
      const anchor = positions[pid]
      sats.forEach((sat, idx) => {
        const spread = Math.min(Math.PI * 1.4, sats.length * 0.48)
        const angle = sats.length === 1 ? Math.PI / 2 : (Math.PI / 2 - spread / 2) + (spread * idx) / (sats.length - 1)
        const radius = 58 + Math.floor(idx / 6) * 24
        positions[sat.id()] = {
          x: anchor.x + radius * Math.cos(angle),
          y: anchor.y + radius * Math.sin(angle),
        }
      })
    })

    detachedOthers.forEach((n, idx) => {
      positions[n.id()] = {
        x: (idx - (detachedOthers.length - 1) / 2) * 90,
        y: (unlinkedLevel + 1) * rowSpacing,
      }
    })

    opts = {
      name: 'preset',
      positions: node => positions[node.id()] || node.position(),
      animate,
      animationDuration: animate ? 380 : 0,
      fit,
      padding: 48,
    }
  } else if (name === 'concentric') {
    let centerNode = focusNodeId ? target.nodes().getElementById(focusNodeId) : null
    if (!centerNode || !centerNode.length) {
      let best = null
      target.nodes().forEach(n => {
        if (!best || Number(n.data('importance') || 0) > Number(best.data('importance') || 0)) {
          best = n
        }
      })
      centerNode = best
    }
    const distanceMap = new Map()
    if (centerNode && centerNode.length) {
      distanceMap.set(centerNode.id(), 0)
      const queue = [centerNode]
      while (queue.length > 0) {
        const current = queue.shift()
        const d = distanceMap.get(current.id())
        if (d >= 3) continue
        current.neighborhood('node').forEach(nb => {
          if (!distanceMap.has(nb.id())) {
            distanceMap.set(nb.id(), d + 1)
            queue.push(nb)
          }
        })
      }
    }
    opts = {
      name: 'concentric',
      animate,
      animationDuration: animate ? 380 : 0,
      fit,
      padding: 48,
      minNodeSpacing: 34,
      concentric: node => {
        const d = distanceMap.get(node.id())
        if (d === 0) return 100
        if (d === 1) return 70
        if (d === 2) return 40
        if (d === 3) return 20
        return 5 + Number(node.data('importance') || 0)
      },
      levelWidth: () => 15,
    }
  } else {
    opts = {
      name: 'fcose',
      quality,
      animate,
      animationDuration: animate ? 420 : 0,
      fit,
      padding: 44,
      nodeRepulsion: () => 5600,
      idealEdgeLength: edge => {
        const type = edge.data('type')
        if (type === 'citation' || type === 'category') return 95
        if (type === 'shows_figure' || type === 'notes_on') return 58
        return 76
      },
    }
  }

  const layout = target.layout(opts)
  layout.one('layoutstop', () => {
    repositionGhostNodes(cy)
    updateSemanticLabels(cy)
    cy.emit('rg:zoomchange')
  })
  layout.run()
  return layout
}

export function refreshGraphTheme(cy, container = null) {
  if (!cy || cy.destroyed()) return null
  const palette = getGraphPalette(container || document.body)
  cy.style().fromJson(buildGraphStylesheet(palette)).update()
  return palette
}

export function renderKnowledgeGraph(
  container,
  graphData,
  {
    onNodeClick,
    onEdgeClick,
    onCanvasClear,
    onThemeChange,
    onZoomChange,
    onMultiSelectionChange,
    isPathFinderActive,
    onPathNodePick,
    visibleNodeTypes = createDefaultNodeTypeVisibility(),
    visibleEdgeTypes = createDefaultEdgeTypeVisibility(),
    initialHops = 1,
    initialLayout = 'fcose',
  } = {},
) {
  const palette = getGraphPalette(container || document.body)
  let lastPaletteKey = JSON.stringify(palette)
  const nodes = Array.isArray(graphData?.nodes) ? graphData.nodes : []
  const edges = Array.isArray(graphData?.edges) ? graphData.edges : []

  const cy = cytoscape({
    container,
    elements: [
      ...nodes.map(n => ({ data: n })),
      ...edges.map(e => ({ data: e })),
    ],
    style: buildGraphStylesheet(palette),
    layout: { name: 'preset' },
    boxSelectionEnabled: true,
    minZoom: 0.25,
    maxZoom: 3.5,
    wheelSensitivity: 0.28,
  })

  let currentNodeVisibility = { ...createDefaultNodeTypeVisibility(), ...visibleNodeTypes }
  let currentEdgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...visibleEdgeTypes }
  let activeFocusedPaper = null
  let currentHops = initialHops
  let isIsolated = false

  applyNodeLayerVisibility(cy, currentNodeVisibility, { relayout: false })
  applyEdgeLayerVisibility(cy, currentEdgeVisibility)
  runGraphLayout(cy, { name: initialLayout || 'fcose', quality: 'default', animate: true, fit: true })

  let zoomRaf = null
  const notifyZoom = () => {
    if (cy.destroyed()) return
    onZoomChange && onZoomChange(Math.round(cy.zoom() * 100))
  }
  cy.on('zoom', () => {
    if (zoomRaf != null) return
    zoomRaf = requestAnimationFrame(() => {
      zoomRaf = null
      updateSemanticLabels(cy)
      notifyZoom()
    })
  })
  cy.on('rg:zoomchange', notifyZoom)

  let multiSelectScheduled = false
  const syncMultiSelection = () => {
    if (multiSelectScheduled) return
    multiSelectScheduled = true
    queueMicrotask(() => {
      multiSelectScheduled = false
      if (cy.destroyed()) return
      const selectedPapers = cy.nodes('node[type="paper"]:selected')
      cy.batch(() => {
        cy.nodes('.kg-multi-selected').removeClass('kg-multi-selected')
        if (selectedPapers.length >= 2) {
          selectedPapers.addClass('kg-multi-selected')
        }
      })
      onMultiSelectionChange && onMultiSelectionChange(
        selectedPapers.length >= 2 ? selectedPapers.map(n => n.data()) : [],
      )
    })
  }
  cy.on('select unselect', 'node', syncMultiSelection)

  cy.on('tap', 'node', evt => {
    const node = evt.target
    // Let Shift+click manage multi-paper selection without hijacking focus/dimming.
    if (evt.originalEvent?.shiftKey) return

    if (typeof isPathFinderActive === 'function' && isPathFinderActive()) {
      onPathNodePick && onPathNodePick(node.data())
      return
    }

    const type = node.data('type')
    if (type === 'paper') {
      activeFocusedPaper = node
    } else if ((type === 'figure' || type === 'note') && node.data('doc_id')) {
      const parentPaper = cy.getElementById(`paper:${node.data('doc_id')}`)
      activeFocusedPaper = parentPaper && parentPaper.length ? parentPaper : null
    } else {
      activeFocusedPaper = null
    }
    applyNodeLayerVisibility(cy, currentNodeVisibility, { focusedPaperNode: activeFocusedPaper, relayout: false })
    applySubgraphFocus(cy, node, { hops: currentHops, isolate: isIsolated })

    const connectedEdges = node.connectedEdges().map(e => e.data())
    const neighborNodes = node
      .closedNeighborhood('node')
      .filter(n => n.id() !== node.id())
      .map(n => n.data())
    onNodeClick && onNodeClick(node.data(), neighborNodes, connectedEdges)
  })

  cy.on('tap', 'edge', evt => {
    if (typeof isPathFinderActive === 'function' && isPathFinderActive()) return
    const edge = evt.target
    const endpoints = edge.connectedNodes()
    cy.batch(() => {
      cy.elements().removeClass('kg-selected kg-edge-selected kg-neighbor-label kg-path-node kg-path-edge').addClass('kg-dimmed')
      edge.removeClass('kg-dimmed').addClass('kg-edge-selected')
      endpoints.removeClass('kg-dimmed').addClass('kg-neighbor-label')
    })
    onEdgeClick && onEdgeClick(edge.data(), edge.source().data(), edge.target().data())
  })

  cy.on('tap', evt => {
    if (evt.target === cy) {
      activeFocusedPaper = null
      isIsolated = false
      applyNodeLayerVisibility(cy, currentNodeVisibility, { focusedPaperNode: null, relayout: false })
      cy.batch(() => {
        cy.elements().removeClass('kg-dimmed kg-selected kg-edge-selected kg-neighbor-label kg-isolate-hidden kg-path-node kg-path-edge kg-search-match kg-search-revealed')
      })
      flushGraphStyles(cy)
      updateSemanticLabels(cy)
      onCanvasClear && onCanvasClear()
    }
  })

  cy.on('mouseover', 'node', evt => {
    evt.target.addClass('kg-hover')
  })

  cy.on('mouseout', 'node', evt => {
    evt.target.removeClass('kg-hover')
  })

  let themeObserver = null
  if (typeof MutationObserver !== 'undefined' && document.body) {
    themeObserver = new MutationObserver(() => {
      if (cy.destroyed()) return
      const nextPalette = getGraphPalette(container || document.body)
      const nextKey = JSON.stringify(nextPalette)
      if (nextKey === lastPaletteKey) return
      lastPaletteKey = nextKey
      cy.style().fromJson(buildGraphStylesheet(nextPalette)).update()
      onThemeChange && onThemeChange(nextPalette)
    })
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme-id'],
    })
  }

  cy.on('destroy', () => {
    if (zoomRaf != null) {
      cancelAnimationFrame(zoomRaf)
      zoomRaf = null
    }
    if (themeObserver) {
      themeObserver.disconnect()
      themeObserver = null
    }
  })

  cy._rgSetNodeLayerVisibility = (nextVisibility, { relayout = false } = {}) => {
    currentNodeVisibility = { ...createDefaultNodeTypeVisibility(), ...nextVisibility }
    applyNodeLayerVisibility(cy, currentNodeVisibility, {
      focusedPaperNode: activeFocusedPaper,
      relayout,
      onSelectedHidden: () => {
        activeFocusedPaper = null
        isIsolated = false
        onCanvasClear && onCanvasClear()
      },
    })
  }

  cy._rgSetEdgeLayerVisibility = (nextVisibility) => {
    currentEdgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...nextVisibility }
    applyEdgeLayerVisibility(cy, currentEdgeVisibility)
    const selectedEdge = cy.edges('.kg-edge-selected')
    if (selectedEdge.length && selectedEdge.every(e => e.hasClass('kg-edge-layer-hidden'))) {
      cy.elements().removeClass('kg-dimmed kg-edge-selected kg-neighbor-label')
      flushGraphStyles(cy)
      onCanvasClear && onCanvasClear()
      return
    }
    const selectedNode = cy.nodes('.kg-selected').first()
    if (selectedNode && selectedNode.length) {
      applySubgraphFocus(cy, selectedNode, { hops: currentHops, isolate: isIsolated })
    }
  }

  cy._rgSetFocusOptions = ({ hops, isolate } = {}) => {
    if (hops != null) currentHops = hops
    if (isolate != null) isIsolated = Boolean(isolate)
    const selected = cy.nodes('.kg-selected').first()
    if (selected && selected.length) {
      applySubgraphFocus(cy, selected, { hops: currentHops, isolate: isIsolated })
    } else if (!isIsolated) {
      clearSubgraphIsolate(cy)
    }
  }

  cy._rgGetActiveFocusedPaper = () => activeFocusedPaper

  return cy
}

export function highlightSearchMatches(cy, nodeIds) {
  if (!cy || cy.destroyed()) return
  const hasActiveFocus = cy.elements('.kg-selected, .kg-edge-selected, .kg-path-node').length > 0
  cy.batch(() => {
    cy.elements().removeClass('kg-search-match kg-search-revealed')
    if (!hasActiveFocus || (nodeIds && nodeIds.length > 0)) {
      cy.elements().removeClass('kg-dimmed')
    }
  })
  if (!nodeIds || nodeIds.length === 0) {
    flushGraphStyles(cy)
    updateSemanticLabels(cy)
    return
  }

  const matched = cy.collection()
  for (const id of nodeIds) {
    const ele = cy.getElementById(id)
    if (ele && ele.length) matched.merge(ele)
  }
  if (matched.length === 0) {
    flushGraphStyles(cy)
    return
  }

  cy.batch(() => {
    const hiddenMatches = matched.filter('.kg-layer-hidden')
    const byPaper = new Map()
    hiddenMatches.forEach(node => {
      const docId = node.data('doc_id')
      if (!docId) return
      const paper = cy.getElementById(`paper:${docId}`)
      if (paper && paper.length) {
        const list = byPaper.get(paper.id()) || { paper, nodes: [] }
        list.nodes.push(node)
        byPaper.set(paper.id(), list)
      }
    })
    byPaper.forEach(({ paper, nodes }) => {
      positionRevealedSatellites(paper, nodes)
      nodes.forEach(n => {
        n.addClass('kg-search-revealed')
        paper.edgesWith(n).addClass('kg-search-revealed')
      })
    })
    hiddenMatches.addClass('kg-search-revealed')
    cy.elements().addClass('kg-dimmed')
    matched.removeClass('kg-dimmed').addClass('kg-search-match')
  })

  flushGraphStyles(cy)
  cy.fit(matched, 60)
}
