export function buildVisualTabEntries(tabs = [], splitPairs = [], { includeStandalonePages = false } = {}) {
  const indexById = new Map()
  const tabById = new Map()
  tabs.forEach((tab, index) => {
    indexById.set(tab.id, index)
    tabById.set(tab.id, tab)
  })

  const pairedIds = new Set()
  const entries = []

  for (const pair of splitPairs) {
    const leftTab = tabById.get(pair.leftId)
    const rightTab = tabById.get(pair.rightId)
    if (!leftTab || !rightTab || pair.leftId === pair.rightId) continue
    if (pairedIds.has(pair.leftId) || pairedIds.has(pair.rightId)) continue
    pairedIds.add(pair.leftId)
    pairedIds.add(pair.rightId)
    const anchorIndex = Math.min(indexById.get(pair.leftId), indexById.get(pair.rightId))
    entries.push({ type: 'pair', pair, leftTab, rightTab, anchorIndex })
  }

  for (const tab of tabs) {
    if (pairedIds.has(tab.id)) continue
    if (!includeStandalonePages && tab.kind === 'page') continue
    entries.push({ type: 'tab', tab, anchorIndex: indexById.get(tab.id) })
  }

  entries.sort((a, b) => a.anchorIndex - b.anchorIndex)
  return entries
}

export function classifyHorizontalTabDrop({ clientX, rect, allowReorder = true } = {}) {
  const width = Math.max(1, Number(rect?.width) || 1)
  const relX = (clientX - (rect?.left || 0)) / width
  if (allowReorder) {
    if (relX < 0.25) return { mode: 'reorder-before' }
    if (relX > 0.75) return { mode: 'reorder-after' }
  }
  return { mode: relX < 0.5 ? 'split-left' : 'split-right' }
}

export function classifyVerticalTabDrop({ clientX, clientY, rect, allowReorder = true, minEdgePx = 6 } = {}) {
  const height = Math.max(1, Number(rect?.height) || 1)
  const width = Math.max(1, Number(rect?.width) || 1)
  const offsetY = clientY - (rect?.top || 0)
  if (allowReorder) {
    const edge = Math.min(height * 0.35, Math.max(minEdgePx, height * 0.22))
    if (offsetY < edge) return { mode: 'reorder-before' }
    if (offsetY > height - edge) return { mode: 'reorder-after' }
  }
  const relX = (clientX - (rect?.left || 0)) / width
  return { mode: relX < 0.5 ? 'split-left' : 'split-right' }
}
