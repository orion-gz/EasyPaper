/**
 * Pure-JS layered DAG layout engine for EasyPaper's declarative `ArchitectureDiagram` widget.
 * Computes compact, legible node coordinates, 2.5D stacked layer clearance/metadata, automatic
 * wide-block spanning across parallel branches, and smooth SVG edges (straight vertical/horizontal
 * anchors, parallel 2.5D ghost edges, and side-arced skip connections) for TB, BT, and LR flows.
 */

export const STACK_LAYERS = 2
export const STACK_STEP_X = 6
export const STACK_STEP_Y = 6

// CJK Ideographs, Hiragana, Katakana, Hangul, CJK/Fullwidth punctuation & forms
const WIDE_GLYPH_RE = /[\u1100-\u11FF\u2E80-\u303F\u3040-\u309F\u30A0-\u30FF\u3100-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7AF\uF900-\uFAFF\uFE10-\uFE1F\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6\u{1B000}-\u{1B2FF}\u{20000}-\u{3FFFF}]/u

export function visualTextUnits(text) {
  let units = 0
  for (const ch of String(text || '')) {
    units += WIDE_GLYPH_RE.test(ch) ? 1.85 : 1.0
  }
  return units
}

const FALSY_STACK_STRINGS = new Set(['false', '0', 'no', 'none', 'off'])
const TRUTHY_STACK_STRINGS = new Set(['true', 'yes', 'on'])

export function normalizeNodeStack(node, direction = 'TB') {
  const isLR = String(direction || 'TB').toUpperCase() === 'LR'
  const rawStack = node?.stack
  const explicitLabel = typeof node?.stackLabel === 'string' ? node.stackLabel.trim().slice(0, 16) : ''
  const explicitOff = rawStack === false || (
    typeof rawStack === 'string' && FALSY_STACK_STRINGS.has(rawStack.trim().toLowerCase())
  )

  let isStacked = false
  let stackLabel = ''

  if (rawStack === true) {
    isStacked = true
  } else if (typeof rawStack === 'number' && Number.isFinite(rawStack) && Math.trunc(rawStack) >= 2) {
    isStacked = true
    stackLabel = `×${Math.trunc(rawStack)}`
  } else if (typeof rawStack === 'string') {
    const cleaned = rawStack.trim().slice(0, 16)
    const lowered = cleaned.toLowerCase()
    if (TRUTHY_STACK_STRINGS.has(lowered)) {
      isStacked = true
    } else if (cleaned && !explicitOff) {
      isStacked = true
      stackLabel = cleaned
    }
  }

  if (explicitLabel && !explicitOff) {
    isStacked = true
    stackLabel = explicitLabel
  }

  const stackDepth = isStacked ? STACK_LAYERS : 0
  const stackOffsetX = stackDepth * STACK_STEP_X
  const stackOffsetY = stackDepth * STACK_STEP_Y
  const braceLabelWidth = stackLabel ? Math.max(18, Math.ceil(visualTextUnits(stackLabel) * 7.4 + 8)) : 0
  const rightExtra = isStacked
    ? (!isLR && stackLabel ? stackOffsetX + 18 + braceLabelWidth : stackOffsetX)
    : 0
  const topExtra = isStacked
    ? (isLR && stackLabel ? stackOffsetY + 26 : stackOffsetY)
    : 0

  return {
    isStacked,
    stackLabel,
    stackDepth,
    stackStepX: STACK_STEP_X,
    stackStepY: STACK_STEP_Y,
    stackOffsetX,
    stackOffsetY,
    braceLabelWidth,
    rightExtra,
    topExtra,
  }
}

export function buildStackBrace(node, direction = 'TB') {
  if (!node?.isStacked || !node?.stackLabel) return null
  const isLR = String(direction || 'TB').toUpperCase() === 'LR'
  if (isLR) {
    const leftX = node.stackOffsetX + 8
    const rightX = node.width + node.stackOffsetX - 8
    const midX = (leftX + rightX) / 2
    const baseY = -node.stackOffsetY - 4
    const curveY = baseY - 4
    const tipY = baseY - 8
    const pathD = [
      `M ${leftX} ${baseY}`,
      `C ${leftX} ${curveY}, ${leftX + 4} ${curveY}, ${Math.min(leftX + 8, midX - 2)} ${curveY}`,
      `L ${midX - 4} ${curveY}`,
      `C ${midX - 1} ${curveY}, ${midX} ${tipY + 1}, ${midX} ${tipY}`,
      `C ${midX} ${tipY + 1}, ${midX + 1} ${curveY}, ${midX + 4} ${curveY}`,
      `L ${Math.max(rightX - 8, midX + 2)} ${curveY}`,
      `C ${rightX - 4} ${curveY}, ${rightX} ${curveY}, ${rightX} ${baseY}`,
    ].join(' ')
    return {
      pathD,
      labelX: midX,
      labelY: tipY - 4,
      labelAnchor: 'middle',
    }
  }

  const bx = node.width + node.stackOffsetX + 3
  const topY = -node.stackOffsetY + 3
  const botY = node.height - 3
  const midY = (topY + botY) / 2
  const curveX = bx + 4
  const tipX = bx + 8
  const pathD = [
    `M ${bx} ${topY}`,
    `C ${curveX} ${topY}, ${curveX} ${topY + 4}, ${curveX} ${Math.min(topY + 8, midY - 2)}`,
    `L ${curveX} ${midY - 4}`,
    `C ${curveX} ${midY - 1}, ${tipX - 1} ${midY}, ${tipX} ${midY}`,
    `C ${tipX - 1} ${midY}, ${curveX} ${midY + 1}, ${curveX} ${midY + 4}`,
    `L ${curveX} ${Math.max(botY - 8, midY + 2)}`,
    `C ${curveX} ${botY - 4}, ${curveX} ${botY}, ${bx - 2} ${botY}`,
  ].join(' ')
  return {
    pathD,
    labelX: tipX + 5,
    labelY: midY + 4,
    labelAnchor: 'start',
  }
}

function buildConnectorPath(sx, sy, tx, ty, isVert, straightFan = false) {
  if (straightFan) {
    return `M ${sx} ${sy} L ${tx} ${ty}`
  }
  if (isVert) {
    if (Math.abs(sx - tx) < 1) {
      return `M ${sx} ${sy} L ${tx} ${ty}`
    }
    const midY = (sy + ty) / 2
    return `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty}`
  }
  if (Math.abs(sy - ty) < 1) {
    return `M ${sx} ${sy} L ${tx} ${ty}`
  }
  const midX = (sx + tx) / 2
  return `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`
}

export function computeArchitectureSubgraph(edges = [], focusNodeId) {
  const nodeIds = new Set()
  const upstreamIds = new Set()
  const downstreamIds = new Set()
  const edgeIndices = new Set()
  if (!focusNodeId || !Array.isArray(edges)) {
    return { nodeIds, upstreamIds, downstreamIds, edgeIndices }
  }
  nodeIds.add(focusNodeId)

  const incoming = new Map()
  const outgoing = new Map()
  edges.forEach((edge, idx) => {
    if (!edge || !edge.from || !edge.to) return
    if (!outgoing.has(edge.from)) outgoing.set(edge.from, [])
    outgoing.get(edge.from).push({ nodeId: edge.to, idx })
    if (!incoming.has(edge.to)) incoming.set(edge.to, [])
    incoming.get(edge.to).push({ nodeId: edge.from, idx })
  })

  // Backward BFS for upstream predecessors
  const upQueue = [focusNodeId]
  const upVisited = new Set([focusNodeId])
  while (upQueue.length) {
    const cur = upQueue.shift()
    for (const { nodeId, idx } of incoming.get(cur) || []) {
      edgeIndices.add(idx)
      if (!upVisited.has(nodeId)) {
        upVisited.add(nodeId)
        upstreamIds.add(nodeId)
        nodeIds.add(nodeId)
        upQueue.push(nodeId)
      }
    }
  }

  // Forward BFS for downstream successors
  const downQueue = [focusNodeId]
  const downVisited = new Set([focusNodeId])
  while (downQueue.length) {
    const cur = downQueue.shift()
    for (const { nodeId, idx } of outgoing.get(cur) || []) {
      edgeIndices.add(idx)
      if (!downVisited.has(nodeId)) {
        downVisited.add(nodeId)
        downstreamIds.add(nodeId)
        nodeIds.add(nodeId)
        downQueue.push(nodeId)
      }
    }
  }

  return { nodeIds, upstreamIds, downstreamIds, edgeIndices }
}

function estimateEdgeLabelWidth(label) {
  const s = String(label || '').trim()
  if (!s) return 0
  return Math.max(24, Math.ceil(Math.min(20, visualTextUnits(s)) * 6.0 + 12))
}

export function computeArchitectureLayout(rawNodes = [], rawEdges = [], direction = 'TB') {
  const rawDir = String(direction || 'TB').toUpperCase()
  const dir = rawDir === 'LR' ? 'LR' : (rawDir === 'BT' ? 'BT' : 'TB')
  const isVert = dir === 'TB' || dir === 'BT'
  const nodes = Array.isArray(rawNodes) ? rawNodes.filter(n => n && n.id) : []
  if (!nodes.length) {
    return { direction: dir, width: 320, height: 120, nodes: [], edges: [], layers: [] }
  }

  const enrichedNodes = nodes.map(n => ({ ...n, ...normalizeNodeStack(n, dir) }))
  const nodeMap = new Map(enrichedNodes.map(n => [n.id, n]))
  const edges = (Array.isArray(rawEdges) ? rawEdges : []).filter(
    e => e && nodeMap.has(e.from) && nodeMap.has(e.to) && e.from !== e.to,
  )

  const outMap = new Map(enrichedNodes.map(n => [n.id, []]))
  const inMap = new Map(enrichedNodes.map(n => [n.id, []]))
  const inDegree = new Map(enrichedNodes.map(n => [n.id, 0]))
  for (const e of edges) {
    outMap.get(e.from).push(e.to)
    inMap.get(e.to).push(e.from)
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1)
  }

  // Topological longest-path layer assignment with cycle fallback
  const layerOf = new Map()
  const queue = []
  for (const n of enrichedNodes) {
    if ((inDegree.get(n.id) || 0) === 0) {
      layerOf.set(n.id, 0)
      queue.push(n.id)
    }
  }
  const visitedOrder = []
  while (queue.length) {
    const u = queue.shift()
    visitedOrder.push(u)
    const uLayer = layerOf.get(u) || 0
    for (const v of outMap.get(u) || []) {
      const nextLayer = Math.max(layerOf.get(v) ?? 0, uLayer + 1)
      layerOf.set(v, nextLayer)
      const rem = (inDegree.get(v) || 1) - 1
      inDegree.set(v, rem)
      if (rem === 0) queue.push(v)
    }
  }

  // Handle any nodes involved in cycles cleanly without infinite loops
  let fallbackLayer = visitedOrder.length ? Math.max(...layerOf.values(), 0) + 1 : 0
  for (const n of enrichedNodes) {
    if (!layerOf.has(n.id)) {
      layerOf.set(n.id, fallbackLayer)
      fallbackLayer += 1
    }
  }

  // Group nodes by layer
  const maxLayer = Math.max(...layerOf.values(), 0)
  const layers = Array.from({ length: maxLayer + 1 }, () => [])
  for (const n of enrichedNodes) {
    layers[layerOf.get(n.id)].push(n)
  }

  // Single barycenter pass to minimize crossings
  const orderIndex = new Map()
  layers[0].forEach((n, idx) => orderIndex.set(n.id, idx))
  for (let l = 1; l < layers.length; l += 1) {
    layers[l].sort((a, b) => {
      const avg = (nid) => {
        const preds = (inMap.get(nid) || []).filter(p => orderIndex.has(p))
        if (!preds.length) return 1e6
        return preds.reduce((sum, p) => sum + orderIndex.get(p), 0) / preds.length
      }
      return avg(a.id) - avg(b.id)
    })
    layers[l].forEach((n, idx) => orderIndex.set(n.id, idx))
  }

  const hasStacked = enrichedNodes.some(n => n.isStacked)
  const hasSkipEdges = edges.some(e => {
    const dLayer = (layerOf.get(e.to) ?? 0) - (layerOf.get(e.from) ?? 0)
    return dLayer > 1 || dLayer <= 0 || e.style === 'dashed'
  })

  const maxPerLayer = Math.max(...layers.map(l => l.length), 1)
  const baseNodeW = isVert
    ? (maxPerLayer >= 4 ? 116 : (maxPerLayer === 3 ? 128 : (maxPerLayer === 2 ? 168 : 188)))
    : 156
  const calcNodeWidth = (n, layerSize) => {
    const labelUnits = visualTextUnits(n.label)
    const shapeUnits = visualTextUnits(n.shape)
    const neededW = Math.ceil(Math.max(labelUnits * 6.8, shapeUnits * 6.2) + 22)
    const maxNodeW = isVert
      ? (layerSize >= 4 ? 152 : (layerSize === 3 ? 172 : (layerSize === 2 ? 216 : 244)))
      : 220
    return Math.min(maxNodeW, Math.max(baseNodeW, neededW))
  }
  const nodeH = 54
  const gapSame = isVert ? (hasStacked ? 28 : 18) : (hasStacked ? 26 : 16)
  const gapCross = isVert ? (hasStacked ? 48 : 40) : (hasStacked ? 68 : 56)
  const padX = 18
  const padY = 16
  const padTop = padY + (hasStacked ? 14 : 0)
  const maxSkipLabelUnits = Math.max(0, ...edges
    .filter(e => {
      const dLayer = (layerOf.get(e.to) ?? 0) - (layerOf.get(e.from) ?? 0)
      return dLayer > 1 || dLayer <= 0 || e.style === 'dashed'
    })
    .map(e => Math.min(20, visualTextUnits(e.label))))
  const skipGutter = hasSkipEdges
    ? (isVert ? Math.max(108, Math.ceil(maxSkipLabelUnits * 6.5 + 48)) : 58)
    : 0

  const positionedNodes = []
  const posById = new Map()
  const layerBoxes = layers.map(() => [])

  if (isVert) {
    const rowSpecs = layers.map((layerNodes) => {
      let rowW = 0
      const offsets = []
      const widths = layerNodes.map(n => calcNodeWidth(n, layerNodes.length))
      layerNodes.forEach((n, i) => {
        offsets.push(rowW)
        rowW += widths[i]
        if (i < layerNodes.length - 1) {
          rowW += Math.max(gapSame, n.rightExtra + 14)
        }
      })
      return { rowW, offsets, widths }
    })
    const maxRowW = Math.max(...rowSpecs.map(r => r.rowW), baseNodeW)
    const innerCenterX = padX + maxRowW / 2

    layers.forEach((layerNodes, lIdx) => {
      const { rowW, offsets, widths } = rowSpecs[lIdx]
      const startX = innerCenterX - rowW / 2
      const visualRow = dir === 'BT' ? (layers.length - 1 - lIdx) : lIdx
      const y = padTop + visualRow * (nodeH + gapCross)
      layerNodes.forEach((n, i) => {
        const box = {
          ...n,
          layer: lIdx,
          x: Math.round(startX + offsets[i]),
          y: Math.round(y),
          width: widths[i],
          height: nodeH,
        }
        positionedNodes.push(box)
        posById.set(n.id, box)
        layerBoxes[lIdx].push(box)
      })
    })

    // Auto-span nodes that unify >= 2 parallel adjacent-layer branches (or set span=true)
    for (let lIdx = 0; lIdx < layerBoxes.length; lIdx += 1) {
      const boxes = layerBoxes[lIdx]
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i]
        const adjPreds = (inMap.get(box.id) || [])
          .map(id => posById.get(id))
          .filter(nb => nb && nb.layer === lIdx - 1)
        const adjSuccs = (outMap.get(box.id) || [])
          .map(id => posById.get(id))
          .filter(nb => nb && nb.layer === lIdx + 1)

        let spanTargets = []
        if (adjPreds.length >= 2) {
          spanTargets = adjPreds
        } else if (adjSuccs.length >= 2) {
          spanTargets = adjSuccs
        } else if (box.span === true) {
          const prevLayer = lIdx > 0 ? layerBoxes[lIdx - 1] : []
          const nextLayer = lIdx + 1 < layerBoxes.length ? layerBoxes[lIdx + 1] : []
          spanTargets = prevLayer.length >= nextLayer.length ? prevLayer : nextLayer
        }

        if (spanTargets.length >= 2) {
          const spanLeft = Math.min(...spanTargets.map(nb => nb.x))
          const spanRight = Math.max(...spanTargets.map(nb => nb.x + nb.width))
          if (spanRight - spanLeft > box.width) {
            const prevSib = i > 0 ? boxes[i - 1] : null
            const nextSib = i + 1 < boxes.length ? boxes[i + 1] : null
            const leftLimit = prevSib ? prevSib.x + prevSib.width + prevSib.rightExtra + 14 : -Infinity
            const rightLimit = nextSib ? nextSib.x - box.rightExtra - 14 : Infinity
            if (spanLeft >= leftLimit && spanRight <= rightLimit) {
              box.x = Math.round(spanLeft)
              box.width = Math.round(spanRight - spanLeft)
            }
          }
        }
      }
    }
  } else {
    // LR direction
    const colSpecs = layers.map((layerNodes) => {
      let colH = 0
      const offsets = []
      const colW = Math.max(...layerNodes.map(n => calcNodeWidth(n, layerNodes.length)), baseNodeW)
      layerNodes.forEach((n, i) => {
        if (i > 0) {
          colH += Math.max(gapSame, n.topExtra + 14)
        }
        offsets.push(colH)
        colH += nodeH
      })
      const maxRightExtra = Math.max(...layerNodes.map(n => n.rightExtra), 0)
      return { colH, colW, offsets, maxRightExtra }
    })
    const maxColH = Math.max(...colSpecs.map(c => c.colH), nodeH)
    const innerCenterY = padTop + maxColH / 2

    let curX = padX
    layers.forEach((layerNodes, lIdx) => {
      const { colH, colW, offsets, maxRightExtra } = colSpecs[lIdx]
      const startY = innerCenterY - colH / 2
      layerNodes.forEach((n, i) => {
        const box = {
          ...n,
          layer: lIdx,
          x: Math.round(curX),
          y: Math.round(startY + offsets[i]),
          width: colW,
          height: nodeH,
        }
        positionedNodes.push(box)
        posById.set(n.id, box)
        layerBoxes[lIdx].push(box)
      })
      curX += colW + Math.max(gapCross, maxRightExtra + 28)
    })

    // Auto-span vertically in LR for multi-branch nodes
    for (let lIdx = 0; lIdx < layerBoxes.length; lIdx += 1) {
      const boxes = layerBoxes[lIdx]
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i]
        const adjPreds = (inMap.get(box.id) || [])
          .map(id => posById.get(id))
          .filter(nb => nb && nb.layer === lIdx - 1)
        const adjSuccs = (outMap.get(box.id) || [])
          .map(id => posById.get(id))
          .filter(nb => nb && nb.layer === lIdx + 1)

        let spanTargets = []
        if (adjPreds.length >= 2) {
          spanTargets = adjPreds
        } else if (adjSuccs.length >= 2) {
          spanTargets = adjSuccs
        } else if (box.span === true) {
          const prevLayer = lIdx > 0 ? layerBoxes[lIdx - 1] : []
          const nextLayer = lIdx + 1 < layerBoxes.length ? layerBoxes[lIdx + 1] : []
          spanTargets = prevLayer.length >= nextLayer.length ? prevLayer : nextLayer
        }

        if (spanTargets.length >= 2) {
          const spanTop = Math.min(...spanTargets.map(nb => nb.y))
          const spanBottom = Math.max(...spanTargets.map(nb => nb.y + nb.height))
          if (spanBottom - spanTop > box.height) {
            const prevSib = i > 0 ? boxes[i - 1] : null
            const nextSib = i + 1 < boxes.length ? boxes[i + 1] : null
            const topLimit = prevSib ? prevSib.y + prevSib.height + box.topExtra + 14 : -Infinity
            const bottomLimit = nextSib ? nextSib.y - nextSib.topExtra - 14 : Infinity
            if (spanTop >= topLimit && spanBottom <= bottomLimit) {
              box.y = Math.round(spanTop)
              box.height = Math.round(spanBottom - spanTop)
            }
          }
        }
      }
    }
  }

  // Ensure positive margins after stack extrusions & spanning, and attach brace geometry
  const minX = Math.min(...positionedNodes.map(n => n.x))
  const minVisualTopY = Math.min(...positionedNodes.map(n => n.y - n.topExtra))
  const shiftX = minX < padX ? Math.ceil(padX - minX) : 0
  const shiftY = minVisualTopY < padY ? Math.ceil(padY - minVisualTopY) : 0
  positionedNodes.forEach((n) => {
    if (shiftX) n.x += shiftX
    if (shiftY) n.y += shiftY
    n.brace = buildStackBrace(n, dir)
  })

  const maxVisualRightX = Math.max(...positionedNodes.map(n => n.x + n.width + n.rightExtra), 0)
  const maxBottomY = Math.max(...positionedNodes.map(n => n.y + n.height), 0)

  const totalWidth = isVert
    ? Math.max(300, Math.ceil(maxVisualRightX + padX + skipGutter))
    : Math.max(300, Math.ceil(maxVisualRightX + padX))
  const totalHeight = isVert
    ? Math.max(120, Math.ceil(maxBottomY + padY))
    : Math.max(120, Math.ceil(maxBottomY + padY + skipGutter))

  let skipIndex = 0
  const positionedEdges = edges.map((e) => {
    const src = posById.get(e.from)
    const dst = posById.get(e.to)
    const dLayer = dst.layer - src.layer
    const isSkip = dLayer > 1 || dLayer <= 0 || e.style === 'dashed'

    if (isVert) {
      if (isSkip) {
        const laneOffset = 24 + (skipIndex % 3) * 18
        skipIndex += 1
        const sx = src.x + src.width + src.rightExtra
        const sy = src.y + src.height / 2
        const tx = dst.x + dst.width + dst.rightExtra
        const ty = dst.y + dst.height / 2
        const ctrlX = maxVisualRightX + laneOffset
        const pathD = `M ${sx} ${sy} C ${ctrlX} ${sy}, ${ctrlX} ${ty}, ${tx + 3} ${ty}`
        const labelX = ctrlX + 6
        const labelY = (sy + ty) / 2 + 3
        return {
          ...e,
          isSkip,
          pathD,
          ghostEdges: [],
          startPoint: { x: sx, y: sy },
          endPoint: { x: tx, y: ty },
          labelX,
          labelY,
          labelAnchor: 'start',
          labelWidth: estimateEdgeLabelWidth(e.label),
        }
      }

      let sx = src.x + src.width / 2
      let tx = dst.x + dst.width / 2
      if (dst.width > src.width + 20 && sx >= dst.x + 18 && sx <= dst.x + dst.width - 18) {
        tx = sx
      } else if (src.width > dst.width + 20 && tx >= src.x + 18 && tx <= src.x + src.width - 18) {
        sx = tx
      }

      const sy = dir === 'BT' ? src.y : src.y + src.height
      const ty = dir === 'BT' ? dst.y + dst.height : dst.y
      const endY = dir === 'BT' ? ty + 2 : ty - 2
      const pathD = buildConnectorPath(sx, sy, tx, endY, true)

      const ghostEdges = []
      if (src.isStacked || dst.isStacked) {
        for (let depth = STACK_LAYERS; depth >= 1; depth -= 1) {
          const ox = depth * STACK_STEP_X
          const oy = -depth * STACK_STEP_Y
          const gsx = src.isStacked ? sx + ox : sx
          let gsy = src.isStacked ? sy + oy : sy
          // In TB, a stacked source's back bottom edge sits behind the front card; emerge cleanly from front bottom
          if (dir === 'TB' && src.isStacked && gsx >= src.x && gsx <= src.x + src.width) {
            gsy = sy
          }
          let gtx
          let gty
          let showArrow
          if (dir === 'BT') {
            if (dst.isStacked) {
              gtx = tx + ox
              // Clip cleanly at front bottom border when entering behind the front card (no translucent interior bleed)
              gty = (gtx >= dst.x && gtx <= dst.x + dst.width) ? ty : ty + oy
              showArrow = false
            } else {
              gtx = Math.min(dst.x + dst.width - 10, tx + ox)
              gty = ty + 2
              showArrow = true
            }
          } else {
            if (dst.isStacked) {
              gtx = tx + ox
              gty = ty + oy - 2
              showArrow = true
            } else {
              gtx = Math.min(dst.x + dst.width - 10, tx + ox)
              gty = ty - 2
              showArrow = true
            }
          }
          const straightFan = !src.isStacked && dst.isStacked
          ghostEdges.push({
            depth,
            pathD: buildConnectorPath(gsx, gsy, gtx, gty, true, straightFan),
            showArrow,
          })
        }
      }

      const midY = (sy + ty) / 2
      const labelOffset = (src.isStacked || dst.isStacked) ? STACK_LAYERS * STACK_STEP_X + 8 : 7
      return {
        ...e,
        isSkip: false,
        pathD,
        ghostEdges,
        startPoint: { x: sx, y: sy },
        endPoint: { x: tx, y: ty },
        labelX: (sx + tx) / 2 + labelOffset,
        labelY: midY + 3,
        labelAnchor: 'start',
        labelWidth: estimateEdgeLabelWidth(e.label),
      }
    }

    // LR direction
    if (isSkip) {
      const laneOffset = 22 + (skipIndex % 3) * 16
      skipIndex += 1
      const sx = src.x + src.width / 2
      const sy = src.y + src.height
      const tx = dst.x + dst.width / 2
      const ty = dst.y + dst.height
      const ctrlY = maxBottomY + laneOffset
      const pathD = `M ${sx} ${sy} C ${sx} ${ctrlY}, ${tx} ${ctrlY}, ${tx} ${ty + 3}`
      return {
        ...e,
        isSkip,
        pathD,
        ghostEdges: [],
        startPoint: { x: sx, y: sy },
        endPoint: { x: tx, y: ty },
        labelX: (sx + tx) / 2,
        labelY: ctrlY - 4,
        labelAnchor: 'middle',
        labelWidth: estimateEdgeLabelWidth(e.label),
      }
    }

    let sy = src.y + src.height / 2
    let ty = dst.y + dst.height / 2
    if (dst.height > src.height + 20 && sy >= dst.y + 16 && sy <= dst.y + dst.height - 16) {
      ty = sy
    } else if (src.height > dst.height + 20 && ty >= src.y + 16 && ty <= src.y + src.height - 16) {
      sy = ty
    }

    const sx = src.x + src.width
    const tx = dst.x
    const pathD = buildConnectorPath(sx, sy, tx - 2, ty, false)

    const ghostEdges = []
    if (src.isStacked || dst.isStacked) {
      for (let depth = STACK_LAYERS; depth >= 1; depth -= 1) {
        const ox = depth * STACK_STEP_X
        const oy = -depth * STACK_STEP_Y
        const gsx = src.isStacked ? sx + ox : sx
        const gsy = src.isStacked ? sy + oy : sy
        const gty = dst.isStacked ? ty + oy : Math.max(dst.y + 10, ty + oy)
        const gtx = dst.isStacked
          ? ((gty >= dst.y && gty <= dst.y + dst.height) ? tx : tx + ox)
          : tx - 2
        const showArrow = !dst.isStacked
        const straightFan = !src.isStacked && dst.isStacked
        ghostEdges.push({
          depth,
          pathD: buildConnectorPath(gsx, gsy, gtx, gty, false, straightFan),
          showArrow,
        })
      }
    }

    const midX = (sx + tx) / 2
    return {
      ...e,
      isSkip: false,
      pathD,
      ghostEdges,
      startPoint: { x: sx, y: sy },
      endPoint: { x: tx, y: ty },
      labelX: midX,
      labelY: (sy + ty) / 2 - (src.isStacked || dst.isStacked ? 16 : 6),
      labelAnchor: 'middle',
      labelWidth: estimateEdgeLabelWidth(e.label),
    }
  })

  return {
    direction: dir,
    width: Math.ceil(totalWidth),
    height: Math.ceil(totalHeight),
    nodes: positionedNodes,
    edges: positionedEdges,
    layers: layers.map(layerNodes => layerNodes.map(n => n.id)),
  }
}
