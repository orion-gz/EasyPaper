/**
 * Pure-JS layered DAG layout engine for EasyPaper's declarative `ArchitectureDiagram` widget.
 * Computes compact, legible node coordinates and smooth SVG cubic Bezier edges (with graceful
 * side-arced skip connections for residual/shortcut paths) for both TB and LR directions.
 */

export function computeArchitectureLayout(rawNodes = [], rawEdges = [], direction = 'TB') {
  const dir = String(direction || 'TB').toUpperCase() === 'LR' ? 'LR' : 'TB'
  const nodes = Array.isArray(rawNodes) ? rawNodes.filter(n => n && n.id) : []
  if (!nodes.length) {
    return { direction: dir, width: 320, height: 120, nodes: [], edges: [] }
  }

  const nodeMap = new Map(nodes.map(n => [n.id, n]))
  const edges = (Array.isArray(rawEdges) ? rawEdges : []).filter(
    e => e && nodeMap.has(e.from) && nodeMap.has(e.to) && e.from !== e.to,
  )

  const outMap = new Map(nodes.map(n => [n.id, []]))
  const inMap = new Map(nodes.map(n => [n.id, []]))
  const inDegree = new Map(nodes.map(n => [n.id, 0]))
  for (const e of edges) {
    outMap.get(e.from).push(e.to)
    inMap.get(e.to).push(e.from)
    inDegree.set(e.to, (inDegree.get(e.to) || 0) + 1)
  }

  // Topological longest-path layer assignment with cycle fallback
  const layerOf = new Map()
  const queue = []
  for (const n of nodes) {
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
  for (const n of nodes) {
    if (!layerOf.has(n.id)) {
      layerOf.set(n.id, fallbackLayer)
      fallbackLayer += 1
    }
  }

  // Group nodes by layer
  const maxLayer = Math.max(...layerOf.values(), 0)
  const layers = Array.from({ length: maxLayer + 1 }, () => [])
  for (const n of nodes) {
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

  const hasSkipEdges = edges.some(e => {
    const dLayer = (layerOf.get(e.to) ?? 0) - (layerOf.get(e.from) ?? 0)
    return dLayer > 1 || dLayer <= 0 || e.style === 'dashed'
  })

  const nodeW = dir === 'TB' ? 188 : 156
  const nodeH = 54
  const gapSame = dir === 'TB' ? 18 : 16
  const gapCross = dir === 'TB' ? 40 : 56
  const padX = 18
  const padY = 16
  const skipGutter = hasSkipEdges ? (dir === 'TB' ? 108 : 58) : 0

  const maxPerLayer = Math.max(...layers.map(l => l.length), 1)
  const positionedNodes = []
  const posById = new Map()

  let totalWidth = 0
  let totalHeight = 0

  if (dir === 'TB') {
    const contentW = maxPerLayer * nodeW + (maxPerLayer - 1) * gapSame
    totalWidth = Math.max(300, padX * 2 + contentW + skipGutter)
    const innerCenterX = (totalWidth - skipGutter) / 2
    layers.forEach((layerNodes, lIdx) => {
      const rowW = layerNodes.length * nodeW + (layerNodes.length - 1) * gapSame
      const startX = innerCenterX - rowW / 2
      const y = padY + lIdx * (nodeH + gapCross)
      layerNodes.forEach((n, i) => {
        const box = {
          ...n,
          layer: lIdx,
          x: Math.round(startX + i * (nodeW + gapSame)),
          y: Math.round(y),
          width: nodeW,
          height: nodeH,
        }
        positionedNodes.push(box)
        posById.set(n.id, box)
      })
    })
    totalHeight = padY * 2 + layers.length * nodeH + Math.max(0, layers.length - 1) * gapCross
  } else {
    const contentH = maxPerLayer * nodeH + (maxPerLayer - 1) * gapSame
    totalHeight = Math.max(120, padY * 2 + contentH + skipGutter)
    const innerCenterY = (totalHeight - skipGutter) / 2
    layers.forEach((layerNodes, lIdx) => {
      const colH = layerNodes.length * nodeH + (layerNodes.length - 1) * gapSame
      const startY = innerCenterY - colH / 2
      const x = padX + lIdx * (nodeW + gapCross)
      layerNodes.forEach((n, i) => {
        const box = {
          ...n,
          layer: lIdx,
          x: Math.round(x),
          y: Math.round(startY + i * (nodeH + gapSame)),
          width: nodeW,
          height: nodeH,
        }
        positionedNodes.push(box)
        posById.set(n.id, box)
      })
    })
    totalWidth = padX * 2 + layers.length * nodeW + Math.max(0, layers.length - 1) * gapCross
  }

  let skipIndex = 0
  const maxRightX = Math.max(...positionedNodes.map(n => n.x + n.width), 0)
  const maxBottomY = Math.max(...positionedNodes.map(n => n.y + n.height), 0)

  const positionedEdges = edges.map((e) => {
    const src = posById.get(e.from)
    const dst = posById.get(e.to)
    const dLayer = dst.layer - src.layer
    const isSkip = dLayer > 1 || dLayer <= 0 || e.style === 'dashed'

    if (dir === 'TB') {
      if (isSkip) {
        const laneOffset = 24 + (skipIndex % 3) * 18
        skipIndex += 1
        const sx = src.x + src.width
        const sy = src.y + src.height / 2
        const tx = dst.x + dst.width
        const ty = dst.y + dst.height / 2
        const ctrlX = maxRightX + laneOffset
        const pathD = `M ${sx} ${sy} C ${ctrlX} ${sy}, ${ctrlX} ${ty}, ${tx + 3} ${ty}`
        const labelX = ctrlX + 6
        const labelY = (sy + ty) / 2 + 3
        return { ...e, isSkip, pathD, labelX, labelY, labelAnchor: 'start' }
      }
      const sx = src.x + src.width / 2
      const sy = src.y + src.height
      const tx = dst.x + dst.width / 2
      const ty = dst.y
      const midY = (sy + ty) / 2
      const pathD = `M ${sx} ${sy} C ${sx} ${midY}, ${tx} ${midY}, ${tx} ${ty - 2}`
      return { ...e, isSkip: false, pathD, labelX: (sx + tx) / 2 + 7, labelY: midY + 3, labelAnchor: 'start' }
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
      return { ...e, isSkip, pathD, labelX: (sx + tx) / 2, labelY: ctrlY - 4, labelAnchor: 'middle' }
    }
    const sx = src.x + src.width
    const sy = src.y + src.height / 2
    const tx = dst.x
    const ty = dst.y + dst.height / 2
    const midX = (sx + tx) / 2
    const pathD = `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx - 2} ${ty}`
    return { ...e, isSkip: false, pathD, labelX: midX, labelY: (sy + ty) / 2 - 6, labelAnchor: 'middle' }
  })

  return {
    direction: dir,
    width: Math.ceil(totalWidth),
    height: Math.ceil(totalHeight),
    nodes: positionedNodes,
    edges: positionedEdges,
  }
}
