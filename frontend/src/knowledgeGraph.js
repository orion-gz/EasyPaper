import cytoscape from 'cytoscape'
import fcose from 'cytoscape-fcose'
import { createDefaultNodeTypeVisibility, normalizeCytoscapeColor } from './researchGraphModel.js'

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
    paper: norm('--rg-node-paper', accent),
    concept: norm('--rg-node-concept', warning),
    note: norm('--rg-node-note', isLight ? '#5b7aa6' : '#6e8cb8'),
    figure: norm('--rg-node-figure', success),
    tag: norm('--rg-node-tag', isLight ? '#b86b52' : '#c97a63'),
    edgeCitation: norm('--rg-edge-citation', isLight ? '#64748b' : '#94a3b8'),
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
      selector: 'node.kg-layer-hidden, edge.kg-layer-hidden',
      style: {
        display: 'none',
      },
    },
    {
      selector: 'node.kg-layer-hidden.kg-focus-revealed, edge.kg-layer-hidden.kg-focus-revealed, node.kg-layer-hidden.kg-search-revealed, edge.kg-layer-hidden.kg-search-revealed',
      style: {
        display: 'element',
      },
    },
    {
      selector: 'node.kg-filter-hidden, edge.kg-filter-hidden',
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
      if (!node.visible()) {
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

function positionRevealedSatellites(anchorNode, hiddenChildren) {
  if (!anchorNode || !hiddenChildren || hiddenChildren.length === 0) return
  const center = anchorNode.position()
  const count = hiddenChildren.length
  const perRing = 10
  hiddenChildren.forEach((child, idx) => {
    const ring = Math.floor(idx / perRing)
    const indexInRing = idx % perRing
    const totalInRing = Math.min(perRing, count - ring * perRing)
    const radius = 56 + ring * 26
    const angle = (Math.PI * 2 * indexInRing) / Math.max(1, totalInRing) - Math.PI / 2 + ring * 0.3
    child.position({
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
    })
  })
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
      const type = node.data('type')
      const isVisible = visibility[type] !== false
      if (isVisible) node.removeClass('kg-layer-hidden')
      else node.addClass('kg-layer-hidden')
    })

    // Progressive disclosure: reveal direct hidden note/figure satellites ONLY
    // if the focused paper itself is visible (neither layer-hidden nor filter-hidden).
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

    // If hiding a layer hid the currently selected node, clear stale dimming/selection.
    const selected = cy.nodes('.kg-selected')
    if (selected.length && selected.every(n => n.hasClass('kg-layer-hidden') && !n.hasClass('kg-focus-revealed'))) {
      cy.elements().removeClass('kg-dimmed kg-selected kg-neighbor-label kg-focus-revealed')
      selectionCleared = true
    }
  })

  // Flush styleCache synchronously so :visible and ele.visible() reflect class changes immediately.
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

export function runGraphLayout(cy, { name = 'fcose', quality = 'default', animate = true, fit = true } = {}) {
  if (!cy || cy.destroyed()) return null
  flushGraphStyles(cy)
  const visibleElements = cy.elements(':visible')
  const target = visibleElements.length > 0 ? visibleElements : cy.elements()
  if (target.length === 0) return null

  const opts =
    name === 'fcose'
      ? {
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
      : { name, animate, fit, padding: 44 }

  const layout = target.layout(opts)
  layout.one('layoutstop', () => updateSemanticLabels(cy))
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
    onCanvasClear,
    onThemeChange,
    visibleNodeTypes = createDefaultNodeTypeVisibility(),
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
    minZoom: 0.25,
    maxZoom: 3.5,
    wheelSensitivity: 0.28,
  })

  let currentVisibility = { ...createDefaultNodeTypeVisibility(), ...visibleNodeTypes }
  let activeFocusedPaper = null

  applyNodeLayerVisibility(cy, currentVisibility, { relayout: false })
  runGraphLayout(cy, { quality: 'default', animate: true, fit: true })

  let zoomRaf = null
  cy.on('zoom', () => {
    if (zoomRaf != null) return
    zoomRaf = requestAnimationFrame(() => {
      zoomRaf = null
      updateSemanticLabels(cy)
    })
  })

  cy.on('tap', 'node', evt => {
    const node = evt.target
    const type = node.data('type')
    if (type === 'paper') {
      activeFocusedPaper = node
    } else if ((type === 'figure' || type === 'note') && node.data('doc_id')) {
      const parentPaper = cy.getElementById(`paper:${node.data('doc_id')}`)
      activeFocusedPaper = parentPaper && parentPaper.length ? parentPaper : null
    } else {
      activeFocusedPaper = null
    }
    applyNodeLayerVisibility(cy, currentVisibility, { focusedPaperNode: activeFocusedPaper, relayout: false })

    const neighborhood = node.closedNeighborhood().filter(ele => ele.visible())
    cy.batch(() => {
      cy.elements().removeClass('kg-selected kg-neighbor-label').addClass('kg-dimmed')
      neighborhood.removeClass('kg-dimmed')
      node.addClass('kg-selected')
      neighborhood.nodes().filter(n => n.id() !== node.id()).addClass('kg-neighbor-label')
    })

    const neighborNodes = node
      .closedNeighborhood('node')
      .filter(n => n.id() !== node.id())
      .map(n => n.data())
    onNodeClick && onNodeClick(node.data(), neighborNodes)
  })

  cy.on('tap', evt => {
    if (evt.target === cy) {
      activeFocusedPaper = null
      applyNodeLayerVisibility(cy, currentVisibility, { focusedPaperNode: null, relayout: false })
      cy.elements().removeClass('kg-dimmed kg-selected kg-neighbor-label')
      onCanvasClear && onCanvasClear()
    }
  })

  cy.on('mouseover', 'node', evt => {
    evt.target.addClass('kg-hover')
  })

  cy.on('mouseout', 'node', evt => {
    evt.target.removeClass('kg-hover')
  })

  // Keep Cytoscape palette synchronized only when resolved theme colors actually change.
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
    currentVisibility = { ...createDefaultNodeTypeVisibility(), ...nextVisibility }
    applyNodeLayerVisibility(cy, currentVisibility, {
      focusedPaperNode: activeFocusedPaper,
      relayout,
      onSelectedHidden: () => {
        activeFocusedPaper = null
        onCanvasClear && onCanvasClear()
      },
    })
  }

  cy._rgGetActiveFocusedPaper = () => activeFocusedPaper

  return cy
}

export function highlightSearchMatches(cy, nodeIds) {
  if (!cy || cy.destroyed()) return
  cy.batch(() => {
    cy.elements().removeClass('kg-dimmed kg-search-match kg-search-revealed')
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

  // Reveal hidden matches via dedicated class so clearing search cleans them up cleanly.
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
