import {
  createDefaultNodeTypeVisibility,
  createDefaultEdgeTypeVisibility,
  DEFAULT_PHYSICS_CONFIG,
  getLensPreset,
  buildPaperColorGroups,
  computeCitationLineage,
  computeLocalSubgraph,
  placeLabelsWithoutOverlap,
  truncateNodeLabel,
  normalizeCytoscapeColor,
  paperEdgeStrength,
} from './researchGraphModel.js'

const MIN_ZOOM = 0.18
const MAX_ZOOM = 3.8
const MAX_VELOCITY = 26

/**
 * Map viewport pointer coordinates (clientX/clientY) into the canvas's logical
 * drawing coordinate space [0..canvasWidth] x [0..canvasHeight].
 * Accounts for CSS zoom (e.g. EasyPaper UI scale) and any visual-to-logical scaling.
 */
export function clientPointToCanvasLocal(clientX, clientY, rect, canvasWidth, canvasHeight) {
  if (!rect) return { x: clientX, y: clientY }
  const rawX = clientX - rect.left
  const rawY = clientY - rect.top
  const scaleX = rect.width > 0 && canvasWidth > 0 ? canvasWidth / rect.width : 1
  const scaleY = rect.height > 0 && canvasHeight > 0 ? canvasHeight / rect.height : 1
  return {
    x: rawX * scaleX,
    y: rawY * scaleY,
  }
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v))
}

function hexToRgba(hex, alpha = 1) {
  const clean = String(hex || '#64748b').replace('#', '')
  if (clean.length !== 6) return `rgba(100, 116, 139, ${alpha})`
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(100, 116, 139, ${alpha})`
  }
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`
}

export function getGraphPalette(targetEl = null) {
  const el = targetEl || (typeof document !== 'undefined' ? document.body || document.documentElement : null)
  if (!el || typeof getComputedStyle !== 'function') {
    return {
      isLight: false,
      bgBase: '#0f1219',
      bgCanvas: '#141720',
      bgPanel: '#1e2230',
      borderStrong: '#334155',
      textPrimary: '#f1f5f9',
      textSecondary: '#94a3b8',
      accent: '#4f86f7',
      success: '#199e70',
      warning: '#d97706',
      error: '#dc2626',
      paper: '#4f86f7',
      concept: '#d97706',
      note: '#6e8cb8',
      figure: '#199e70',
      tag: '#c97a63',
      edgeCitation: '#94a3b8',
      edgeCategory: '#7b8aa0',
      edgeSuggested: '#8b5cf6',
      edgeDefault: '#64748b',
    }
  }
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
    isLight,
    bgBase,
    bgCanvas: norm('--bg-elevated', isLight ? '#f8fafc' : '#141720'),
    bgPanel: norm('--bg-panel', isLight ? '#ffffff' : '#1e2230'),
    borderStrong,
    textPrimary: norm('--text-primary', isLight ? '#0f172a' : '#f1f5f9'),
    textSecondary: norm('--text-secondary', isLight ? '#475569' : '#94a3b8'),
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
    edgeSuggested: norm('--rg-edge-suggested', isLight ? '#7c3aed' : '#a78bfa'),
    edgeDefault: norm('--rg-edge-default', isLight ? '#94a3b8' : '#64748b'),
  }
}

function getUserLinkColor(relation, palette) {
  if (relation === 'extends') return palette.success
  if (relation === 'contrasts') return palette.error
  if (relation === 'baseline') return palette.warning
  return palette.accent
}

/**
 * Links between papers are drawn thicker the stronger they are, from 1px to 5px. Most scores lie
 * between 80 and 93, so the width grows with the fourth power to keep them apart.
 */
export function edgeWidthForStrength(strength, unrated) {
  return strength === null ? unrated : 1 + 4 * (strength / 100) ** 4
}

// ── Barnes-Hut Quadtree for fast O(N log N) pairwise repulsion ───────────────

function createQuadNode(x, y, size) {
  return { x, y, size, mass: 0, cx: 0, cy: 0, body: null, children: null }
}

function insertQuadBody(quad, body, depth = 0) {
  if (depth > 18) {
    const m = quad.mass + 1
    quad.cx = (quad.cx * quad.mass + body.x) / m
    quad.cy = (quad.cy * quad.mass + body.y) / m
    quad.mass = m
    return
  }
  if (quad.mass === 0) {
    quad.body = body
    quad.cx = body.x
    quad.cy = body.y
    quad.mass = 1
    return
  }
  if (!quad.children) {
    const half = quad.size / 2
    quad.children = [
      createQuadNode(quad.x, quad.y, half),
      createQuadNode(quad.x + half, quad.y, half),
      createQuadNode(quad.x, quad.y + half, half),
      createQuadNode(quad.x + half, quad.y + half, half),
    ]
    const prev = quad.body
    quad.body = null
    if (prev) insertIntoQuadrant(quad, prev, depth + 1)
  }
  insertIntoQuadrant(quad, body, depth + 1)
  const m = quad.mass + 1
  quad.cx = (quad.cx * quad.mass + body.x) / m
  quad.cy = (quad.cy * quad.mass + body.y) / m
  quad.mass = m
}

function insertIntoQuadrant(quad, body, depth) {
  const half = quad.size / 2
  const right = body.x >= quad.x + half ? 1 : 0
  const bottom = body.y >= quad.y + half ? 2 : 0
  insertQuadBody(quad.children[right + bottom], body, depth)
}

function buildQuadtree(nodes) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (n.x < minX) minX = n.x
    if (n.y < minY) minY = n.y
    if (n.x > maxX) maxX = n.x
    if (n.y > maxY) maxY = n.y
  }
  if (!Number.isFinite(minX)) return null
  const pad = 40
  const span = Math.max(maxX - minX, maxY - minY, 100) + pad * 2
  const root = createQuadNode(minX - pad, minY - pad, span)
  for (let i = 0; i < nodes.length; i++) {
    insertQuadBody(root, nodes[i], 0)
  }
  return root
}

function applyQuadRepulsion(quad, node, strength, alpha, thetaSq = 0.72) {
  if (!quad || quad.mass === 0) return
  if (quad.body === node) return
  const dx = node.x - quad.cx
  const dy = node.y - quad.cy
  const distSq = dx * dx + dy * dy + 64
  if (!quad.children || (quad.size * quad.size) / distSq < thetaSq) {
    const dist = Math.sqrt(distSq)
    const force = (strength * quad.mass * alpha) / distSq
    node.vx += (dx / dist) * force
    node.vy += (dy / dist) * force
    return
  }
  for (let i = 0; i < 4; i++) {
    applyQuadRepulsion(quad.children[i], node, strength, alpha, thetaSq)
  }
}

/**
 * Pure single-step velocity-Verlet elastic physics tick.
 * Exported for deterministic unit testing in Node.
 */
export function stepPhysicsSimulation(
  visibleNodes,
  visibleEdges,
  config = DEFAULT_PHYSICS_CONFIG,
  {
    alpha = 0.5,
    lens = 'landscape',
    lineageLevels = null,
    meanLineageLevel = 0,
    groupKeyByNodeId = null,
    degreeMap = null,
  } = {},
) {
  const count = visibleNodes.length
  if (count === 0 || alpha <= 0) return

  const centerStrength = clamp(Number(config.centerForce ?? 0.34), 0, 1.2) * 0.045
  const repelStrength = clamp(Number(config.repelForce ?? 0.78), 0.1, 2.0) * 2600
  const linkStrengthBase = clamp(Number(config.linkForce ?? 0.45), 0.05, 1.5) * 0.16
  const baseLinkDist = clamp(Number(config.linkDistance ?? 168), 60, 340)
  const nodeScale = clamp(Number(config.nodeScale ?? 1.0), 0.5, 2.0)

  // 1. Center gravity
  for (let i = 0; i < count; i++) {
    const n = visibleNodes[i]
    if (n.fx != null && n.fy != null) {
      n.x = n.fx
      n.y = n.fy
      n.vx = 0
      n.vy = 0
      continue
    }
    n.vx -= n.x * centerStrength * alpha
    n.vy -= n.y * centerStrength * alpha
  }

  // 2. Pairwise charge repulsion (direct for <= 90 nodes, Barnes-Hut quadtree above)
  if (count <= 90) {
    for (let i = 0; i < count; i++) {
      const a = visibleNodes[i]
      for (let j = i + 1; j < count; j++) {
        const b = visibleNodes[j]
        let dx = a.x - b.x
        let dy = a.y - b.y
        if (dx === 0 && dy === 0) {
          dx = ((i * 13) % 7 - 3) * 0.5 + 0.25
          dy = ((j * 17) % 7 - 3) * 0.5 - 0.25
        }
        const distSq = dx * dx + dy * dy + 64
        const dist = Math.sqrt(distSq)
        const force = (repelStrength * alpha) / distSq
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        if (a.fx == null) { a.vx += fx; a.vy += fy }
        if (b.fx == null) { b.vx -= fx; b.vy -= fy }
      }
    }
  } else {
    const tree = buildQuadtree(visibleNodes)
    for (let i = 0; i < count; i++) {
      const n = visibleNodes[i]
      if (n.fx != null) continue
      applyQuadRepulsion(tree, n, repelStrength, alpha)
    }
  }

  // 3. Soft cluster cohesion in landscape lens (gentle grouping without crushing)
  if (lens === 'landscape' && groupKeyByNodeId && groupKeyByNodeId.size > 0) {
    const sums = new Map()
    for (let i = 0; i < count; i++) {
      const n = visibleNodes[i]
      const gkey = groupKeyByNodeId.get(n.id)
      if (!gkey || gkey.endsWith(':__none__')) continue
      let acc = sums.get(gkey)
      if (!acc) {
        acc = { x: 0, y: 0, count: 0 }
        sums.set(gkey, acc)
      }
      acc.x += n.x
      acc.y += n.y
      acc.count += 1
    }
    const cohesion = 0.011 * alpha
    for (let i = 0; i < count; i++) {
      const n = visibleNodes[i]
      if (n.fx != null) continue
      const gkey = groupKeyByNodeId.get(n.id)
      const acc = gkey ? sums.get(gkey) : null
      if (!acc || acc.count < 2) continue
      const cx = acc.x / acc.count
      const cy = acc.y / acc.count
      n.vx += (cx - n.x) * cohesion
      n.vy += (cy - n.y) * cohesion
    }
  }

  // 4. Elastic lineage tier spring in reading-order lens
  if (lens === 'lineage' && lineageLevels && lineageLevels.size > 0) {
    const tierHeight = Math.max(150, baseLinkDist * 0.96)
    const tierPull = 0.095 * alpha
    for (let i = 0; i < count; i++) {
      const n = visibleNodes[i]
      if (n.fx != null) continue
      if (n.data.type === 'paper' && lineageLevels.has(n.id)) {
        const targetY = (lineageLevels.get(n.id) - meanLineageLevel) * tierHeight
        n.vy += (targetY - n.y) * tierPull
      }
    }
  }

  // 5. Hooke's law spring links (elastic neighborhood pull!)
  for (let i = 0; i < visibleEdges.length; i++) {
    const edge = visibleEdges[i]
    const a = edge.sourceNode
    const b = edge.targetNode
    if (!a || !b || a === b) continue
    let dx = b.x - a.x
    let dy = b.y - a.y
    const dist = Math.hypot(dx, dy) || 0.001

    const etype = edge.data.type
    let restLen = baseLinkDist
    if (etype === 'citation' || etype === 'user_link') restLen = baseLinkDist * 1.15
    else if (etype === 'bib_coupling') restLen = baseLinkDist * 1.02
    else if (etype === 'same_domain') restLen = baseLinkDist * 1.05
    else if (etype === 'same_method') restLen = baseLinkDist * 1.08
    else if (etype === 'category') restLen = baseLinkDist * 1.1
    else if (etype === 'suggested_link') restLen = baseLinkDist * 1.25
    else if (etype === 'has_concept' || etype === 'tagged_with') restLen = baseLinkDist * 0.88
    else if (etype === 'notes_on' || etype === 'shows_figure') restLen = baseLinkDist * 0.58
    else if (etype === 'recommended_for') restLen = baseLinkDist * 0.82

    const degA = Math.max(1, (degreeMap?.get(a.id) || 1))
    const degB = Math.max(1, (degreeMap?.get(b.id) || 1))
    const weightMul = etype === 'user_link' ? 1.25 : etype === 'suggested_link' ? 0.35 : 1
    const k = (linkStrengthBase / Math.sqrt(Math.min(degA, degB))) * weightMul
    const stretch = ((dist - restLen) / dist) * k * alpha

    const massA = a.data.type === 'paper' ? 1.35 : 0.85
    const massB = b.data.type === 'paper' ? 1.35 : 0.85
    const totalMass = massA + massB
    const ratioA = massB / totalMass
    const ratioB = massA / totalMass

    if (a.fx == null) {
      a.vx += dx * stretch * ratioA * 2
      a.vy += dy * stretch * ratioA * 2
    }
    if (b.fx == null) {
      b.vx -= dx * stretch * ratioB * 2
      b.vy -= dy * stretch * ratioB * 2
    }
  }

  // 6. Velocity damping, speed clamp, and position integration
  const damping = 0.82
  for (let i = 0; i < count; i++) {
    const n = visibleNodes[i]
    if (n.fx != null && n.fy != null) {
      n.x = n.fx
      n.y = n.fy
      n.vx = 0
      n.vy = 0
      continue
    }
    n.vx *= damping
    n.vy *= damping
    const speed = Math.hypot(n.vx, n.vy)
    if (speed > MAX_VELOCITY) {
      const scale = MAX_VELOCITY / speed
      n.vx *= scale
      n.vy *= scale
    }
    n.x += n.vx
    n.y += n.vy
  }

  // 7. Soft collision avoidance (prevents node overlap & leaves breathing room for text)
  const collisionPad = 32
  for (let iter = 0; iter < 2; iter++) {
    for (let i = 0; i < count; i++) {
      const a = visibleNodes[i]
      const rA = (a.baseRadius || 10) * nodeScale
      for (let j = i + 1; j < count; j++) {
        const b = visibleNodes[j]
        const rB = (b.baseRadius || 10) * nodeScale
        const minDist = rA + rB + collisionPad
        let dx = b.x - a.x
        let dy = b.y - a.y
        const distSq = dx * dx + dy * dy
        if (distSq >= minDist * minDist) continue
        const dist = Math.sqrt(distSq) || 0.01
        if (dist < 0.02) {
          dx = 0.5
          dy = 0.5
        }
        const push = ((minDist - dist) / dist) * 0.38
        const px = dx * push
        const py = dy * push
        if (a.fx == null && b.fx == null) {
          a.x -= px * 0.5
          a.y -= py * 0.5
          b.x += px * 0.5
          b.y += py * 0.5
        } else if (a.fx == null) {
          a.x -= px
          a.y -= py
        } else if (b.fx == null) {
          b.x += px
          b.y += py
        }
      }
    }
  }
}

/**
 * Unweighted BFS shortest path over visible real (non-ghost) nodes and edges.
 */
export function findShortestPathInGraph(visibleNodes, visibleEdges, startId, endId) {
  if (!startId || !endId || startId === endId) return { found: false, nodes: [], edges: [] }
  const nodeMap = new Map()
  for (const n of visibleNodes) {
    if (!n.data?.isGhost) nodeMap.set(n.id, n.data)
  }
  if (!nodeMap.has(startId) || !nodeMap.has(endId)) return { found: false, nodes: [], edges: [] }

  const adj = new Map()
  for (const e of visibleEdges) {
    if (e.data?.isGhost) continue
    const s = e.sourceNode?.id || e.data.source
    const t = e.targetNode?.id || e.data.target
    if (!nodeMap.has(s) || !nodeMap.has(t)) continue
    if (!adj.has(s)) adj.set(s, [])
    if (!adj.has(t)) adj.set(t, [])
    adj.get(s).push({ next: t, edge: e.data })
    adj.get(t).push({ next: s, edge: e.data })
  }

  const prev = new Map([[startId, null]])
  const queue = [startId]
  while (queue.length > 0) {
    const cur = queue.shift()
    if (cur === endId) break
    for (const step of adj.get(cur) || []) {
      if (!prev.has(step.next)) {
        prev.set(step.next, { from: cur, edge: step.edge })
        queue.push(step.next)
      }
    }
  }

  if (!prev.has(endId)) return { found: false, nodes: [], edges: [] }
  const orderedNodes = []
  const orderedEdges = []
  let cursor = endId
  while (cursor != null) {
    orderedNodes.unshift(nodeMap.get(cursor))
    const step = prev.get(cursor)
    if (step) {
      orderedEdges.unshift(step.edge)
      cursor = step.from
    } else {
      cursor = null
    }
  }
  return { found: true, nodes: orderedNodes, edges: orderedEdges }
}

function pointToSegmentDistSq(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const lenSq = dx * dx + dy * dy
  if (lenSq === 0) return (px - x1) ** 2 + (py - y1) ** 2
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1)
  const projX = x1 + t * dx
  const projY = y1 + t * dy
  return (px - projX) ** 2 + (py - projY) ** 2
}

function quadBezierPoint(t, x0, y0, cx, cy, x1, y1) {
  const u = 1 - t
  return {
    x: u * u * x0 + 2 * u * t * cx + t * t * x1,
    y: u * u * y0 + 2 * u * t * cy + t * t * y1,
  }
}

function getEdgeControlPoint(ax, ay, bx, by, curveOffset) {
  const mx = (ax + bx) / 2
  const my = (ay + by) / 2
  if (!curveOffset) return { cx: mx, cy: my }
  const dx = bx - ax
  const dy = by - ay
  const dist = Math.hypot(dx, dy) || 1
  return {
    cx: mx - (dy / dist) * curveOffset,
    cy: my + (dx / dist) * curveOffset,
  }
}

function computeBaseNodeRadius(nodeData, lens) {
  const type = nodeData.type
  if (type === 'paper') {
    if (lens === 'activity') {
      const act = Number(nodeData.activityScore || 0)
      return 8 + (act / 10) * 11
    }
    const imp = Number(nodeData.importance || 0)
    return 9 + (imp / 10) * 8.5
  }
  if (type === 'concept') {
    const imp = Number(nodeData.importance || 0)
    return 6.5 + (imp / 10) * 5.5
  }
  if (type === 'tag') return 6
  if (type === 'note') return 6.2
  if (type === 'figure') return 6.8
  if (type === 'recommendation') return 11
  return 7
}

export function createForceGraphEngine(
  container,
  graphData,
  {
    onNodeClick,
    onNodeDoubleClick,
    onNodeHover,
    onEdgeClick,
    onCanvasClear,
    onSelectionLost,
    onConnectPapers,
    onMultiSelectionChange,
    onZoomChange,
    onThemeChange,
    isPathFinderActive,
    onPathNodePick,
    initialLens = 'landscape',
    initialColorBy = 'folder',
    initialPhysics = {},
    ariaLabel = 'Research knowledge graph',
    relationLabels = {},
    tierLabels = {},
  } = {},
) {
  let destroyed = false
  let palette = getGraphPalette(container || document.body)
  let lastPaletteKey = JSON.stringify(palette)

  const canvas = document.createElement('canvas')
  canvas.className = 'rg-physics-canvas'
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', ariaLabel)
  container.innerHTML = ''
  container.appendChild(canvas)
  const ctx = canvas.getContext('2d')

  let width = Math.max(1, container.clientWidth || 800)
  let height = Math.max(1, container.clientHeight || 560)
  let dpr = Math.min(window.devicePixelRatio || 1, 2)

  function resizeCanvas() {
    if (destroyed) return
    const cw = container.clientWidth
    const ch = container.clientHeight
    if (cw > 0) width = cw
    if (ch > 0) height = ch
    const cssZoom = Number(document.documentElement?.style?.zoom) || 1
    dpr = Math.min((window.devicePixelRatio || 1) * Math.max(1, cssZoom), 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    canvas.style.width = '100%'
    canvas.style.height = '100%'
    wakeLoop()
  }

  // ── Graph state ─────────────────────────────────────────────────────────────
  let currentLens = initialLens || 'landscape'
  const initialPreset = getLensPreset(currentLens)
  let nodeVisibility = { ...createDefaultNodeTypeVisibility(), ...initialPreset.nodeTypes }
  let edgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...initialPreset.edgeTypes }
  let hideLeafNodes = initialPreset.hideLeafNodes
  let unreadOnly = false
  let folderFilter = 'all'
  let tagFilter = 'all'
  let colorBy = initialColorBy || 'folder'
  let physicsConfig = { ...DEFAULT_PHYSICS_CONFIG, ...initialPhysics }
  let localGraph = { active: false, centerId: null, depth: 1 }
  let customFocusNodeIds = null // Set<string> | null (for Search Perspective Subgraph)
  let connectMode = false

  let selectedNodeId = null
  let selectedEdgeKey = null
  let hoveredNodeId = null
  let hoveredEdgeKey = null
  let searchMatchIds = new Set()
  let gapNodeIds = new Set()
  let pathNodeIds = new Set()
  let pathEdgeKeys = new Set()
  let multiSelectedPaperIds = new Set()

  // Camera state (world coords at screen center + zoom)
  let camX = 0
  let camY = 0
  let camZoom = 1
  let targetCamX = 0
  let targetCamY = 0
  let targetCamZoom = 1
  let panVelocityX = 0
  let panVelocityY = 0
  let lastReportedZoomPct = 100

  // Physics loop state
  let alpha = 1.0
  let alphaTarget = 0
  let rafId = null
  let needsVisualLerp = true

  // Pointer interaction state
  let dragNode = null
  let isPanning = false
  let isBoxSelecting = false
  let linkingSourceNode = null
  let pointerDownScreen = null
  let pointerMovedDist = 0
  let lastPointerScreen = null
  let boxSelectStart = null
  let boxSelectCurrent = null
  let linkPointerWorld = null
  let linkSnapTargetNode = null
  let lastClickTime = 0
  let lastClickNodeId = null

  // Build simulation node & edge objects
  const rawNodes = Array.isArray(graphData?.nodes) ? graphData.nodes : []
  const rawEdges = Array.isArray(graphData?.edges) ? graphData.edges : []

  const nodeMap = new Map()
  const allNodes = []
  let allEdges = []

  function edgeKeyOf(e) {
    return `${e.source}|${e.target}|${e.type}|${e.category || ''}|${e.shared_domain || ''}|${e.shared_method || ''}|${e.relation || ''}`
  }

  function makeSimNode(data, idx, total) {
    // Golden-angle spiral initial placement gives instant, non-overlapping organic bloom
    const angle = idx * 2.399963229728653
    const spread = data.type === 'paper' ? 38 : 54
    const r = Math.sqrt(idx + 1) * spread
    return {
      id: data.id,
      data: { ...data },
      x: Math.cos(angle) * r,
      y: Math.sin(angle) * r,
      vx: 0,
      vy: 0,
      fx: null,
      fy: null,
      pinned: false,
      baseRadius: computeBaseNodeRadius(data, currentLens),
      visible: true,
      visualOpacity: 1,
      targetOpacity: 1,
      labelAlpha: 1,
    }
  }

  rawNodes.forEach((n, idx) => {
    if (!n?.id || nodeMap.has(n.id)) return
    const simNode = makeSimNode(n, idx, rawNodes.length)
    nodeMap.set(n.id, simNode)
    allNodes.push(simNode)
  })

  function buildSimEdge(e) {
    const s = nodeMap.get(e.source)
    const t = nodeMap.get(e.target)
    if (!s || !t) return null
    return {
      key: edgeKeyOf(e),
      data: { ...e },
      sourceNode: s,
      targetNode: t,
      visible: true,
      visualOpacity: 1,
      curveOffset: 0,
    }
  }

  for (const e of rawEdges) {
    const se = buildSimEdge(e)
    if (se) allEdges.push(se)
  }

  // Derived color groups & citation lineage
  let colorGroupsInfo = buildPaperColorGroups(rawNodes, { colorBy, palette })
  let lineageInfo = computeCitationLineage(rawNodes, rawEdges)
  let meanLineageLevel = 0
  let visibleNodes = []
  let visibleEdges = []
  let visibleDegreeMap = new Map()
  let activeFocusNodeIds = null
  let activeFocusEdgeKeys = null
  let tagMatchedIds = null

  function recomputeLineageMean() {
    if (!lineageInfo?.levels?.size) {
      meanLineageLevel = 0
      return
    }
    let sum = 0
    lineageInfo.levels.forEach(lvl => { sum += lvl })
    meanLineageLevel = sum / lineageInfo.levels.size
  }

  function recomputeColorGroups() {
    colorGroupsInfo = buildPaperColorGroups(
      allNodes.filter(n => !n.data.isGhost).map(n => n.data),
      { colorBy, palette },
    )
  }

  function computeEdgeCurves() {
    // Curve bidirectional pairs & user_link/similar_to so parallel edges never overlap
    const pairCount = new Map()
    for (const e of visibleEdges) {
      const a = e.sourceNode.id
      const b = e.targetNode.id
      const canon = a < b ? `${a}||${b}` : `${b}||${a}`
      pairCount.set(canon, (pairCount.get(canon) || 0) + 1)
    }
    const pairSeen = new Map()
    for (const e of visibleEdges) {
      const a = e.sourceNode.id
      const b = e.targetNode.id
      const canon = a < b ? `${a}||${b}` : `${b}||${a}`
      const total = pairCount.get(canon) || 1
      const idx = pairSeen.get(canon) || 0
      pairSeen.set(canon, idx + 1)
      if (total > 1) {
        const sign = idx % 2 === 0 ? 1 : -1
        const mag = 22 + Math.floor(idx / 2) * 18
        e.curveOffset = sign * mag * (a < b ? 1 : -1)
      } else if (e.data.type === 'user_link') {
        e.curveOffset = 20
      } else if (e.data.type === 'suggested_link') {
        e.curveOffset = -18
      } else if (e.data.type === 'similar_to') {
        e.curveOffset = 18
      } else {
        e.curveOffset = 0
      }
    }
  }

  function recomputeFocusHighlight() {
    const focusId = hoveredNodeId || selectedNodeId
    if (pathNodeIds.size > 0 && !hoveredNodeId) {
      activeFocusNodeIds = new Set(pathNodeIds)
      activeFocusEdgeKeys = new Set(pathEdgeKeys)
      needsVisualLerp = true
      return
    }
    if (searchMatchIds.size > 0 && !focusId && !selectedEdgeKey) {
      activeFocusNodeIds = new Set(searchMatchIds)
      activeFocusEdgeKeys = new Set()
      needsVisualLerp = true
      return
    }
    if (selectedEdgeKey && !hoveredNodeId) {
      const edge = visibleEdges.find(e => e.key === selectedEdgeKey)
      if (edge) {
        activeFocusNodeIds = new Set([edge.sourceNode.id, edge.targetNode.id])
        activeFocusEdgeKeys = new Set([edge.key])
        needsVisualLerp = true
        return
      }
    }
    if (hoveredEdgeKey && !hoveredNodeId) {
      const edge = visibleEdges.find(e => e.key === hoveredEdgeKey)
      if (edge) {
        activeFocusNodeIds = new Set([edge.sourceNode.id, edge.targetNode.id])
        activeFocusEdgeKeys = new Set([edge.key])
        needsVisualLerp = true
        return
      }
    }
    if (!focusId) {
      activeFocusNodeIds = null
      activeFocusEdgeKeys = null
      needsVisualLerp = true
      return
    }
    const nSet = new Set([focusId])
    const eSet = new Set()
    for (const e of visibleEdges) {
      if (e.sourceNode.id === focusId || e.targetNode.id === focusId) {
        nSet.add(e.sourceNode.id)
        nSet.add(e.targetNode.id)
        eSet.add(e.key)
      }
    }
    activeFocusNodeIds = nSet
    activeFocusEdgeKeys = eSet
    needsVisualLerp = true
  }

  function placeSatellitesAroundPaper(paperNode, satellites) {
    if (!paperNode || satellites.length === 0) return
    const radius = 92
    satellites.forEach((sat, idx) => {
      if (sat.pinned) return
      const angle = (Math.PI * 2 * idx) / satellites.length - Math.PI / 2
      sat.x = paperNode.x + Math.cos(angle) * radius
      sat.y = paperNode.y + Math.sin(angle) * radius
      sat.vx = 0
      sat.vy = 0
    })
  }

  function recomputeVisibility({ reheat = 0.28, fit = false } = {}) {
    // Determine selected paper for progressive satellite reveal
    const selNode = selectedNodeId ? nodeMap.get(selectedNodeId) : null
    let focusPaperNode = null
    if (selNode) {
      if (selNode.data.type === 'paper') focusPaperNode = selNode
      else if ((selNode.data.type === 'note' || selNode.data.type === 'figure') && selNode.data.doc_id) {
        focusPaperNode = nodeMap.get(`paper:${selNode.data.doc_id}`) || null
      }
    }

    // Folder filter matches
    const folderAllowedPapers = new Set()
    if (folderFilter !== 'all') {
      for (const n of allNodes) {
        if (n.data.type !== 'paper') continue
        if (folderFilter === '__none__' ? !n.data.folder_id : n.data.folder_id === folderFilter) {
          folderAllowedPapers.add(n.id)
        }
      }
    }

    // Pre-pass: visible papers when unreadOnly / folderFilter / tagFilter active
    const allowedByFilter = new Set()
    const hasSubgraphFilter = folderFilter !== 'all' || tagFilter !== 'all' || unreadOnly
    if (hasSubgraphFilter) {
      const matchingPapers = new Set()
      for (const n of allNodes) {
        if (n.data.type !== 'paper') continue
        if (unreadOnly && n.data.isRead) continue
        if (folderFilter !== 'all' && !folderAllowedPapers.has(n.id)) continue
        if (tagMatchedIds && !tagMatchedIds.has(n.id)) continue
        matchingPapers.add(n.id)
        allowedByFilter.add(n.id)
      }
      for (const e of allEdges) {
        if (matchingPapers.has(e.sourceNode.id)) allowedByFilter.add(e.targetNode.id)
        if (matchingPapers.has(e.targetNode.id)) allowedByFilter.add(e.sourceNode.id)
      }
    }

    // Progressive satellites of focused paper
    const revealedSatellites = new Set()
    const newlyRevealedList = []
    if (focusPaperNode) {
      for (const e of allEdges) {
        const other = e.sourceNode === focusPaperNode ? e.targetNode : e.targetNode === focusPaperNode ? e.sourceNode : null
        if (!other) continue
        if (other.data.type === 'note' || other.data.type === 'figure') {
          if (!nodeVisibility[other.data.type]) {
            if (!other.visible) newlyRevealedList.push(other)
            revealedSatellites.add(other.id)
          }
        }
      }
    }

    // Base node visibility
    const baseVisibleNodeIds = new Set()
    for (const n of allNodes) {
      n.baseRadius = computeBaseNodeRadius(n.data, currentLens)
      if (n.data.isGhost) {
        baseVisibleNodeIds.add(n.id)
        continue
      }
      if (hasSubgraphFilter && !allowedByFilter.has(n.id)) continue
      const forcedReveal =
        searchMatchIds.has(n.id) ||
        gapNodeIds.has(n.id) ||
        revealedSatellites.has(n.id) ||
        pathNodeIds.has(n.id)
      if (!forcedReveal) {
        if (nodeVisibility[n.data.type] === false) continue
        if (hideLeafNodes && (n.data.type === 'concept' || n.data.type === 'tag') && !n.data.isBridge) {
          continue
        }
      }
      baseVisibleNodeIds.add(n.id)
    }

    // Base edge visibility
    const baseVisibleEdges = allEdges.filter(e => {
      if (!baseVisibleNodeIds.has(e.sourceNode.id) || !baseVisibleNodeIds.has(e.targetNode.id)) {
        return false
      }
      if (e.data.isGhost) return true
      if (revealedSatellites.has(e.sourceNode.id) || revealedSatellites.has(e.targetNode.id)) {
        return true
      }
      if (searchMatchIds.has(e.sourceNode.id) || searchMatchIds.has(e.targetNode.id)) {
        if (e.data.type === 'notes_on' || e.data.type === 'shows_figure') return true
      }
      return edgeVisibility[e.data.type] !== false
    })

    // Perspective Subgraph (custom focus set from search) & Local Graph scoping
    let finalNodeIds = baseVisibleNodeIds
    let finalEdges = baseVisibleEdges
    if (customFocusNodeIds && customFocusNodeIds.size > 0) {
      const scoped = new Set()
      for (const id of customFocusNodeIds) {
        if (nodeMap.has(id)) scoped.add(id)
      }
      // Related work of a paper in this view belongs to the view.
      for (const e of allEdges) {
        if (e.data.isGhost && e.data.type === 'citation' && scoped.has(e.sourceNode.id)) scoped.add(e.targetNode.id)
      }
      if (scoped.size > 0) {
        finalNodeIds = scoped
        finalEdges = allEdges.filter(e => {
          if (!scoped.has(e.sourceNode.id) || !scoped.has(e.targetNode.id)) return false
          if (e.data.isGhost) return true
          return edgeVisibility[e.data.type] !== false
        })
      }
    } else if (localGraph.active && localGraph.centerId && baseVisibleNodeIds.has(localGraph.centerId)) {
      const sub = computeLocalSubgraph(
        allNodes.filter(n => baseVisibleNodeIds.has(n.id)).map(n => n.data),
        baseVisibleEdges.map(e => e.data),
        localGraph.centerId,
        localGraph.depth,
      )
      finalNodeIds = sub.nodeIds
      finalEdges = baseVisibleEdges.filter((_, idx) => sub.edgeIndices.has(idx))
    }

    visibleNodes = []
    for (const n of allNodes) {
      n.visible = finalNodeIds.has(n.id)
      if (n.visible) visibleNodes.push(n)
    }
    visibleEdges = finalEdges
    for (const e of allEdges) e.visible = false
    for (const e of visibleEdges) e.visible = true

    // Position newly revealed satellites cleanly around their parent paper
    if (focusPaperNode && newlyRevealedList.length > 0) {
      const visNew = newlyRevealedList.filter(n => n.visible)
      placeSatellitesAroundPaper(focusPaperNode, visNew)
    }

    visibleDegreeMap = new Map()
    for (const e of visibleEdges) {
      visibleDegreeMap.set(e.sourceNode.id, (visibleDegreeMap.get(e.sourceNode.id) || 0) + 1)
      visibleDegreeMap.set(e.targetNode.id, (visibleDegreeMap.get(e.targetNode.id) || 0) + 1)
    }

    computeEdgeCurves()

    let lostSelection = false
    if (selectedNodeId && !finalNodeIds.has(selectedNodeId)) {
      selectedNodeId = null
      lostSelection = true
    }
    if (selectedEdgeKey && !visibleEdges.some(e => e.key === selectedEdgeKey)) {
      selectedEdgeKey = null
      lostSelection = true
    }

    recomputeFocusHighlight()
    if (lostSelection && typeof onSelectionLost === 'function') {
      onSelectionLost()
    }
    if (reheat > 0) {
      alpha = Math.max(alpha, reheat)
    }
    if (fit) {
      fitToView({ animate: true })
    }
    wakeLoop()
  }

  // ── Coordinate transforms ──────────────────────────────────────────────────
  function screenToWorld(sx, sy) {
    return {
      x: (sx - width / 2) / camZoom + camX,
      y: (sy - height / 2) / camZoom + camY,
    }
  }

  function worldToScreen(wx, wy) {
    return {
      x: (wx - camX) * camZoom + width / 2,
      y: (wy - camY) * camZoom + height / 2,
    }
  }

  // `covered`: the share of the width that a panel hides on the right.
  function fitNodesToView(targetNodes, { animate = true, padding = 74, covered = 0 } = {}) {
    const list = targetNodes && targetNodes.length > 0 ? targetNodes : visibleNodes
    if (list.length === 0) {
      targetCamX = 0
      targetCamY = 0
      targetCamZoom = 1
      if (!animate) { camX = 0; camY = 0; camZoom = 1 }
      wakeLoop()
      return
    }
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (const n of list) {
      const r = (n.baseRadius || 10) * physicsConfig.nodeScale + 26
      if (n.x - r < minX) minX = n.x - r
      if (n.y - r < minY) minY = n.y - r
      if (n.x + r > maxX) maxX = n.x + r
      if (n.y + r > maxY) maxY = n.y + r
    }
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const bw = Math.max(120, maxX - minX)
    const bh = Math.max(100, maxY - minY)
    const availW = Math.max(140, width * (1 - covered) - padding * 2)
    const availH = Math.max(120, height - padding * 2)
    const zoom = clamp(Math.min(availW / bw, availH / bh), MIN_ZOOM, 1.45)

    targetCamX = cx + width * covered / 2 / zoom
    targetCamY = cy
    targetCamZoom = zoom
    if (!animate) {
      camX = targetCamX
      camY = cy
      camZoom = zoom
    }
    wakeLoop()
  }

  function fitToView({ animate = true } = {}) {
    fitNodesToView(visibleNodes, { animate })
  }

  // ── Hit testing ────────────────────────────────────────────────────────────
  function hitTestNode(sx, sy) {
    const w = screenToWorld(sx, sy)
    const hitPad = 6 / Math.max(0.5, camZoom)
    // Check in reverse visual priority (papers / hovered / selected first)
    let best = null
    let bestDistSq = Infinity
    for (let i = visibleNodes.length - 1; i >= 0; i--) {
      const n = visibleNodes[i]
      const r = clamp(n.baseRadius * physicsConfig.nodeScale * camZoom, 3.2, 34) / Math.max(0.18, camZoom) + hitPad
      const dx = w.x - n.x
      const dy = w.y - n.y
      const dSq = dx * dx + dy * dy
      if (dSq <= r * r && dSq < bestDistSq) {
        best = n
        bestDistSq = dSq
      }
    }
    return best
  }

  function hitTestEdge(sx, sy) {
    const w = screenToWorld(sx, sy)
    const maxDist = 8 / Math.max(0.45, camZoom)
    const maxDistSq = maxDist * maxDist
    let best = null
    let bestDistSq = maxDistSq
    for (const e of visibleEdges) {
      const ax = e.sourceNode.x
      const ay = e.sourceNode.y
      const bx = e.targetNode.x
      const by = e.targetNode.y
      let dSq
      if (e.curveOffset) {
        const { cx, cy } = getEdgeControlPoint(ax, ay, bx, by, e.curveOffset)
        dSq = Infinity
        let prev = { x: ax, y: ay }
        for (let s = 1; s <= 8; s++) {
          const pt = quadBezierPoint(s / 8, ax, ay, cx, cy, bx, by)
          const segD = pointToSegmentDistSq(w.x, w.y, prev.x, prev.y, pt.x, pt.y)
          if (segD < dSq) dSq = segD
          prev = pt
        }
      } else {
        dSq = pointToSegmentDistSq(w.x, w.y, ax, ay, bx, by)
      }
      if (dSq < bestDistSq) {
        bestDistSq = dSq
        best = e
      }
    }
    return best
  }

  // ── Canvas drawing ─────────────────────────────────────────────────────────
  function drawBackgroundDots(targetCtx, w, h, cx, cy, zoom) {
    if (zoom < 0.34) return
    const spacing = 42
    const worldLeft = cx - w / (2 * zoom)
    const worldRight = cx + w / (2 * zoom)
    const worldTop = cy - h / (2 * zoom)
    const worldBottom = cy + h / (2 * zoom)
    const startX = Math.floor(worldLeft / spacing) * spacing
    const startY = Math.floor(worldTop / spacing) * spacing
    const dotAlpha = clamp((zoom - 0.34) * 0.24, 0, palette.isLight ? 0.22 : 0.16)
    targetCtx.fillStyle = hexToRgba(palette.borderStrong, dotAlpha)
    const r = Math.max(0.8, Math.min(1.4, zoom * 0.9))
    for (let gx = startX; gx <= worldRight; gx += spacing) {
      const sx = (gx - cx) * zoom + w / 2
      for (let gy = startY; gy <= worldBottom; gy += spacing) {
        const sy = (gy - cy) * zoom + h / 2
        targetCtx.fillRect(sx - r * 0.5, sy - r * 0.5, r, r)
      }
    }
  }

  function drawClusterAuras(targetCtx, w, h, cx, cy, zoom) {
    if (currentLens !== 'landscape' || (colorBy !== 'folder' && colorBy !== 'topic')) return
    const buckets = new Map()
    for (const n of visibleNodes) {
      if (n.data.type !== 'paper') continue
      const gkey = colorGroupsInfo.groupKeyByNodeId.get(n.id)
      if (!gkey || gkey.endsWith(':__none__')) continue
      let b = buckets.get(gkey)
      if (!b) {
        b = { nodes: [], color: colorGroupsInfo.colorByNodeId.get(n.id) || palette.paper }
        buckets.set(gkey, b)
      }
      b.nodes.push(n)
    }
    buckets.forEach(b => {
      if (b.nodes.length < 2) return
      let sx = 0
      let sy = 0
      for (const n of b.nodes) { sx += n.x; sy += n.y }
      const meanX = sx / b.nodes.length
      const meanY = sy / b.nodes.length
      let maxD = 70
      for (const n of b.nodes) {
        const d = Math.hypot(n.x - meanX, n.y - meanY)
        if (d > maxD) maxD = d
      }
      const scr = { x: (meanX - cx) * zoom + w / 2, y: (meanY - cy) * zoom + h / 2 }
      const rad = (maxD + 64) * zoom
      if (rad < 24 || rad > Math.max(w, h) * 2) return
      const grad = targetCtx.createRadialGradient(scr.x, scr.y, rad * 0.1, scr.x, scr.y, rad)
      grad.addColorStop(0, hexToRgba(b.color, palette.isLight ? 0.08 : 0.09))
      grad.addColorStop(1, hexToRgba(b.color, 0))
      targetCtx.fillStyle = grad
      targetCtx.beginPath()
      targetCtx.arc(scr.x, scr.y, rad, 0, Math.PI * 2)
      targetCtx.fill()
    })
  }

  function drawLineageGuides(targetCtx, w, h, cx, cy, zoom) {
    if (currentLens !== 'lineage' || !lineageInfo?.levels?.size) return
    const tierHeight = Math.max(150, physicsConfig.linkDistance * 0.96)
    const usedLevels = new Set()
    for (const n of visibleNodes) {
      if (n.data.type === 'paper' && lineageInfo.levels.has(n.id)) {
        usedLevels.add(lineageInfo.levels.get(n.id))
      }
    }
    const sorted = [...usedLevels].sort((a, b) => a - b)
    if (sorted.length < 2) return
    targetCtx.save()
    targetCtx.setLineDash([5, 6])
    targetCtx.lineWidth = 1
    targetCtx.font = '500 10.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif'
    targetCtx.textAlign = 'left'
    sorted.forEach((lvl, idx) => {
      const worldY = (lvl - meanLineageLevel) * tierHeight
      const sy = (worldY - cy) * zoom + h / 2
      if (sy < 12 || sy > h - 12) return
      targetCtx.strokeStyle = hexToRgba(palette.borderStrong, 0.28)
      targetCtx.beginPath()
      targetCtx.moveTo(16, sy)
      targetCtx.lineTo(w - 16, sy)
      targetCtx.stroke()
      const labelText =
        idx === 0
          ? (tierLabels.foundational || 'Foundational')
          : idx === sorted.length - 1
            ? (tierLabels.followup || 'Follow-up')
            : `${tierLabels.tierPrefix || 'Tier'} ${lvl + 1}`
      targetCtx.fillStyle = hexToRgba(palette.textSecondary, 0.55)
      targetCtx.fillText(labelText, 20, sy - 6)
    })
    targetCtx.restore()
  }

  function drawArrowhead(targetCtx, tipX, tipY, angle, size, color) {
    targetCtx.save()
    targetCtx.translate(tipX, tipY)
    targetCtx.rotate(angle)
    targetCtx.fillStyle = color
    targetCtx.beginPath()
    targetCtx.moveTo(0, 0)
    targetCtx.lineTo(-size, -size * 0.48)
    targetCtx.lineTo(-size * 0.78, 0)
    targetCtx.lineTo(-size, size * 0.48)
    targetCtx.closePath()
    targetCtx.fill()
    targetCtx.restore()
  }

  function drawRoundedRectPath(targetCtx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2))
    if (typeof targetCtx.roundRect === 'function') {
      targetCtx.roundRect(x, y, w, h, rad)
      return
    }
    targetCtx.moveTo(x + rad, y)
    targetCtx.lineTo(x + w - rad, y)
    targetCtx.quadraticCurveTo(x + w, y, x + w, y + rad)
    targetCtx.lineTo(x + w, y + h - rad)
    targetCtx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h)
    targetCtx.lineTo(x + rad, y + h)
    targetCtx.quadraticCurveTo(x, y + h, x, y + h - rad)
    targetCtx.lineTo(x, y + rad)
    targetCtx.quadraticCurveTo(x, y, x + rad, y)
    targetCtx.closePath()
  }

  function drawNodeShape(targetCtx, shape, x, y, r) {
    targetCtx.beginPath()
    if (shape === 'diamond') {
      targetCtx.moveTo(x, y - r * 1.15)
      targetCtx.lineTo(x + r * 1.15, y)
      targetCtx.lineTo(x, y + r * 1.15)
      targetCtx.lineTo(x - r * 1.15, y)
      targetCtx.closePath()
    } else if (shape === 'triangle') {
      targetCtx.moveTo(x, y - r * 1.15)
      targetCtx.lineTo(x + r * 1.1, y + r * 0.92)
      targetCtx.lineTo(x - r * 1.1, y + r * 0.92)
      targetCtx.closePath()
    } else if (shape === 'round-rectangle') {
      const s = r * 1.65
      const rad = Math.min(4, s * 0.28)
      drawRoundedRectPath(targetCtx, x - s / 2, y - s / 2, s, s, rad)
    } else if (shape === 'pill') {
      const pw = r * 2.4
      const ph = r * 1.3
      drawRoundedRectPath(targetCtx, x - pw / 2, y - ph / 2, pw, ph, ph / 2)
    } else if (shape === 'hexagon') {
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 6
        const px = x + Math.cos(a) * r * 1.12
        const py = y + Math.sin(a) * r * 1.12
        if (i === 0) targetCtx.moveTo(px, py)
        else targetCtx.lineTo(px, py)
      }
      targetCtx.closePath()
    } else {
      targetCtx.arc(x, y, r, 0, Math.PI * 2)
    }
  }

  function getNodeColor(n) {
    const t = n.data.type
    if (t === 'paper') return colorGroupsInfo.colorByNodeId.get(n.id) || palette.paper
    if (t === 'concept') return palette.concept
    if (t === 'tag') return palette.tag
    if (t === 'note') return palette.note
    if (t === 'figure') return palette.figure
    if (t === 'recommendation') return palette.accent
    return palette.edgeDefault
  }

  function getNodeShape(type) {
    if (type === 'concept') return 'diamond'
    if (type === 'tag') return 'pill'
    if (type === 'note') return 'round-rectangle'
    if (type === 'figure') return 'triangle'
    if (type === 'recommendation') return 'hexagon'
    return 'ellipse'
  }

  function renderFrame(targetCtx = ctx, { renderW = width, renderH = height, scaleDpr = dpr, solidBg = false } = {}) {
    if (!targetCtx) return
    targetCtx.save()
    const scaleX = targetCtx === ctx && renderW > 0 ? canvas.width / renderW : scaleDpr
    const scaleY = targetCtx === ctx && renderH > 0 ? canvas.height / renderH : scaleDpr
    targetCtx.setTransform(scaleX, 0, 0, scaleY, 0, 0)

    if (solidBg) {
      targetCtx.fillStyle = palette.bgCanvas
      targetCtx.fillRect(0, 0, renderW, renderH)
    } else {
      targetCtx.clearRect(0, 0, renderW, renderH)
    }

    drawBackgroundDots(targetCtx, renderW, renderH, camX, camY, camZoom)
    drawClusterAuras(targetCtx, renderW, renderH, camX, camY, camZoom)
    drawLineageGuides(targetCtx, renderW, renderH, camX, camY, camZoom)

    const toScr = (wx, wy) => ({
      x: (wx - camX) * camZoom + renderW / 2,
      y: (wy - camY) * camZoom + renderH / 2,
    })

    // 1. Draw Edges
    const pills = []
    for (let i = 0; i < visibleEdges.length; i++) {
      const e = visibleEdges[i]
      const etype = e.data.type
      const isSelected = e.key === selectedEdgeKey
      const isHovered = e.key === hoveredEdgeKey
      const isPath = pathEdgeKeys.has(e.key)
      const isFocused = activeFocusEdgeKeys ? activeFocusEdgeKeys.has(e.key) : false

      const pA = toScr(e.sourceNode.x, e.sourceNode.y)
      const pB = toScr(e.targetNode.x, e.targetNode.y)

      // Viewport culling
      const minEx = Math.min(pA.x, pB.x) - 60
      const maxEx = Math.max(pA.x, pB.x) + 60
      const minEy = Math.min(pA.y, pB.y) - 60
      const maxEy = Math.max(pA.y, pB.y) + 60
      if (maxEx < 0 || minEx > renderW || maxEy < 0 || minEy > renderH) continue

      let baseColor = palette.edgeDefault
      let baseWidth = 1.0
      let baseAlpha = palette.isLight ? 0.36 : 0.32
      let dash = []

      if (etype === 'user_link') {
        baseColor = getUserLinkColor(e.data.relation, palette)
        baseWidth = 2.0
        baseAlpha = 0.85
      } else if (etype === 'citation') {
        const citRel = e.data.relation || e.data.detail?.relation
        baseColor = (citRel && citRel !== 'background')
          ? getUserLinkColor(citRel, palette)
          : palette.edgeCitation
        baseWidth = 1.35
        baseAlpha = palette.isLight ? 0.58 : 0.52
        if (e.data.isGhost) dash = [4, 4]
      } else if (etype === 'bib_coupling') {
        baseColor = palette.edgeBibCoupling
        baseWidth = 1.4
        baseAlpha = palette.isLight ? 0.62 : 0.56
        dash = [6, 3]
      } else if (etype === 'same_domain') {
        baseColor = palette.edgeDomain
        baseWidth = e.data.verified ? 1.65 : 1.3
        baseAlpha = palette.isLight ? (e.data.verified ? 0.68 : 0.52) : (e.data.verified ? 0.64 : 0.48)
        dash = e.data.verified ? [7, 3] : [4, 4]
      } else if (etype === 'same_method') {
        baseColor = palette.edgeMethod
        baseWidth = e.data.verified ? 1.65 : 1.3
        baseAlpha = palette.isLight ? (e.data.verified ? 0.68 : 0.52) : (e.data.verified ? 0.64 : 0.48)
        dash = e.data.verified ? [7, 3] : [4, 4]
      } else if (etype === 'suggested_link') {
        baseColor = palette.edgeSuggested
        baseWidth = 1.45
        baseAlpha = palette.isLight ? 0.56 : 0.52
        dash = [5, 4]
      } else if (etype === 'category') {
        baseColor = palette.edgeCategory
        baseWidth = 1.2
        baseAlpha = 0.42
        dash = [4, 4]
      } else if (etype === 'similar_to') {
        baseColor = palette.concept
        baseWidth = 1.2
        baseAlpha = 0.46
        dash = [4, 3]
      } else if (etype === 'notes_on') {
        baseColor = palette.note
        baseWidth = 1.0
        baseAlpha = 0.45
        dash = [2, 3]
      } else if (etype === 'shows_figure') {
        baseColor = palette.figure
        baseWidth = 1.0
        baseAlpha = 0.42
        dash = [2, 3]
      } else if (etype === 'recommended_for') {
        baseColor = palette.accent
        baseWidth = 1.25
        baseAlpha = 0.5
        dash = [4, 4]
      }

      const strength = paperEdgeStrength(e.data)
      baseWidth = edgeWidthForStrength(strength, baseWidth)

      const hasSemanticEdgeColor =
        etype === 'user_link' ||
        etype === 'bib_coupling' ||
        etype === 'same_domain' ||
        etype === 'same_method' ||
        etype === 'suggested_link' ||
        (etype === 'citation' && Boolean(e.data.relation || e.data.detail?.relation) && (e.data.relation || e.data.detail?.relation) !== 'background')

      if (isSelected || isPath) {
        baseColor = (!isPath && hasSemanticEdgeColor) ? baseColor : palette.accent
        baseWidth = Math.max(baseWidth + 0.6, 2.8)
        baseAlpha = 1
      } else if (isHovered || isFocused) {
        if (!hasSemanticEdgeColor) baseColor = palette.accent
        baseWidth = Math.max(baseWidth + 0.6, 1.8)
        baseAlpha = 0.94
      }

      const finalAlpha = baseAlpha * e.visualOpacity
      if (finalAlpha < 0.02) continue

      targetCtx.save()
      targetCtx.strokeStyle = hexToRgba(baseColor, finalAlpha)
      targetCtx.lineWidth = baseWidth
      if (dash.length) targetCtx.setLineDash(dash)

      const ctrl = e.curveOffset
        ? toScr(
            getEdgeControlPoint(e.sourceNode.x, e.sourceNode.y, e.targetNode.x, e.targetNode.y, e.curveOffset).cx,
            getEdgeControlPoint(e.sourceNode.x, e.sourceNode.y, e.targetNode.x, e.targetNode.y, e.curveOffset).cy,
          )
        : null

      // Directional arrow for citation and user_link. The line ends at its base, so that a thick line does not hide it.
      let arrow = null
      let lineEnd = pB
      if (physicsConfig.showArrows && (etype === 'citation' || etype === 'user_link')) {
        const targetScreenR = clamp(e.targetNode.baseRadius * physicsConfig.nodeScale * camZoom, 3.2, 34) + 4.5
        const fromX = ctrl ? ctrl.x : pA.x
        const fromY = ctrl ? ctrl.y : pA.y
        const dx = pB.x - fromX
        const dy = pB.y - fromY
        const dist = Math.hypot(dx, dy)
        if (dist > targetScreenR + 8) {
          const angle = Math.atan2(dy, dx)
          const tipX = pB.x - Math.cos(angle) * targetScreenR
          const tipY = pB.y - Math.sin(angle) * targetScreenR
          const size = Math.max(isSelected || isHovered ? 8.5 : 6.5, baseWidth * 2.6)
          arrow = { tipX, tipY, angle, size }
          lineEnd = { x: tipX - Math.cos(angle) * size * 0.78, y: tipY - Math.sin(angle) * size * 0.78 }
        }
      }

      targetCtx.beginPath()
      targetCtx.moveTo(pA.x, pA.y)
      if (ctrl) targetCtx.quadraticCurveTo(ctrl.x, ctrl.y, lineEnd.x, lineEnd.y)
      else targetCtx.lineTo(lineEnd.x, lineEnd.y)
      targetCtx.stroke()
      targetCtx.setLineDash([])
      if (arrow) drawArrowhead(targetCtx, arrow.tipX, arrow.tipY, arrow.angle, arrow.size, hexToRgba(baseColor, Math.min(1, finalAlpha + 0.12)))

      // Inline relation pill on user_link (always when focused/zoomed), classified citation, or domain/method edges (on hover/select)
      const citRel = etype === 'citation' ? (e.data.relation || e.data.detail?.relation) : null
      const showUserRelPill = etype === 'user_link' && (isSelected || isHovered || isFocused || camZoom >= 0.92)
      const showCitationRelPill = etype === 'citation' && citRel && citRel !== 'background' && (isSelected || isHovered || isFocused)
      const showAxisPill = (etype === 'same_domain' || etype === 'same_method' || etype === 'bib_coupling') && (isSelected || isHovered)
      // The strength shows on a link that is pointed at or selected, and on every link of a selected paper
      const touchesSelectedNode = e.sourceNode.id === selectedNodeId || e.targetNode.id === selectedNodeId
      const showStrength = strength !== null && (isSelected || isHovered || (isFocused && touchesSelectedNode))
      if (showUserRelPill || showCitationRelPill || showAxisPill || showStrength) {
        const mid = ctrl
          ? quadBezierPoint(0.5, pA.x, pA.y, ctrl.x, ctrl.y, pB.x, pB.y)
          : { x: (pA.x + pB.x) / 2, y: (pA.y + pB.y) / 2 }
        let relLabel = ''
        if (showUserRelPill) {
          const relKey = e.data.relation || 'related'
          relLabel = relationLabels[relKey] || relKey
        } else if (showCitationRelPill) {
          relLabel = relationLabels.citation?.[citRel] || citRel
        } else if (showAxisPill && etype === 'same_domain') {
          relLabel = e.data.shared_domain || relationLabels.same_domain || 'Domain'
        } else if (showAxisPill && etype === 'same_method') {
          relLabel = e.data.shared_method || relationLabels.same_method || 'Method'
        } else if (showAxisPill) {
          relLabel = relationLabels.bib_coupling || `Refs (${e.data.shared_ref_count || 2})`
        }
        if (relLabel.length > 26) relLabel = `${relLabel.slice(0, 25)}…`
        if (showStrength) relLabel = relLabel ? `${relLabel} · ${strength}%` : `${strength}%`
        pills.push({ mid, relLabel, baseColor, opacity: e.visualOpacity })
      }

      targetCtx.restore()
    }

    // Labels go on top of every line
    targetCtx.save()
    for (const { mid, relLabel, baseColor, opacity } of pills) {
      targetCtx.font = '600 9.5px Inter, -apple-system, BlinkMacSystemFont, sans-serif'
      const tw = targetCtx.measureText(relLabel).width
      const pw = tw + 10
      const ph = 16
      targetCtx.fillStyle = hexToRgba(palette.bgPanel, 0.92 * opacity)
      targetCtx.strokeStyle = hexToRgba(baseColor, 0.75 * opacity)
      targetCtx.lineWidth = 1
      targetCtx.beginPath()
      drawRoundedRectPath(targetCtx, mid.x - pw / 2, mid.y - ph / 2, pw, ph, 8)
      targetCtx.fill()
      targetCtx.stroke()
      targetCtx.fillStyle = palette.isLight
        ? hexToRgba(baseColor, Math.min(1, opacity + 0.1))
        : hexToRgba(palette.textPrimary, Math.min(1, opacity + 0.1))
      targetCtx.textAlign = 'center'
      targetCtx.textBaseline = 'middle'
      targetCtx.fillText(relLabel, mid.x, mid.y + 0.5)
    }
    targetCtx.restore()

    // 2. Draw interactive link creation tether
    if (linkingSourceNode && linkPointerWorld) {
      const pA = toScr(linkingSourceNode.x, linkingSourceNode.y)
      const pB = linkSnapTargetNode
        ? toScr(linkSnapTargetNode.x, linkSnapTargetNode.y)
        : toScr(linkPointerWorld.x, linkPointerWorld.y)
      const ctrl = getEdgeControlPoint(pA.x, pA.y, pB.x, pB.y, 18)
      targetCtx.save()
      targetCtx.strokeStyle = palette.accent
      targetCtx.lineWidth = 2.4
      targetCtx.setLineDash([6, 4])
      targetCtx.beginPath()
      targetCtx.moveTo(pA.x, pA.y)
      targetCtx.quadraticCurveTo(ctrl.x, ctrl.y, pB.x, pB.y)
      targetCtx.stroke()
      targetCtx.setLineDash([])
      const angle = Math.atan2(pB.y - ctrl.cy, pB.x - ctrl.cx)
      drawArrowhead(targetCtx, pB.x, pB.y, angle, 9, palette.accent)
      targetCtx.restore()
    }

    // 3. Draw Nodes
    const labelCandidates = []
    const baseFontSize = clamp(11.2 + (camZoom - 0.8) * 1.4, 10.5, 13)

    for (let i = 0; i < visibleNodes.length; i++) {
      const n = visibleNodes[i]
      const scr = toScr(n.x, n.y)
      const screenR = clamp(n.baseRadius * physicsConfig.nodeScale * camZoom, 3.2, 34)
      if (scr.x + screenR + 120 < 0 || scr.x - screenR - 120 > renderW || scr.y + screenR + 60 < 0 || scr.y - screenR - 60 > renderH) {
        continue
      }

      const isHovered = n.id === hoveredNodeId || n === linkSnapTargetNode
      const isSelected = n.id === selectedNodeId
      const isMulti = multiSelectedPaperIds.has(n.id)
      const isSearch = searchMatchIds.has(n.id)
      const isGap = gapNodeIds.has(n.id)
      const isPath = pathNodeIds.has(n.id)
      const isNeighbor = Boolean(activeFocusNodeIds && activeFocusNodeIds.has(n.id) && !isHovered && !isSelected)
      const isUnreadPrereq = currentLens === 'lineage' && n.data.isUnreadPrerequisite

      const color = getNodeColor(n)
      const shape = getNodeShape(n.data.type)
      const alphaNode = n.visualOpacity

      targetCtx.save()

      // Soft ambient glow for hovered / selected / multi / search / gap
      if (isHovered || isSelected || isMulti || isPath || isGap || isUnreadPrereq) {
        const glowColor = isGap ? palette.error : isUnreadPrereq ? palette.warning : isSearch ? palette.success : (isSelected || isHovered || isMulti || isPath ? palette.accent : color)
        const glowR = screenR + (isHovered || isSelected ? 10 : 7)
        const grad = targetCtx.createRadialGradient(scr.x, scr.y, screenR * 0.5, scr.x, scr.y, glowR)
        grad.addColorStop(0, hexToRgba(glowColor, 0.38 * alphaNode))
        grad.addColorStop(1, hexToRgba(glowColor, 0))
        targetCtx.fillStyle = grad
        targetCtx.beginPath()
        targetCtx.arc(scr.x, scr.y, glowR, 0, Math.PI * 2)
        targetCtx.fill()
      }

      // Main silhouette
      drawNodeShape(targetCtx, shape, scr.x, scr.y, screenR)
      if (n.data.isGhost) {
        targetCtx.fillStyle = hexToRgba(palette.bgPanel, 0.88 * alphaNode)
        targetCtx.fill()
        targetCtx.setLineDash([4, 3])
        targetCtx.strokeStyle = hexToRgba(palette.accent, 0.92 * alphaNode)
        targetCtx.lineWidth = 1.8
        targetCtx.stroke()
        targetCtx.setLineDash([])
      } else if (currentLens === 'activity' && n.data.type === 'paper' && !n.data.isRead && Number(n.data.activityScore || 0) < 1) {
        // Unread & untouched papers render as hollow rings in Activity lens
        targetCtx.fillStyle = hexToRgba(palette.bgCanvas, 0.9 * alphaNode)
        targetCtx.fill()
        targetCtx.strokeStyle = hexToRgba(color, 0.85 * alphaNode)
        targetCtx.lineWidth = 2
        targetCtx.stroke()
      } else {
        const fillOpacity = n.data.type === 'paper' && !n.data.isRead && colorBy !== 'status' ? 0.86 : 0.96
        targetCtx.fillStyle = hexToRgba(color, fillOpacity * alphaNode)
        targetCtx.fill()
        targetCtx.strokeStyle = hexToRgba(palette.bgCanvas, 0.92 * alphaNode)
        targetCtx.lineWidth = 1.4
        targetCtx.stroke()
      }

      // Semantic rings (read / favorite / selected / gap / unread prerequisite / pin)
      if (n.data.type === 'paper' && n.data.isFavorite && !isSelected) {
        targetCtx.strokeStyle = hexToRgba(palette.warning, 0.95 * alphaNode)
        targetCtx.lineWidth = 2.2
        targetCtx.beginPath()
        targetCtx.arc(scr.x, scr.y, screenR + 2.6, 0, Math.PI * 2)
        targetCtx.stroke()
      } else if (n.data.type === 'paper' && n.data.isRead && !isSelected && colorBy !== 'status') {
        targetCtx.strokeStyle = hexToRgba(palette.success, 0.88 * alphaNode)
        targetCtx.lineWidth = 1.8
        targetCtx.beginPath()
        targetCtx.arc(scr.x, scr.y, screenR + 2.2, 0, Math.PI * 2)
        targetCtx.stroke()
      }

      if (isUnreadPrereq) {
        targetCtx.setLineDash([3, 2.5])
        targetCtx.strokeStyle = hexToRgba(palette.warning, 0.95 * alphaNode)
        targetCtx.lineWidth = 2.2
        targetCtx.beginPath()
        targetCtx.arc(scr.x, scr.y, screenR + 4.5, 0, Math.PI * 2)
        targetCtx.stroke()
        targetCtx.setLineDash([])
      }

      if (isGap) {
        targetCtx.setLineDash([3.5, 2.5])
        targetCtx.strokeStyle = hexToRgba(palette.error, 0.95 * alphaNode)
        targetCtx.lineWidth = 2.2
        targetCtx.beginPath()
        targetCtx.arc(scr.x, scr.y, screenR + 4.2, 0, Math.PI * 2)
        targetCtx.stroke()
        targetCtx.setLineDash([])
      }

      if (isSelected || isHovered || isMulti || isPath || isSearch) {
        const ringColor = isSearch && !isSelected ? palette.success : (isSelected ? palette.textPrimary : palette.accent)
        targetCtx.strokeStyle = hexToRgba(ringColor, 0.98)
        targetCtx.lineWidth = isSelected || isHovered ? 2.4 : 2
        targetCtx.beginPath()
        targetCtx.arc(scr.x, scr.y, screenR + 3, 0, Math.PI * 2)
        targetCtx.stroke()
      }

      if (n.pinned) {
        targetCtx.fillStyle = palette.textPrimary
        targetCtx.beginPath()
        targetCtx.arc(scr.x + screenR * 0.78, scr.y - screenR * 0.78, 2.6, 0, Math.PI * 2)
        targetCtx.fill()
      }

      targetCtx.restore()

      // Collect candidate for zero-overlap label pass
      const fadeThreshold = clamp(Number(physicsConfig.textFadeThreshold ?? 0.52), 0.1, 1.8)
      const isPriorityFocus = isHovered || isSelected || isNeighbor || isSearch || isPath || isGap || isMulti || isUnreadPrereq
      const zoomFade = isPriorityFocus
        ? 1
        : n.data.isHub || n.data.type === 'paper'
          ? clamp((camZoom - (fadeThreshold - 0.28)) / 0.34, 0, 1)
          : clamp((camZoom - fadeThreshold) / 0.36, 0, 1)

      const targetLabelOpacity = zoomFade * alphaNode
      if (targetLabelOpacity > 0.05) {
        const maxChars = isHovered || isSelected ? 42 : camZoom > 1.35 ? 34 : 24
        const text = truncateNodeLabel(n.data.label || n.data.shortLabel || '', maxChars)
        if (text) {
          const fontWeight = isHovered || isSelected || n.data.type === 'paper' ? 600 : 500
          const fontSize = isHovered || isSelected ? baseFontSize + 1 : (n.data.type === 'paper' ? baseFontSize : baseFontSize - 0.7)
          targetCtx.font = `${fontWeight} ${fontSize.toFixed(1)}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
          const measuredW = targetCtx.measureText(text).width
          let priority = Number(n.data.importance || 0) * 10
          if (n.data.type === 'paper') priority += 300
          else if (n.data.type === 'concept') priority += 180
          else if (n.data.type === 'tag') priority += 140
          else if (n.data.type === 'recommendation') priority += 240
          if (n.data.isHub) priority += 70
          if (isGap || isSearch || isPath || isMulti || isUnreadPrereq) priority += 550
          if (isNeighbor) priority += 720
          if (isSelected) priority += 900
          if (isHovered) priority += 1100

          labelCandidates.push({
            id: n.id,
            text,
            x: scr.x,
            y: scr.y + screenR + fontSize * 0.78 + 4,
            width: measuredW,
            height: fontSize + 3,
            fontSize,
            fontWeight,
            priority,
            forceShow: isHovered || isSelected,
            opacity: targetLabelOpacity,
            isStrong: isHovered || isSelected || isNeighbor || n.data.type === 'paper',
            isAccent: Boolean(n.data.isGhost),
          })
        }
      }
    }

    // 4. Draw Zero-Overlap Labels (guaranteed zero text-on-text collisions!)
    const placedLabels = placeLabelsWithoutOverlap(labelCandidates, { padX: 11, padY: 6 })
    targetCtx.save()
    targetCtx.textAlign = 'center'
    targetCtx.textBaseline = 'middle'
    targetCtx.lineJoin = 'round'
    for (let i = 0; i < placedLabels.length; i++) {
      const lbl = placedLabels[i]
      targetCtx.font = `${lbl.fontWeight} ${lbl.fontSize.toFixed(1)}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
      targetCtx.lineWidth = 3.8
      targetCtx.strokeStyle = hexToRgba(palette.bgCanvas, Math.min(0.96, lbl.opacity * 0.96))
      targetCtx.strokeText(lbl.text, lbl.x, lbl.y)
      const textColor = lbl.isAccent
        ? palette.accent
        : lbl.isStrong
          ? palette.textPrimary
          : palette.textSecondary
      targetCtx.fillStyle = hexToRgba(textColor, lbl.opacity)
      targetCtx.fillText(lbl.text, lbl.x, lbl.y)
    }
    targetCtx.restore()

    // 5. Box selection marquee (Shift + drag)
    if (isBoxSelecting && boxSelectStart && boxSelectCurrent) {
      const rx = Math.min(boxSelectStart.x, boxSelectCurrent.x)
      const ry = Math.min(boxSelectStart.y, boxSelectCurrent.y)
      const rw = Math.abs(boxSelectCurrent.x - boxSelectStart.x)
      const rh = Math.abs(boxSelectCurrent.y - boxSelectStart.y)
      targetCtx.save()
      targetCtx.fillStyle = hexToRgba(palette.accent, 0.12)
      targetCtx.strokeStyle = hexToRgba(palette.accent, 0.8)
      targetCtx.lineWidth = 1.2
      targetCtx.setLineDash([4, 3])
      targetCtx.fillRect(rx, ry, rw, rh)
      targetCtx.strokeRect(rx, ry, rw, rh)
      targetCtx.restore()
    }

    targetCtx.restore()
  }

  // ── Main 60fps RAF loop (auto-sleeps at rest!) ─────────────────────────────
  function tick() {
    rafId = null
    if (destroyed) return

    // 1. Physics tick
    const physicsActive = alpha > 0.0025 || alphaTarget > 0 || dragNode != null
    if (physicsActive) {
      alpha += (alphaTarget - alpha) * 0.045
      if (alpha < 0.0025 && alphaTarget === 0 && !dragNode) alpha = 0
      stepPhysicsSimulation(visibleNodes, visibleEdges, physicsConfig, {
        alpha: Math.max(alpha, 0.01),
        lens: currentLens,
        lineageLevels: lineageInfo?.levels,
        meanLineageLevel,
        groupKeyByNodeId: colorGroupsInfo?.groupKeyByNodeId,
        degreeMap: visibleDegreeMap,
      })
    }

    // 2. Smooth camera easing & pan glide
    if (!isPanning && (Math.abs(panVelocityX) > 0.08 || Math.abs(panVelocityY) > 0.08)) {
      targetCamX -= panVelocityX / camZoom
      targetCamY -= panVelocityY / camZoom
      panVelocityX *= 0.86
      panVelocityY *= 0.86
    } else if (!isPanning) {
      panVelocityX = 0
      panVelocityY = 0
    }

    const camDiffX = targetCamX - camX
    const camDiffY = targetCamY - camY
    const camDiffZ = targetCamZoom - camZoom
    const cameraMoving =
      Math.abs(camDiffX) > 0.08 ||
      Math.abs(camDiffY) > 0.08 ||
      Math.abs(camDiffZ) > 0.0008 ||
      Math.abs(panVelocityX) > 0.08 ||
      Math.abs(panVelocityY) > 0.08

    if (cameraMoving) {
      camX += camDiffX * 0.24
      camY += camDiffY * 0.24
      camZoom += camDiffZ * 0.24
    } else {
      camX = targetCamX
      camY = targetCamY
      camZoom = targetCamZoom
    }

    const zoomPct = Math.round(camZoom * 100)
    if (zoomPct !== lastReportedZoomPct) {
      lastReportedZoomPct = zoomPct
      onZoomChange && onZoomChange(zoomPct)
    }

    // 3. Smooth Obsidian hover/focus opacity interpolation
    let stillLerping = false
    for (let i = 0; i < visibleNodes.length; i++) {
      const n = visibleNodes[i]
      const target =
        !activeFocusNodeIds || activeFocusNodeIds.has(n.id) || multiSelectedPaperIds.has(n.id)
          ? 1
          : 0.14
      const diff = target - n.visualOpacity
      if (Math.abs(diff) > 0.008) {
        n.visualOpacity += diff * 0.22
        stillLerping = true
      } else {
        n.visualOpacity = target
      }
    }
    for (let i = 0; i < visibleEdges.length; i++) {
      const e = visibleEdges[i]
      const target =
        !activeFocusEdgeKeys || activeFocusEdgeKeys.has(e.key)
          ? 1
          : 0.09
      const diff = target - e.visualOpacity
      if (Math.abs(diff) > 0.008) {
        e.visualOpacity += diff * 0.22
        stillLerping = true
      } else {
        e.visualOpacity = target
      }
    }
    needsVisualLerp = stillLerping

    // 4. Draw frame
    renderFrame()

    if (physicsActive || cameraMoving || needsVisualLerp || isPanning || isBoxSelecting || linkingSourceNode) {
      rafId = requestAnimationFrame(tick)
    }
  }

  function wakeLoop() {
    if (destroyed || rafId != null) return
    rafId = requestAnimationFrame(tick)
  }

  // ── Pointer & Wheel Event Handlers ─────────────────────────────────────────
  function getCanvasLocalPoint(evt) {
    return clientPointToCanvasLocal(
      evt.clientX,
      evt.clientY,
      canvas.getBoundingClientRect(),
      width,
      height,
    )
  }

  function updateCursor() {
    if (connectMode || linkingSourceNode) {
      canvas.style.cursor = linkSnapTargetNode ? 'cell' : 'crosshair'
    } else if (dragNode || isPanning) {
      canvas.style.cursor = 'grabbing'
    } else if (hoveredNodeId || hoveredEdgeKey) {
      canvas.style.cursor = 'pointer'
    } else {
      canvas.style.cursor = 'grab'
    }
  }

  function emitMultiSelect() {
    const papers = [...multiSelectedPaperIds]
      .map(id => nodeMap.get(id)?.data)
      .filter(Boolean)
    onMultiSelectionChange && onMultiSelectionChange(papers.length >= 2 ? papers : [])
  }

  function selectNodeInternal(node, { emit = true } = {}) {
    if (!node) return
    selectedNodeId = node.id
    selectedEdgeKey = null
    pathNodeIds.clear()
    pathEdgeKeys.clear()
    recomputeVisibility({ reheat: 0.14 })
    recomputeFocusHighlight()
    wakeLoop()
    if (emit && onNodeClick) {
      const connectedEdges = allEdges
        .filter(e => e.sourceNode.id === node.id || e.targetNode.id === node.id)
        .map(e => e.data)
      const neighborIdSet = new Set()
      for (const e of connectedEdges) {
        if (e.source === node.id) neighborIdSet.add(e.target)
        else if (e.target === node.id) neighborIdSet.add(e.source)
      }
      const neighborNodes = [...neighborIdSet]
        .map(id => nodeMap.get(id)?.data)
        .filter(Boolean)
      onNodeClick(node.data, neighborNodes, connectedEdges)
    }
  }

  function onPointerDown(evt) {
    if (evt.button !== 0) return
    const pt = getCanvasLocalPoint(evt)
    pointerDownScreen = pt
    lastPointerScreen = pt
    pointerMovedDist = 0
    panVelocityX = 0
    panVelocityY = 0
    canvas.setPointerCapture?.(evt.pointerId)

    const hitNode = hitTestNode(pt.x, pt.y)
    if (hitNode) {
      // Connect mode or Alt-drag on a paper draws a live elastic link tether!
      if ((connectMode || evt.altKey) && hitNode.data.type === 'paper') {
        linkingSourceNode = hitNode
        linkPointerWorld = screenToWorld(pt.x, pt.y)
        linkSnapTargetNode = null
        updateCursor()
        wakeLoop()
        return
      }
      dragNode = hitNode
      dragNode.fx = dragNode.x
      dragNode.fy = dragNode.y
      alphaTarget = 0.28
      alpha = Math.max(alpha, 0.34)
      updateCursor()
      wakeLoop()
      return
    }

    if (evt.shiftKey) {
      isBoxSelecting = true
      boxSelectStart = pt
      boxSelectCurrent = pt
      wakeLoop()
      return
    }

    isPanning = true
    updateCursor()
    wakeLoop()
  }

  function onPointerMove(evt) {
    const pt = getCanvasLocalPoint(evt)
    if (pointerDownScreen) {
      pointerMovedDist = Math.max(pointerMovedDist, Math.hypot(pt.x - pointerDownScreen.x, pt.y - pointerDownScreen.y))
    }

    if (linkingSourceNode) {
      linkPointerWorld = screenToWorld(pt.x, pt.y)
      const hit = hitTestNode(pt.x, pt.y)
      linkSnapTargetNode = hit && hit !== linkingSourceNode && hit.data.type === 'paper' ? hit : null
      updateCursor()
      wakeLoop()
      return
    }

    if (dragNode) {
      const world = screenToWorld(pt.x, pt.y)
      dragNode.fx = world.x
      dragNode.fy = world.y
      dragNode.x = world.x
      dragNode.y = world.y
      alpha = Math.max(alpha, 0.32)
      wakeLoop()
      return
    }

    if (isBoxSelecting) {
      boxSelectCurrent = pt
      wakeLoop()
      return
    }

    if (isPanning && lastPointerScreen) {
      const dx = pt.x - lastPointerScreen.x
      const dy = pt.y - lastPointerScreen.y
      camX -= dx / camZoom
      camY -= dy / camZoom
      targetCamX = camX
      targetCamY = camY
      panVelocityX = dx * 0.72
      panVelocityY = dy * 0.72
      lastPointerScreen = pt
      wakeLoop()
      return
    }

    // Hover hit test
    const hitNode = hitTestNode(pt.x, pt.y)
    const nextHoverNodeId = hitNode ? hitNode.id : null
    const hitEdge = !hitNode ? hitTestEdge(pt.x, pt.y) : null
    const nextHoverEdgeKey = hitEdge ? hitEdge.key : null

    if (nextHoverNodeId !== hoveredNodeId || nextHoverEdgeKey !== hoveredEdgeKey) {
      hoveredNodeId = nextHoverNodeId
      hoveredEdgeKey = nextHoverEdgeKey
      recomputeFocusHighlight()
      updateCursor()
      onNodeHover && onNodeHover(hitNode ? hitNode.data : null, hitNode ? pt : null)
      wakeLoop()
    }
  }

  function onPointerUp(evt) {
    const pt = getCanvasLocalPoint(evt)
    canvas.releasePointerCapture?.(evt.pointerId)

    if (linkingSourceNode) {
      const src = linkingSourceNode
      const target = linkSnapTargetNode
      linkingSourceNode = null
      linkPointerWorld = null
      linkSnapTargetNode = null
      updateCursor()
      wakeLoop()
      if (target && target !== src && onConnectPapers) {
        onConnectPapers(src.data, target.data, pt)
      }
      pointerDownScreen = null
      return
    }

    if (isBoxSelecting && boxSelectStart && boxSelectCurrent) {
      const minX = Math.min(boxSelectStart.x, boxSelectCurrent.x)
      const maxX = Math.max(boxSelectStart.x, boxSelectCurrent.x)
      const minY = Math.min(boxSelectStart.y, boxSelectCurrent.y)
      const maxY = Math.max(boxSelectStart.y, boxSelectCurrent.y)
      multiSelectedPaperIds.clear()
      for (const n of visibleNodes) {
        if (n.data.type !== 'paper') continue
        const scr = worldToScreen(n.x, n.y)
        if (scr.x >= minX && scr.x <= maxX && scr.y >= minY && scr.y <= maxY) {
          multiSelectedPaperIds.add(n.id)
        }
      }
      isBoxSelecting = false
      boxSelectStart = null
      boxSelectCurrent = null
      pointerDownScreen = null
      emitMultiSelect()
      wakeLoop()
      return
    }

    if (dragNode) {
      const released = dragNode
      dragNode = null
      alphaTarget = 0
      if (!released.pinned) {
        released.fx = null
        released.fy = null
      }
      if (pointerMovedDist < 5) {
        // Click on node!
        if (evt.shiftKey && released.data.type === 'paper') {
          if (multiSelectedPaperIds.has(released.id)) multiSelectedPaperIds.delete(released.id)
          else multiSelectedPaperIds.add(released.id)
          emitMultiSelect()
          wakeLoop()
        } else if (typeof isPathFinderActive === 'function' && isPathFinderActive()) {
          onPathNodePick && onPathNodePick(released.data)
        } else {
          const now = Date.now()
          const isDbl = lastClickNodeId === released.id && now - lastClickTime < 340
          lastClickNodeId = released.id
          lastClickTime = now
          selectNodeInternal(released, { emit: true })
          if (isDbl && onNodeDoubleClick) {
            onNodeDoubleClick(released.data)
          }
        }
      } else {
        // Elastic spring settle after drag!
        alpha = Math.max(alpha, 0.24)
      }
      updateCursor()
      wakeLoop()
      pointerDownScreen = null
      return
    }

    if (isPanning) {
      isPanning = false
      if (pointerMovedDist < 5) {
        // Click on edge or empty canvas
        const hitEdge = hitTestEdge(pt.x, pt.y)
        if (hitEdge) {
          selectedNodeId = null
          selectedEdgeKey = hitEdge.key
          recomputeFocusHighlight()
          onEdgeClick && onEdgeClick(hitEdge.data, hitEdge.sourceNode.data, hitEdge.targetNode.data)
        } else {
          const hadSelection = Boolean(selectedNodeId || selectedEdgeKey || pathNodeIds.size || searchMatchIds.size || multiSelectedPaperIds.size || localGraph.active)
          selectedNodeId = null
          selectedEdgeKey = null
          pathNodeIds.clear()
          pathEdgeKeys.clear()
          searchMatchIds.clear()
          multiSelectedPaperIds.clear()
          if (localGraph.active) {
            localGraph = { ...localGraph, active: false, centerId: null }
          }
          emitMultiSelect()
          recomputeVisibility({ reheat: hadSelection ? 0.16 : 0 })
          onCanvasClear && onCanvasClear()
        }
      }
      updateCursor()
      wakeLoop()
    }
    pointerDownScreen = null
  }

  function onPointerLeave() {
    if (hoveredNodeId || hoveredEdgeKey) {
      hoveredNodeId = null
      hoveredEdgeKey = null
      recomputeFocusHighlight()
      onNodeHover && onNodeHover(null, null)
      wakeLoop()
    }
  }

  function onWheel(evt) {
    evt.preventDefault()
    const pt = getCanvasLocalPoint(evt)
    const before = {
      x: (pt.x - width / 2) / targetCamZoom + targetCamX,
      y: (pt.y - height / 2) / targetCamZoom + targetCamY,
    }
    const zoomFactor = Math.exp(-evt.deltaY * 0.00145)
    const nextZoom = clamp(targetCamZoom * zoomFactor, MIN_ZOOM, MAX_ZOOM)
    // Keep cursor world position anchored under mouse
    panVelocityX = 0
    panVelocityY = 0
    targetCamX = before.x - (pt.x - width / 2) / nextZoom
    targetCamY = before.y - (pt.y - height / 2) / nextZoom
    targetCamZoom = nextZoom
    wakeLoop()
  }

  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerUp)
  canvas.addEventListener('pointerleave', onPointerLeave)
  canvas.addEventListener('wheel', onWheel, { passive: false })

  let resizeObserver = null
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => resizeCanvas())
    resizeObserver.observe(container)
  }

  let themeObserver = null
  if (typeof MutationObserver !== 'undefined' && document.body) {
    themeObserver = new MutationObserver(() => {
      if (destroyed) return
      const nextPalette = getGraphPalette(container || document.body)
      const nextKey = JSON.stringify(nextPalette)
      if (nextKey === lastPaletteKey) return
      lastPaletteKey = nextKey
      palette = nextPalette
      recomputeColorGroups()
      onThemeChange && onThemeChange(nextPalette)
      wakeLoop()
    })
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme-id'],
    })
  }

  // ── Initial warm-up so the graph blooms gracefully into a balanced layout ──
  resizeCanvas()
  recomputeLineageMean()
  recomputeVisibility({ reheat: 1.0, fit: false })

  // Run 55 silent pre-settle ticks so nodes start well-spaced (then continue blooming smoothly!)
  for (let t = 0; t < 55; t++) {
    stepPhysicsSimulation(visibleNodes, visibleEdges, physicsConfig, {
      alpha: 0.9 - (t / 55) * 0.55,
      lens: currentLens,
      lineageLevels: lineageInfo?.levels,
      meanLineageLevel,
      groupKeyByNodeId: colorGroupsInfo?.groupKeyByNodeId,
      degreeMap: visibleDegreeMap,
    })
  }
  alpha = 0.42
  fitToView({ animate: false })
  wakeLoop()

  // ── Public Controller API ──────────────────────────────────────────────────
  return {
    destroyed: () => destroyed,

    destroy() {
      if (destroyed) return
      destroyed = true
      if (rafId != null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null }
      if (themeObserver) { themeObserver.disconnect(); themeObserver = null }
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointercancel', onPointerUp)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('wheel', onWheel)
      if (canvas.parentElement === container) container.removeChild(canvas)
    },

    resize: resizeCanvas,
    fitToView,

    zoomBy(factor) {
      if (!Number.isFinite(factor) || factor <= 0) return
      targetCamZoom = clamp(targetCamZoom * factor, MIN_ZOOM, MAX_ZOOM)
      wakeLoop()
    },

    getZoomPercent: () => Math.round(camZoom * 100),

    getPhysicsConfig: () => ({ ...physicsConfig }),

    setPhysicsConfig(partial) {
      physicsConfig = { ...physicsConfig, ...(partial || {}) }
      alpha = Math.max(alpha, 0.42)
      wakeLoop()
    },

    reheatLayout({ randomize = false } = {}) {
      if (randomize) {
        visibleNodes.forEach((n, idx) => {
          if (n.pinned) return
          const angle = idx * 2.399963229728653 + Math.random() * 0.4
          const r = Math.sqrt(idx + 1) * 48
          n.x = Math.cos(angle) * r
          n.y = Math.sin(angle) * r
          n.vx = 0
          n.vy = 0
        })
      }
      alpha = 0.92
      wakeLoop()
    },

    setLens(lens) {
      currentLens = lens || 'landscape'
      const preset = getLensPreset(currentLens)
      nodeVisibility = { ...createDefaultNodeTypeVisibility(), ...preset.nodeTypes }
      edgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...preset.edgeTypes }
      hideLeafNodes = preset.hideLeafNodes
      recomputeVisibility({ reheat: 0.72, fit: true })
    },

    getLens: () => currentLens,

    setColorBy(mode) {
      colorBy = mode || 'folder'
      recomputeColorGroups()
      if (currentLens === 'landscape') alpha = Math.max(alpha, 0.24)
      wakeLoop()
      return colorGroupsInfo.groups
    },

    getColorBy: () => colorBy,
    getColorGroups: () => colorGroupsInfo.groups,
    getLineageInfo: () => lineageInfo,

    setNodeLayerVisibility(nextVis) {
      nodeVisibility = { ...createDefaultNodeTypeVisibility(), ...(nextVis || {}) }
      recomputeVisibility({ reheat: 0.36 })
    },

    getNodeLayerVisibility: () => ({ ...nodeVisibility }),

    setEdgeLayerVisibility(nextVis) {
      edgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...(nextVis || {}) }
      recomputeVisibility({ reheat: 0.25 })
    },

    getEdgeLayerVisibility: () => ({ ...edgeVisibility }),

    setHideLeafNodes(flag) {
      hideLeafNodes = Boolean(flag)
      recomputeVisibility({ reheat: 0.42 })
    },

    getHideLeafNodes: () => hideLeafNodes,

    setUnreadOnly(flag) {
      unreadOnly = Boolean(flag)
      recomputeVisibility({ reheat: 0.32, fit: true })
    },

    setFolderFilter(nextFolder) {
      folderFilter = nextFolder || 'all'
      recomputeVisibility({ reheat: 0.35, fit: true })
    },

    setTagFilter(tagValue, matchedIdSet) {
      tagFilter = tagValue || 'all'
      tagMatchedIds = tagFilter === 'all' ? null : (matchedIdSet || new Set())
      recomputeVisibility({ reheat: 0.35, fit: true })
    },

    setLocalGraph({ active, centerId, depth } = {}) {
      if (depth != null) localGraph.depth = clamp(Number(depth) || 1, 1, 3)
      if (centerId !== undefined) localGraph.centerId = centerId
      if (active !== undefined) localGraph.active = Boolean(active)
      if (localGraph.active && !localGraph.centerId) {
        localGraph.centerId = selectedNodeId
      }
      recomputeVisibility({ reheat: 0.52, fit: true })
    },

    getLocalGraph: () => ({ ...localGraph }),

    setCustomFocusIds(nodeIds) {
      customFocusNodeIds = nodeIds && nodeIds.size > 0 ? new Set(nodeIds) : null
      recomputeVisibility({ reheat: 0.45, fit: true })
    },

    getCustomFocusIds: () => (customFocusNodeIds ? new Set(customFocusNodeIds) : null),

    setConnectMode(active) {
      connectMode = Boolean(active)
      if (!connectMode) {
        linkingSourceNode = null
        linkPointerWorld = null
        linkSnapTargetNode = null
      }
      updateCursor()
      wakeLoop()
    },

    isConnectMode: () => connectMode,

    setLabels({ relationLabels: nextRel, tierLabels: nextTiers, ariaLabel: nextAria } = {}) {
      if (nextRel) relationLabels = nextRel
      if (nextTiers) tierLabels = nextTiers
      if (nextAria) canvas.setAttribute('aria-label', nextAria)
      wakeLoop()
    },

    upsertEdge(edgeData) {
      if (!edgeData?.source || !edgeData?.target || !edgeData?.type) return
      // Replace existing edge with same (source, target, type)
      allEdges = allEdges.filter(
        e => !(e.data.source === edgeData.source && e.data.target === edgeData.target && e.data.type === edgeData.type),
      )
      const built = buildSimEdge(edgeData)
      if (built) {
        allEdges.push(built)
        selectedEdgeKey = built.key
        selectedNodeId = null
      }
      recomputeVisibility({ reheat: 0.36 })
    },

    removeEdge(sourceId, targetId, type = 'user_link') {
      const isUndirected =
        type === 'suggested_link' ||
        type === 'same_domain' ||
        type === 'same_method' ||
        type === 'bib_coupling'
      allEdges = allEdges.filter(
        e => !(
          e.data.type === type && (
            (e.data.source === sourceId && e.data.target === targetId) ||
            (isUndirected && e.data.source === targetId && e.data.target === sourceId)
          )
        ),
      )
      selectedEdgeKey = null
      recomputeVisibility({ reheat: 0.25 })
    },

    focusNodeById(nodeId, { select = true, zoom = 1.35 } = {}) {
      const node = nodeMap.get(nodeId)
      if (!node) return false
      if (!node.visible) {
        // Unhide its layer or exit local graph if needed
        if (localGraph.active) localGraph = { ...localGraph, active: false, centerId: null }
        if (nodeVisibility[node.data.type] === false) {
          nodeVisibility = { ...nodeVisibility, [node.data.type]: true }
        }
        if (hideLeafNodes && !node.data.isBridge) {
          hideLeafNodes = false
        }
        recomputeVisibility({ reheat: 0.2 })
      }
      if (select) {
        selectNodeInternal(node, { emit: true })
      }
      targetCamX = node.x
      targetCamY = node.y
      targetCamZoom = Math.max(targetCamZoom, zoom)
      wakeLoop()
      return true
    },

    clearSelection() {
      selectedNodeId = null
      selectedEdgeKey = null
      pathNodeIds.clear()
      pathEdgeKeys.clear()
      multiSelectedPaperIds.clear()
      emitMultiSelect()
      recomputeVisibility({ reheat: 0.12 })
    },

    clearMultiSelection() {
      multiSelectedPaperIds.clear()
      emitMultiSelect()
      wakeLoop()
    },

    setSearchMatches(nodeIds) {
      searchMatchIds = new Set(nodeIds || [])
      recomputeVisibility({ reheat: 0.12 })
      if (searchMatchIds.size > 0) {
        const matchedNodes = visibleNodes.filter(n => searchMatchIds.has(n.id))
        if (matchedNodes.length > 0) fitNodesToView(matchedNodes, { animate: true, padding: 84 })
      }
    },

    setKnowledgeGaps(nodeIds) {
      gapNodeIds = new Set(nodeIds || [])
      recomputeVisibility({ reheat: 0.14 })
      if (gapNodeIds.size > 0) {
        const gapNodes = visibleNodes.filter(n => gapNodeIds.has(n.id))
        if (gapNodes.length > 0) fitNodesToView(gapNodes, { animate: true, padding: 84 })
      }
    },

    // Nodes that stay keep their place, and only new ones move the view: to `fitIds`, or else to the whole graph.
    setGhostRecommendations(ghostData, { onSelectedRemoved = null, fitIds = null, covered = 0 } = {}) {
      const previous = new Map(allNodes.filter(n => n.data.isGhost).map(n => [n.id, n]))
      // Remove existing ghosts
      for (let i = allNodes.length - 1; i >= 0; i--) {
        if (allNodes[i].data.isGhost) {
          nodeMap.delete(allNodes[i].id)
          allNodes.splice(i, 1)
        }
      }
      allEdges = allEdges.filter(e => !e.data.isGhost)

      const gNodes = Array.isArray(ghostData?.nodes) ? ghostData.nodes : []
      const gEdges = Array.isArray(ghostData?.edges) ? ghostData.edges : []
      gNodes.forEach((gn, idx) => {
        const anchorEdge = gEdges.find(e => e.source === gn.id || e.target === gn.id)
        const anchor = previous.has(gn.id) || !anchorEdge ? null
          : nodeMap.get(anchorEdge.source === gn.id ? anchorEdge.target : anchorEdge.source)
        const simNode = makeSimNode(gn, idx, gNodes.length)
        if (anchor) {
          const a = (idx * 1.3) + 0.5
          // Where the nodes come to rest, so that the fitted view still holds them.
          const distance = anchorEdge.type === 'citation' ? 170 : 110
          simNode.x = anchor.x + Math.cos(a) * distance
          simNode.y = anchor.y + Math.sin(a) * distance
        } else if (previous.has(gn.id)) {
          const { x, y } = previous.get(gn.id)
          Object.assign(simNode, { x, y })
        }
        nodeMap.set(gn.id, simNode)
        allNodes.push(simNode)
      })
      for (const ge of gEdges) {
        const se = buildSimEdge(ge)
        if (se) allEdges.push(se)
      }

      if (previous.has(selectedNodeId) && !nodeMap.has(selectedNodeId)) {
        selectedNodeId = null
        if (typeof onSelectedRemoved === 'function') onSelectedRemoved()
      }
      const added = gNodes.some(n => !previous.has(n.id))
      recomputeVisibility({ reheat: added ? 0.35 : 0.12, fit: added && !fitIds })
      if (added && fitIds) fitNodesToView(visibleNodes.filter(n => fitIds.includes(n.id)), { animate: true, padding: 84, covered })
    },

    findAndHighlightPath(startId, endId) {
      const res = findShortestPathInGraph(visibleNodes, visibleEdges, startId, endId)
      pathNodeIds.clear()
      pathEdgeKeys.clear()
      if (res.found) {
        res.nodes.forEach(n => pathNodeIds.add(n.id))
        res.edges.forEach(e => {
          const match = visibleEdges.find(
            ve =>
              ve.data.type === e.type &&
              ((ve.data.source === e.source && ve.data.target === e.target) ||
                (ve.data.source === e.target && ve.data.target === e.source)),
          )
          if (match) pathEdgeKeys.add(match.key)
        })
        selectedNodeId = null
        selectedEdgeKey = null
        recomputeFocusHighlight()
        const pNodes = visibleNodes.filter(n => pathNodeIds.has(n.id))
        fitNodesToView(pNodes, { animate: true, padding: 90 })
      } else {
        recomputeFocusHighlight()
      }
      wakeLoop()
      return res
    },

    clearPathHighlight() {
      pathNodeIds.clear()
      pathEdgeKeys.clear()
      recomputeFocusHighlight()
      wakeLoop()
    },

    togglePin(nodeId) {
      const node = nodeMap.get(nodeId)
      if (!node) return false
      node.pinned = !node.pinned
      if (node.pinned) {
        node.fx = node.x
        node.fy = node.y
      } else {
        node.fx = null
        node.fy = null
        alpha = Math.max(alpha, 0.25)
      }
      wakeLoop()
      return node.pinned
    },

    isPinned(nodeId) {
      return Boolean(nodeMap.get(nodeId)?.pinned)
    },

    getNodeData(nodeId) {
      return nodeMap.get(nodeId)?.data || null
    },

    getNeighborsAndEdges(nodeId) {
      const edges = allEdges
        .filter(e => e.sourceNode.id === nodeId || e.targetNode.id === nodeId)
        .map(e => e.data)
      const neighborIds = new Set()
      for (const e of edges) {
        if (e.source === nodeId) neighborIds.add(e.target)
        else if (e.target === nodeId) neighborIds.add(e.source)
      }
      const neighbors = [...neighborIds].map(id => nodeMap.get(id)?.data).filter(Boolean)
      return { neighbors, edges }
    },

    getVisibleStats() {
      let papers = 0
      for (const n of visibleNodes) {
        if (n.data.type === 'paper') papers += 1
      }
      return {
        visibleNodes: visibleNodes.length,
        visiblePapers: papers,
        visibleEdges: visibleEdges.filter(e => !e.data.isGhost).length,
        totalNodes: allNodes.filter(n => !n.data.isGhost).length,
      }
    },

    exportPng() {
      const off = document.createElement('canvas')
      const scale = 2
      off.width = Math.round(width * scale)
      off.height = Math.round(height * scale)
      const octx = off.getContext('2d')
      renderFrame(octx, { renderW: width, renderH: height, scaleDpr: scale, solidBg: true })
      return off.toDataURL('image/png')
    },
  }
}
