/**
 * Pure domain model, infinite world geometry, paper layout engine,
 * free-movement & group relayout operations, connector geometry,
 * item-anchored ink math, search, and undo/redo history for Research Whiteboard.
 *
 * Intentionally DOM-free so all logic is 100% unit-testable in Node.
 */

export const MIN_ZOOM = 0.08
export const MAX_ZOOM = 4.0
export const DEFAULT_PAGE_WIDTH = 440
export const DEFAULT_PAGE_HEIGHT = 622
export const DEFAULT_STACK_WIDTH = 460
export const PAGE_GAP = 28
export const MIN_PAGE_GAP = 0
export const MAX_PAGE_GAP = 240
export const GROUP_HEADER_HEIGHT = 44
export const GROUP_HEADER_GAP = 14
export const DEFAULT_GROUP_COUNT_N = 5

export const LAYOUT_MODES = ['horizontal', 'vertical', 'grid', 'stack']

export const SHAPE_KINDS = ['rect', 'ellipse', 'diamond', 'callout', 'arrow', 'divider']

export const RELATION_TYPES = ['related', 'cites', 'extends', 'compares', 'contradicts', 'supports']

let idCounter = 0
export function createId(prefix = 'wb') {
  idCounter += 1
  return `${prefix}_${Date.now().toString(36)}_${idCounter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

export function createEmptyBoardState() {
  return {
    schemaVersion: 1,
    gridStyle: 'dots',
    groups: {},
    items: {},
    frames: {},
    connectors: {},
    strokes: [],
    savedViews: [],
  }
}

export function normalizeBoardState(raw) {
  const base = createEmptyBoardState()
  if (!raw || typeof raw !== 'object') return base
  base.schemaVersion = Number(raw.schemaVersion) || 1
  base.gridStyle = ['dots', 'grid', 'none'].includes(raw.gridStyle) ? raw.gridStyle : 'dots'
  base.groups = raw.groups && typeof raw.groups === 'object' && !Array.isArray(raw.groups) ? structuredClone(raw.groups) : {}
  base.items = raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items) ? structuredClone(raw.items) : {}
  base.frames = raw.frames && typeof raw.frames === 'object' && !Array.isArray(raw.frames) ? structuredClone(raw.frames) : {}
  base.connectors = raw.connectors && typeof raw.connectors === 'object' && !Array.isArray(raw.connectors) ? structuredClone(raw.connectors) : {}
  base.strokes = Array.isArray(raw.strokes) ? structuredClone(raw.strokes) : []
  base.savedViews = Array.isArray(raw.savedViews) ? structuredClone(raw.savedViews) : []
  return base
}

export function cloneBoardState(state) {
  return structuredClone(state)
}

export function clampZoom(zoom) {
  const value = Number(zoom)
  if (!Number.isFinite(value) || value <= 0) return 1
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value))
}

export function screenToWorld(screenX, screenY, containerRect, viewport, uiScaleX = 1, uiScaleY = uiScaleX) {
  const zoom = clampZoom(viewport.zoom)
  const sx = Number(uiScaleX) > 0 ? Number(uiScaleX) : 1
  const sy = Number(uiScaleY) > 0 ? Number(uiScaleY) : 1
  const localX = (screenX - containerRect.left) / sx
  const localY = (screenY - containerRect.top) / sy
  return {
    x: (localX - viewport.x) / zoom,
    y: (localY - viewport.y) / zoom,
  }
}

export function worldToScreen(worldX, worldY, containerRect, viewport, uiScaleX = 1, uiScaleY = uiScaleX) {
  const zoom = clampZoom(viewport.zoom)
  const sx = Number(uiScaleX) > 0 ? Number(uiScaleX) : 1
  const sy = Number(uiScaleY) > 0 ? Number(uiScaleY) : 1
  return {
    x: (worldX * zoom + viewport.x) * sx + containerRect.left,
    y: (worldY * zoom + viewport.y) * sy + containerRect.top,
  }
}

export function zoomAtScreenPoint(viewport, screenX, screenY, containerRect, nextZoom, uiScaleX = 1, uiScaleY = uiScaleX) {
  const prevZoom = clampZoom(viewport.zoom)
  const clampedNext = clampZoom(nextZoom)
  const sx = Number(uiScaleX) > 0 ? Number(uiScaleX) : 1
  const sy = Number(uiScaleY) > 0 ? Number(uiScaleY) : 1
  const worldBefore = screenToWorld(screenX, screenY, containerRect, viewport, sx, sy)
  const localX = (screenX - containerRect.left) / sx
  const localY = (screenY - containerRect.top) / sy
  return {
    x: localX - worldBefore.x * clampedNext,
    y: localY - worldBefore.y * clampedNext,
    zoom: clampedNext,
    changed: Math.abs(clampedNext - prevZoom) > 1e-6,
  }
}

export function nextZIndex(state) {
  let maxZ = 10
  for (const item of Object.values(state.items || {})) {
    if (Number.isFinite(item.zIndex) && item.zIndex > maxZ) maxZ = item.zIndex
  }
  return maxZ + 1
}

export function nextFrameZIndex(state) {
  let maxZ = 1
  for (const frame of Object.values(state.frames || {})) {
    if (Number.isFinite(frame.zIndex) && frame.zIndex > maxZ) maxZ = frame.zIndex
  }
  return maxZ + 1
}

export function clampGroupCountN(value) {
  const num = Math.floor(Number(value) || DEFAULT_GROUP_COUNT_N)
  return Math.max(2, Math.min(20, num))
}

export function clampPageGap(value) {
  if (value === null || value === undefined || value === '') return PAGE_GAP
  const num = Math.round(Number(value))
  if (!Number.isFinite(num)) return PAGE_GAP
  return Math.max(MIN_PAGE_GAP, Math.min(MAX_PAGE_GAP, num))
}

export function pageSizeForDimension(dim, baseWidth = DEFAULT_PAGE_WIDTH) {
  if (dim && Number(dim.width) > 0 && Number(dim.height) > 0) {
    const ratio = Number(dim.height) / Number(dim.width)
    return {
      w: Math.round(baseWidth),
      h: Math.round(Math.max(240, Math.min(980, baseWidth * ratio))),
    }
  }
  return { w: Math.round(baseWidth), h: Math.round(baseWidth * (DEFAULT_PAGE_HEIGHT / DEFAULT_PAGE_WIDTH)) }
}

/**
 * Compute initial coordinates for a paper's pages or N-page stacks.
 * Every produced item receives its own independent (x, y, w, h) so users
 * can freely drag or resize individual cards after placement.
 */
export function computePaperLayout({
  docId,
  title,
  filename = '',
  totalPages = 1,
  originX = 0,
  originY = 0,
  layoutMode = 'grid',
  countN = DEFAULT_GROUP_COUNT_N,
  pageGap = PAGE_GAP,
  pageDimensions = null,
  groupId = createId('grp'),
  existingPageItemsByNum = null,
  startZ = 10,
  color = 'blue',
  pageNumbers = null,
  allowLargeStack = false,
  stackWidth = DEFAULT_STACK_WIDTH,
  pageWidth = DEFAULT_PAGE_WIDTH,
}) {
  const mode = LAYOUT_MODES.includes(layoutMode) ? layoutMode : 'grid'
  const count = Math.max(1, Math.floor(Number(totalPages) || 1))
  const orderedPages = Array.isArray(pageNumbers) && pageNumbers.length > 0
    ? [...new Set(pageNumbers.filter(p => Number.isInteger(p) && p >= 1))].sort((a, b) => a - b)
    : Array.from({ length: count }, (_, idx) => idx + 1)
  const n = allowLargeStack && mode === 'stack'
    ? Math.max(1, orderedPages.length)
    : clampGroupCountN(countN)
  const gap = clampPageGap(pageGap)

  const contentTop = Math.round(originY + GROUP_HEADER_HEIGHT + GROUP_HEADER_GAP)
  const startX = Math.round(originX)
  const items = []
  let z = startZ

  const getDim = pageNum => {
    if (!pageDimensions) return null
    if (pageDimensions instanceof Map) return pageDimensions.get(pageNum) || null
    return pageDimensions[pageNum] || pageDimensions[String(pageNum)] || null
  }

  if (mode === 'stack') {
    const chunks = []
    for (let i = 0; i < orderedPages.length; i += n) {
      chunks.push(orderedPages.slice(i, i + n))
    }
    let cursorX = startX
    const stackW = Math.max(220, Math.round(Number(stackWidth) || DEFAULT_STACK_WIDTH))
    chunks.forEach((chunk, chunkIdx) => {
      const size = pageSizeForDimension(getDim(chunk[0]), stackW)
      items.push({
        id: createId('stk'),
        type: 'stack',
        docId,
        groupId,
        pages: chunk,
        activeIndex: 0,
        chunkIndex: chunkIdx,
        x: cursorX,
        y: contentTop,
        w: size.w,
        h: size.h,
        zIndex: z++,
        showTranslation: false,
        detached: false,
      })
      cursorX += size.w + gap + 14
    })
  } else if (mode === 'horizontal') {
    let cursorX = startX
    const cardW = Math.max(200, Math.round(Number(pageWidth) || DEFAULT_PAGE_WIDTH))
    for (const pageNum of orderedPages) {
      const existing = existingPageItemsByNum?.get(pageNum)
      const size = existing ? { w: existing.w, h: existing.h } : pageSizeForDimension(getDim(pageNum), cardW)
      items.push({
        ...(existing || {}),
        id: existing?.id || createId('pg'),
        type: 'page',
        docId,
        groupId,
        pageNum,
        x: cursorX,
        y: contentTop,
        w: size.w,
        h: size.h,
        zIndex: existing?.zIndex ?? z++,
        showTranslation: Boolean(existing?.showTranslation),
        detached: false,
      })
      cursorX += size.w + gap
    }
  } else if (mode === 'vertical') {
    let cursorY = contentTop
    for (const pageNum of orderedPages) {
      const existing = existingPageItemsByNum?.get(pageNum)
      const size = existing ? { w: existing.w, h: existing.h } : pageSizeForDimension(getDim(pageNum))
      items.push({
        ...(existing || {}),
        id: existing?.id || createId('pg'),
        type: 'page',
        docId,
        groupId,
        pageNum,
        x: startX,
        y: cursorY,
        w: size.w,
        h: size.h,
        zIndex: existing?.zIndex ?? z++,
        showTranslation: Boolean(existing?.showTranslation),
        detached: false,
      })
      cursorY += size.h + gap
    }
  } else {
    // 'grid': N pages per row
    let rowY = contentTop
    for (let rowStart = 0; rowStart < orderedPages.length; rowStart += n) {
      const rowPages = orderedPages.slice(rowStart, rowStart + n)
      let cursorX = startX
      let maxRowH = 0
      for (const pageNum of rowPages) {
        const existing = existingPageItemsByNum?.get(pageNum)
        const size = existing ? { w: existing.w, h: existing.h } : pageSizeForDimension(getDim(pageNum))
        items.push({
          ...(existing || {}),
          id: existing?.id || createId('pg'),
          type: 'page',
          docId,
          groupId,
          pageNum,
          x: cursorX,
          y: rowY,
          w: size.w,
          h: size.h,
          zIndex: existing?.zIndex ?? z++,
          showTranslation: Boolean(existing?.showTranslation),
          detached: false,
        })
        cursorX += size.w + gap
        if (size.h > maxRowH) maxRowH = size.h
      }
      rowY += maxRowH + gap
    }
  }

  const group = {
    id: groupId,
    docId,
    title: title || filename || docId,
    filename,
    totalPages: count,
    layoutMode: mode,
    gridColumns: n,
    stackSize: n,
    pageGap: gap,
    x: startX,
    y: Math.round(originY),
    color,
  }

  return { group, items }
}

const GROUP_COLOR_CYCLE = ['blue', 'emerald', 'amber', 'violet', 'rose', 'cyan']

export function addPaperToState(state, doc, options = {}) {
  const existingGroupCount = Object.keys(state.groups || {}).length
  const color = options.color || GROUP_COLOR_CYCLE[existingGroupCount % GROUP_COLOR_CYCLE.length]
  const totalPages = Math.max(1, Number(doc.total_pages || doc.totalPages || 1))
  const title = doc.metadata?.title || doc.title || doc.filename || doc.id
  const collapsed = Boolean(options.collapsed)
  const layoutMode = collapsed ? 'stack' : (options.layoutMode || 'grid')
  const allowLargeStack = collapsed || Boolean(options.allowLargeStack)
  const { group, items } = computePaperLayout({
    docId: doc.id,
    title,
    filename: doc.filename || '',
    totalPages,
    originX: options.originX ?? 0,
    originY: options.originY ?? 0,
    layoutMode,
    countN: options.countN ?? DEFAULT_GROUP_COUNT_N,
    pageGap: options.pageGap ?? PAGE_GAP,
    pageDimensions: options.pageDimensions || null,
    startZ: nextZIndex(state),
    color,
    pageNumbers: options.pageNumbers || null,
    allowLargeStack,
    stackWidth: options.stackWidth ?? DEFAULT_STACK_WIDTH,
    pageWidth: options.pageWidth ?? DEFAULT_PAGE_WIDTH,
  })
  if (collapsed) {
    group.collapsed = true
    group.preCollapseLayoutMode = options.preCollapseLayoutMode || 'grid'
    group.preCollapseCountN = clampGroupCountN(options.preCollapseCountN ?? DEFAULT_GROUP_COUNT_N)
  }
  if (Array.isArray(options.pageNumbers) && options.pageNumbers.length > 0 && options.pageNumbers.length < totalPages) {
    group.visiblePages = [...new Set(options.pageNumbers.filter(p => Number.isInteger(p) && p >= 1 && p <= totalPages))].sort((a, b) => a - b)
  }
  state.groups[group.id] = group
  for (const item of items) {
    state.items[item.id] = item
  }
  return { group, items }
}

export function moveItemInState(state, itemId, dx, dy) {
  const item = state.items[itemId]
  if (!item) return false
  item.x = Math.round((item.x + dx) * 10) / 10
  item.y = Math.round((item.y + dy) * 10) / 10
  if (item.groupId && (item.type === 'page' || item.type === 'stack')) {
    item.manuallyPositioned = true
  }
  return true
}

export function moveGroupInState(state, groupId, dx, dy) {
  const group = state.groups[groupId]
  if (!group) return []
  group.x = Math.round((group.x + dx) * 10) / 10
  group.y = Math.round((group.y + dy) * 10) / 10
  const movedIds = []
  for (const item of Object.values(state.items)) {
    if (item.groupId === groupId && !item.detached) {
      item.x = Math.round((item.x + dx) * 10) / 10
      item.y = Math.round((item.y + dy) * 10) / 10
      movedIds.push(item.id)
    }
  }
  return movedIds
}

export function toggleDetachItem(state, itemId) {
  const item = state.items[itemId]
  if (!item || !item.groupId) return false
  item.detached = !item.detached
  return item.detached
}

/**
 * Relayout all attached items belonging to a paper group into a new pattern
 * (horizontal / vertical / grid / stack) while preserving existing page IDs,
 * item-anchored ink strokes, and connector references wherever possible.
 */
export function relayoutGroupInState(state, groupId, layoutMode, countN, pageDimensions = null, options = {}) {
  const group = state.groups[groupId]
  if (!group) return null
  const attached = Object.values(state.items).filter(
    item => item.groupId === groupId && !item.detached && (item.type === 'page' || item.type === 'stack')
  )
  const existingPageItemsByNum = new Map()
  const pageNumbers = []
  const oldStackIds = new Map() // pageNum -> oldStackId

  for (const item of attached) {
    if (item.type === 'page') {
      existingPageItemsByNum.set(item.pageNum, item)
      pageNumbers.push(item.pageNum)
    } else if (item.type === 'stack') {
      for (const p of item.pages || []) {
        pageNumbers.push(p)
        oldStackIds.set(p, item.id)
      }
    }
  }

  const explicit = Array.isArray(options?.explicitPages) && options.explicitPages.length > 0
    ? [...new Set(options.explicitPages.filter(p => Number.isInteger(p) && p >= 1 && p <= Math.max(1, group.totalPages || 1)))].sort((a, b) => a - b)
    : null
  const normalizedPages = explicit || (pageNumbers.length > 0
    ? [...new Set(pageNumbers)].sort((a, b) => a - b)
    : Array.from({ length: Math.max(1, group.totalPages || 1) }, (_, i) => i + 1))

  const allowLargeStack = Boolean(options?.allowLargeStack)
  const n = allowLargeStack && layoutMode === 'stack'
    ? Math.max(1, normalizedPages.length)
    : clampGroupCountN(countN ?? (layoutMode === 'stack' ? group.stackSize : group.gridColumns))
  const gap = options?.pageGap !== undefined
    ? clampPageGap(options.pageGap)
    : clampPageGap(group.pageGap)
  const { group: nextGroup, items: nextItems } = computePaperLayout({
    docId: group.docId,
    title: group.title,
    filename: group.filename,
    totalPages: group.totalPages,
    originX: group.x,
    originY: group.y,
    layoutMode,
    countN: n,
    pageGap: gap,
    pageDimensions,
    groupId,
    existingPageItemsByNum,
    startZ: nextZIndex(state),
    color: group.color,
    pageNumbers: normalizedPages,
    allowLargeStack,
  })

  // Map old attached item IDs to replacement item IDs for connectors
  const idRedirect = new Map()
  if (layoutMode === 'stack') {
    for (const oldItem of attached) {
      const targetPage = oldItem.type === 'page' ? oldItem.pageNum : oldItem.pages?.[0]
      const targetStack = nextItems.find(stk => stk.pages.includes(targetPage))
      if (targetStack && oldItem.id !== targetStack.id) {
        idRedirect.set(oldItem.id, targetStack.id)
      }
    }
  } else {
    for (const oldItem of attached) {
      if (oldItem.type === 'stack') {
        const firstPage = oldItem.pages?.[oldItem.activeIndex || 0] ?? oldItem.pages?.[0]
        const targetPageItem = nextItems.find(pg => pg.pageNum === firstPage)
        if (targetPageItem) idRedirect.set(oldItem.id, targetPageItem.id)
      }
    }
  }

  const nextIdSet = new Set(nextItems.map(i => i.id))
  for (const oldItem of attached) {
    if (!nextIdSet.has(oldItem.id)) {
      delete state.items[oldItem.id]
    }
  }

  for (const item of nextItems) {
    delete item.manuallyPositioned
    state.items[item.id] = item
  }
  state.groups[groupId] = {
    ...group,
    ...nextGroup,
    gridColumns: layoutMode === 'grid' ? n : group.gridColumns || DEFAULT_GROUP_COUNT_N,
    stackSize: layoutMode === 'stack' && !allowLargeStack ? n : group.stackSize || DEFAULT_GROUP_COUNT_N,
    collapsed: Boolean(options?.collapsed),
  }

  // Redirect connectors referencing replaced IDs
  for (const conn of Object.values(state.connectors || {})) {
    if (conn.from?.targetType === 'item' && idRedirect.has(conn.from.targetId)) {
      conn.from.targetId = idRedirect.get(conn.from.targetId)
    }
    if (conn.to?.targetType === 'item' && idRedirect.has(conn.to.targetId)) {
      conn.to.targetId = idRedirect.get(conn.to.targetId)
    }
  }
  // Keep strokes attached when converting stack <-> page, preserving per-page stack ink
  const pageItemByNum = new Map(nextItems.filter(i => i.type === 'page').map(i => [i.pageNum, i]))
  const oldItemMap = new Map(attached.map(i => [i.id, i]))
  for (const stroke of state.strokes || []) {
    if (!stroke.anchorItemId) continue
    const oldItem = oldItemMap.get(stroke.anchorItemId)
    if (!oldItem) continue
    if (layoutMode === 'stack' && oldItem.type === 'page') {
      const targetStack = nextItems.find(stk => stk.pages.includes(oldItem.pageNum))
      if (targetStack) {
        stroke.anchorItemId = targetStack.id
        stroke.anchorPageNum = oldItem.pageNum
      }
    } else if (layoutMode !== 'stack' && oldItem.type === 'stack') {
      const pageNum = stroke.anchorPageNum ?? oldItem.pages?.[0]
      const targetPage = pageItemByNum.get(pageNum)
      if (targetPage) {
        stroke.anchorItemId = targetPage.id
        delete stroke.anchorPageNum
      }
    } else if (idRedirect.has(stroke.anchorItemId)) {
      stroke.anchorItemId = idRedirect.get(stroke.anchorItemId)
    }
  }

  return { group: state.groups[groupId], items: nextItems }
}

/**
 * Pop the currently displayed page out of a stack into an independent, freely movable page card.
 */
export function popPageFromStack(state, stackItemId, pageIndex = null) {
  const stack = state.items[stackItemId]
  if (!stack || stack.type !== 'stack' || !Array.isArray(stack.pages) || stack.pages.length === 0) {
    return null
  }
  const idx = pageIndex === null
    ? Math.max(0, Math.min(stack.pages.length - 1, stack.activeIndex || 0))
    : Math.max(0, Math.min(stack.pages.length - 1, pageIndex))
  const [pageNum] = stack.pages.splice(idx, 1)

  const gap = clampPageGap(stack.groupId ? state.groups?.[stack.groupId]?.pageGap : PAGE_GAP)
  const popped = {
    id: createId('pg'),
    type: 'page',
    docId: stack.docId,
    groupId: stack.groupId || null,
    pageNum,
    x: stack.x + stack.w + gap,
    y: stack.y,
    w: DEFAULT_PAGE_WIDTH,
    h: Math.round((stack.h / Math.max(1, stack.w)) * DEFAULT_PAGE_WIDTH),
    zIndex: nextZIndex(state),
    showTranslation: Boolean(stack.showTranslation),
    detached: true,
    manuallyPositioned: true,
  }
  state.items[popped.id] = popped

  // Transfer any stack-anchored strokes belonging to the popped page
  for (const stroke of state.strokes || []) {
    if (stroke.anchorItemId === stackItemId && stroke.anchorPageNum === pageNum) {
      stroke.anchorItemId = popped.id
      delete stroke.anchorPageNum
    }
  }

  if (stack.pages.length === 0) {
    delete state.items[stackItemId]
  } else {
    stack.activeIndex = Math.min(stack.activeIndex || 0, stack.pages.length - 1)
  }
  return popped
}

/**
 * Expand a single N-page stack into individual freely movable page cards.
 */
export function expandStackToPages(state, stackItemId, direction = 'horizontal') {
  const stack = state.items[stackItemId]
  if (!stack || stack.type !== 'stack' || !Array.isArray(stack.pages) || stack.pages.length === 0) {
    return []
  }
  const created = []
  let cx = stack.x
  let cy = stack.y
  const pageW = DEFAULT_PAGE_WIDTH
  const pageH = Math.round((stack.h / Math.max(1, stack.w)) * pageW)
  const gap = clampPageGap(stack.groupId ? state.groups?.[stack.groupId]?.pageGap : PAGE_GAP)
  let z = nextZIndex(state)

  for (const pageNum of stack.pages) {
    const item = {
      id: createId('pg'),
      type: 'page',
      docId: stack.docId,
      groupId: stack.groupId || null,
      pageNum,
      x: cx,
      y: cy,
      w: pageW,
      h: pageH,
      zIndex: z++,
      showTranslation: Boolean(stack.showTranslation),
      detached: Boolean(stack.detached),
    }
    state.items[item.id] = item
    created.push(item)
    if (direction === 'vertical') cy += pageH + gap
    else cx += pageW + gap
  }

  // Re-point connectors targeting the stack to the first expanded page,
  // and transfer per-page anchored strokes to their matching expanded page card.
  if (created.length > 0) {
    const replacementId = created[0].id
    const byPage = new Map(created.map(p => [p.pageNum, p.id]))
    for (const conn of Object.values(state.connectors || {})) {
      if (conn.from?.targetType === 'item' && conn.from.targetId === stackItemId) {
        conn.from.targetId = replacementId
      }
      if (conn.to?.targetType === 'item' && conn.to.targetId === stackItemId) {
        conn.to.targetId = replacementId
      }
    }
    for (const stroke of state.strokes || []) {
      if (stroke.anchorItemId === stackItemId) {
        const targetId = byPage.get(stroke.anchorPageNum) || replacementId
        stroke.anchorItemId = targetId
        delete stroke.anchorPageNum
      }
    }
  }
  delete state.items[stackItemId]
  return created
}

export function deleteGroupInState(state, groupId, includeDetached = false) {
  if (!state.groups[groupId]) return
  const removedItemIds = new Set()
  for (const [id, item] of Object.entries(state.items)) {
    if (item.groupId === groupId && !item.locked && (includeDetached || !item.detached)) {
      removedItemIds.add(id)
      delete state.items[id]
    } else if (item.groupId === groupId) {
      item.groupId = null
    }
  }
  delete state.groups[groupId]
  cleanupOrphanedReferences(state, removedItemIds, new Set([groupId]), new Set())
}

export function deleteItemsInState(state, itemIds, { force = false } = {}) {
  const removed = new Set()
  for (const id of itemIds) {
    const item = state.items[id]
    if (!item) continue
    if (item.locked && !force) continue
    removed.add(id)
    delete state.items[id]
  }
  if (removed.size === 0) return []
  // Remove paper groups that have no remaining items
  const emptyGroups = new Set()
  for (const groupId of Object.keys(state.groups)) {
    const hasRemaining = Object.values(state.items).some(item => item.groupId === groupId)
    if (!hasRemaining) {
      delete state.groups[groupId]
      emptyGroups.add(groupId)
    }
  }
  cleanupOrphanedReferences(state, removed, emptyGroups, new Set())
  return [...removed]
}

export function deleteFrameInState(state, frameId) {
  return deleteFramesInState(state, [frameId]).length > 0
}

export function deleteFramesInState(state, frameIds) {
  const removed = new Set()
  for (const frameId of frameIds || []) {
    if (!frameId || !state.frames?.[frameId]) continue
    removed.add(frameId)
    delete state.frames[frameId]
  }
  if (removed.size === 0) return []
  cleanupOrphanedReferences(state, new Set(), new Set(), removed)
  return [...removed]
}

function cleanupOrphanedReferences(state, removedItemIds, removedGroupIds, removedFrameIds) {
  for (const [connId, conn] of Object.entries(state.connectors || {})) {
    const invalid = [conn.from, conn.to].some(end => {
      if (!end) return true
      if (end.targetType === 'item') return removedItemIds.has(end.targetId) || !state.items[end.targetId]
      if (end.targetType === 'group') return removedGroupIds.has(end.targetId) || !state.groups[end.targetId]
      if (end.targetType === 'frame') return removedFrameIds.has(end.targetId) || !state.frames[end.targetId]
      return false
    })
    if (invalid) delete state.connectors[connId]
  }
  state.strokes = (state.strokes || []).filter(
    stroke => !stroke.anchorItemId || (!removedItemIds.has(stroke.anchorItemId) && Boolean(state.items[stroke.anchorItemId]))
  )
}

export function getGroupHeaderBounds(state, groupId) {
  const group = state.groups[groupId]
  if (!group) return null
  const attached = Object.values(state.items).filter(item => item.groupId === groupId && !item.detached)
  let width = 360
  if (attached.length > 0) {
    let minX = Infinity
    let maxX = -Infinity
    for (const item of attached) {
      if (item.x < minX) minX = item.x
      if (item.x + item.w > maxX) maxX = item.x + item.w
    }
    width = Math.max(320, Math.min(720, maxX - minX))
  }
  return { x: group.x, y: group.y, w: width, h: GROUP_HEADER_HEIGHT }
}

export function getTargetBounds(state, targetType, targetId) {
  if (targetType === 'item') {
    const item = state.items[targetId]
    return item ? { x: item.x, y: item.y, w: item.w, h: item.h } : null
  }
  if (targetType === 'frame') {
    const frame = state.frames[targetId]
    return frame ? { x: frame.x, y: frame.y, w: frame.w, h: frame.h } : null
  }
  if (targetType === 'group') {
    return getGroupHeaderBounds(state, targetId)
  }
  return null
}

/**
 * Move a frame and automatically move every item, group header, and unanchored
 * world stroke whose center falls inside the frame rectangle.
 */
export function moveFrameWithContents(state, frameId, dx, dy) {
  const frame = state.frames[frameId]
  if (!frame) return { items: [], groups: [] }
  const left = frame.x
  const right = frame.x + frame.w
  const top = frame.y
  const bottom = frame.y + frame.h

  const inside = (cx, cy) => cx >= left && cx <= right && cy >= top && cy <= bottom

  const movedItems = []
  const movedGroups = []

  for (const item of Object.values(state.items)) {
    const cx = item.x + item.w / 2
    const cy = item.y + item.h / 2
    if (inside(cx, cy)) {
      item.x = Math.round((item.x + dx) * 10) / 10
      item.y = Math.round((item.y + dy) * 10) / 10
      movedItems.push(item.id)
    }
  }
  for (const group of Object.values(state.groups)) {
    const hb = getGroupHeaderBounds(state, group.id)
    if (hb && inside(hb.x + hb.w / 2, hb.y + hb.h / 2)) {
      group.x = Math.round((group.x + dx) * 10) / 10
      group.y = Math.round((group.y + dy) * 10) / 10
      movedGroups.push(group.id)
    }
  }
  for (const stroke of state.strokes || []) {
    if (stroke.anchorItemId || !Array.isArray(stroke.points) || stroke.points.length === 0) continue
    let sx = 0
    let sy = 0
    for (const pt of stroke.points) {
      sx += pt[0]
      sy += pt[1]
    }
    if (inside(sx / stroke.points.length, sy / stroke.points.length)) {
      stroke.points = stroke.points.map(pt => [pt[0] + dx, pt[1] + dy, ...(pt.length > 2 ? [pt[2]] : [])])
    }
  }

  frame.x = Math.round((frame.x + dx) * 10) / 10
  frame.y = Math.round((frame.y + dy) * 10) / 10
  return { items: movedItems, groups: movedGroups }
}

export function alignItemsInState(state, itemIds, alignment) {
  const items = itemIds.map(id => state.items[id]).filter(item => item && !item.locked)
  if (items.length < 2) return false
  if (alignment === 'left') {
    const minX = Math.min(...items.map(i => i.x))
    items.forEach(i => { i.x = minX })
  } else if (alignment === 'centerX') {
    const avg = items.reduce((sum, i) => sum + i.x + i.w / 2, 0) / items.length
    items.forEach(i => { i.x = Math.round(avg - i.w / 2) })
  } else if (alignment === 'top') {
    const minY = Math.min(...items.map(i => i.y))
    items.forEach(i => { i.y = minY })
  } else if (alignment === 'distributeH' && items.length >= 3) {
    const sorted = [...items].sort((a, b) => a.x - b.x)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const totalW = sorted.reduce((acc, i) => acc + i.w, 0)
    const span = (last.x + last.w) - first.x
    const gap = (span - totalW) / (sorted.length - 1)
    let cursor = first.x
    for (const item of sorted) {
      item.x = Math.round(cursor)
      cursor += item.w + gap
    }
  } else if (alignment === 'distributeV' && items.length >= 3) {
    const sorted = [...items].sort((a, b) => a.y - b.y)
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const totalH = sorted.reduce((acc, i) => acc + i.h, 0)
    const span = (last.y + last.h) - first.y
    const gap = (span - totalH) / (sorted.length - 1)
    let cursor = first.y
    for (const item of sorted) {
      item.y = Math.round(cursor)
      cursor += item.h + gap
    }
  }
  return true
}

function anchorPointForSide(bounds, side) {
  switch (side) {
    case 'top': return { x: bounds.x + bounds.w / 2, y: bounds.y, side: 'top' }
    case 'bottom': return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h, side: 'bottom' }
    case 'left': return { x: bounds.x, y: bounds.y + bounds.h / 2, side: 'left' }
    case 'right': return { x: bounds.x + bounds.w, y: bounds.y + bounds.h / 2, side: 'right' }
    default: return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2, side: 'center' }
  }
}

export function resolveConnectorEndpoints(state, connector) {
  const bFrom = getTargetBounds(state, connector.from?.targetType, connector.from?.targetId)
  const bTo = getTargetBounds(state, connector.to?.targetType, connector.to?.targetId)
  if (!bFrom || !bTo) return null

  const cFrom = { x: bFrom.x + bFrom.w / 2, y: bFrom.y + bFrom.h / 2 }
  const cTo = { x: bTo.x + bTo.w / 2, y: bTo.y + bTo.h / 2 }
  const dx = cTo.x - cFrom.x
  const dy = cTo.y - cFrom.y

  let fromSide = connector.from?.anchor && connector.from.anchor !== 'auto' ? connector.from.anchor : null
  let toSide = connector.to?.anchor && connector.to.anchor !== 'auto' ? connector.to.anchor : null

  if (!fromSide) {
    if (Math.abs(dx) >= Math.abs(dy)) fromSide = dx >= 0 ? 'right' : 'left'
    else fromSide = dy >= 0 ? 'bottom' : 'top'
  }
  if (!toSide) {
    if (Math.abs(dx) >= Math.abs(dy)) toSide = dx >= 0 ? 'left' : 'right'
    else toSide = dy >= 0 ? 'top' : 'bottom'
  }

  return {
    from: anchorPointForSide(bFrom, fromSide),
    to: anchorPointForSide(bTo, toSide),
  }
}

export function buildConnectorGeometry(state, connector) {
  const ends = resolveConnectorEndpoints(state, connector)
  if (!ends) return null
  const { from, to } = ends
  const style = connector.style || 'curved'

  if (style === 'straight') {
    return {
      path: `M ${from.x} ${from.y} L ${to.x} ${to.y}`,
      labelX: (from.x + to.x) / 2,
      labelY: (from.y + to.y) / 2,
      from,
      to,
    }
  }

  if (style === 'orthogonal') {
    const midX = (from.x + to.x) / 2
    const midY = (from.y + to.y) / 2
    const horizontalFirst = from.side === 'left' || from.side === 'right'
    const path = horizontalFirst
      ? `M ${from.x} ${from.y} L ${midX} ${from.y} L ${midX} ${to.y} L ${to.x} ${to.y}`
      : `M ${from.x} ${from.y} L ${from.x} ${midY} L ${to.x} ${midY} L ${to.x} ${to.y}`
    return { path, labelX: midX, labelY: midY, from, to }
  }

  // Smooth cubic Bezier curved connector
  const dist = Math.hypot(to.x - from.x, to.y - from.y)
  const offset = Math.max(40, Math.min(220, dist * 0.38))
  const controlOffset = (pt, side) => {
    if (side === 'right') return { x: pt.x + offset, y: pt.y }
    if (side === 'left') return { x: pt.x - offset, y: pt.y }
    if (side === 'bottom') return { x: pt.x, y: pt.y + offset }
    if (side === 'top') return { x: pt.x, y: pt.y - offset }
    return { x: pt.x, y: pt.y }
  }
  const c1 = controlOffset(from, from.side)
  const c2 = controlOffset(to, to.side)
  // Midpoint of cubic Bezier at t = 0.5
  const labelX = 0.125 * from.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * to.x
  const labelY = 0.125 * from.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * to.y

  return {
    path: `M ${from.x} ${from.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${to.x} ${to.y}`,
    labelX,
    labelY,
    from,
    to,
  }
}

// ── Item-Anchored Ink Helpers ──────────────────────────────────────────────

const ANCHORABLE_INK_TYPES = new Set(['page', 'figure', 'stack', 'snippet', 'image'])

export function findAnchorItemAtWorldPoint(state, wx, wy) {
  let winner = null
  for (const item of Object.values(state.items || {})) {
    if (!ANCHORABLE_INK_TYPES.has(item.type)) continue
    if (wx >= item.x && wx <= item.x + item.w && wy >= item.y && wy <= item.y + item.h) {
      if (!winner || (item.zIndex || 0) >= (winner.zIndex || 0)) {
        winner = item
      }
    }
  }
  return winner
}

export function worldToItemNormalized(item, wx, wy) {
  const nx = (wx - item.x) / Math.max(1, item.w)
  const ny = (wy - item.y) / Math.max(1, item.h)
  return [
    Math.round(Math.max(-0.05, Math.min(1.05, nx)) * 10000) / 10000,
    Math.round(Math.max(-0.05, Math.min(1.05, ny)) * 10000) / 10000,
  ]
}

export function itemNormalizedToWorld(item, nx, ny) {
  return [item.x + nx * item.w, item.y + ny * item.h]
}

function perpDistSq(pt, a, b) {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  if (dx === 0 && dy === 0) {
    return (pt[0] - a[0]) ** 2 + (pt[1] - a[1]) ** 2
  }
  const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy)))
  const px = a[0] + t * dx
  const py = a[1] + t * dy
  return (pt[0] - px) ** 2 + (pt[1] - py) ** 2
}

export function simplifyStrokePoints(points, epsilon = 1.4) {
  if (!Array.isArray(points) || points.length <= 2) return points || []
  const epsSq = epsilon * epsilon
  let maxDistSq = 0
  let maxIndex = 0
  const last = points.length - 1
  for (let i = 1; i < last; i++) {
    const d = perpDistSq(points[i], points[0], points[last])
    if (d > maxDistSq) {
      maxDistSq = d
      maxIndex = i
    }
  }
  if (maxDistSq > epsSq) {
    const left = simplifyStrokePoints(points.slice(0, maxIndex + 1), epsilon)
    const right = simplifyStrokePoints(points.slice(maxIndex), epsilon)
    return left.slice(0, -1).concat(right)
  }
  return [points[0], points[last]]
}

export function pointsToSmoothSvgPath(points, scaleX = 1, scaleY = 1) {
  if (!Array.isArray(points) || points.length === 0) return ''
  const sx = p => Math.round(p[0] * scaleX * 10) / 10
  const sy = p => Math.round(p[1] * scaleY * 10) / 10
  if (points.length === 1) {
    const x = sx(points[0])
    const y = sy(points[0])
    return `M ${x} ${y} L ${x + 0.1} ${y + 0.1}`
  }
  let d = `M ${sx(points[0])} ${sy(points[0])}`
  for (let i = 1; i < points.length - 1; i++) {
    const x1 = sx(points[i])
    const y1 = sy(points[i])
    const mx = Math.round(((x1 + sx(points[i + 1])) / 2) * 10) / 10
    const my = Math.round(((y1 + sy(points[i + 1])) / 2) * 10) / 10
    d += ` Q ${x1} ${y1} ${mx} ${my}`
  }
  const end = points[points.length - 1]
  d += ` L ${sx(end)} ${sy(end)}`
  return d
}

export function strokeHitsPoint(state, stroke, wx, wy, radius = 14) {
  if (!stroke || !Array.isArray(stroke.points) || stroke.points.length === 0) return false
  let worldPts = stroke.points
  if (stroke.anchorItemId) {
    const item = state.items[stroke.anchorItemId]
    if (!item) return false
    if (item.type === 'stack' && stroke.anchorPageNum != null) {
      const activePage = item.pages?.[item.activeIndex || 0] ?? item.pages?.[0]
      if (activePage !== stroke.anchorPageNum) return false
    }
    worldPts = stroke.points.map(pt => itemNormalizedToWorld(item, pt[0], pt[1]))
  }
  const hitRadiusSq = (radius + (stroke.width || 3) / 2) ** 2
  const probe = [wx, wy]
  if (worldPts.length === 1) {
    return (worldPts[0][0] - wx) ** 2 + (worldPts[0][1] - wy) ** 2 <= hitRadiusSq
  }
  for (let i = 0; i < worldPts.length - 1; i++) {
    if (perpDistSq(probe, worldPts[i], worldPts[i + 1]) <= hitRadiusSq) return true
  }
  return false
}

// ── Bounds, Fit & Search ───────────────────────────────────────────────────

export function computeContentBounds(state, itemIdsFilter = null) {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const expand = (x, y, w, h) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x + w > maxX) maxX = x + w
    if (y + h > maxY) maxY = y + h
  }

  const filterSet = itemIdsFilter ? new Set(itemIdsFilter) : null
  for (const item of Object.values(state.items || {})) {
    if (filterSet && !filterSet.has(item.id)) continue
    expand(item.x, item.y, item.w, item.h)
  }
  if (!filterSet) {
    for (const group of Object.values(state.groups || {})) {
      const hb = getGroupHeaderBounds(state, group.id)
      if (hb) expand(hb.x, hb.y, hb.w, hb.h)
    }
    for (const frame of Object.values(state.frames || {})) {
      expand(frame.x, frame.y, frame.w, frame.h)
    }
    for (const stroke of state.strokes || []) {
      if (stroke.anchorItemId || !Array.isArray(stroke.points)) continue
      for (const pt of stroke.points) expand(pt[0], pt[1], 1, 1)
    }
  }

  if (!Number.isFinite(minX)) return null
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
}

export function computeFitViewport(bounds, containerW, containerH, padding = 72) {
  if (!bounds || containerW <= 0 || containerH <= 0) {
    return { x: containerW / 2, y: containerH / 2, zoom: 1 }
  }
  const availW = Math.max(100, containerW - padding * 2)
  const availH = Math.max(100, containerH - padding * 2)
  const zoom = clampZoom(Math.min(1.15, availW / bounds.w, availH / bounds.h))
  const cx = bounds.x + bounds.w / 2
  const cy = bounds.y + bounds.h / 2
  return {
    x: containerW / 2 - cx * zoom,
    y: containerH / 2 - cy * zoom,
    zoom,
  }
}

export function searchBoard(state, rawQuery) {
  const q = String(rawQuery || '').trim().toLowerCase()
  if (!q) return []
  const matches = []

  for (const group of Object.values(state.groups || {})) {
    const hay = `${group.title || ''} ${group.filename || ''}`.toLowerCase()
    if (hay.includes(q)) {
      const bounds = getGroupHeaderBounds(state, group.id)
      matches.push({ kind: 'group', id: group.id, label: group.title || group.filename, bounds })
    }
  }
  for (const item of Object.values(state.items || {})) {
    let hay = ''
    let label = ''
    if (item.type === 'sticky' || item.type === 'text') {
      hay = item.text || ''
      label = hay.slice(0, 60)
    } else if (item.type === 'markdown') {
      hay = `${item.title || ''} ${item.content || ''} ${(item.tags || []).join(' ')}`
      label = item.title || (item.content || '').slice(0, 60)
    } else if (item.type === 'figure') {
      hay = `${item.label || ''} ${item.caption || ''}`
      label = item.label || item.caption || 'Figure'
    } else if (item.type === 'snippet') {
      hay = `${item.label || ''} ${item.caption || ''} p.${item.pageNum || ''}`
      label = item.label || `Snippet · p.${item.pageNum || '?'}`
    } else if (item.type === 'image') {
      hay = item.title || 'Image'
      label = item.title || 'Image'
    } else if (item.type === 'matrix') {
      const cells = (item.rows || []).flat().join(' ')
      hay = `${item.title || ''} ${(item.columns || []).join(' ')} ${cells}`
      label = item.title || 'Comparison Matrix'
    } else if (item.type === 'shape') {
      hay = item.label || ''
      label = hay
    } else if (item.type === 'page') {
      hay = `p.${item.pageNum} page ${item.pageNum}`
      const grp = item.groupId ? state.groups[item.groupId] : null
      label = `${grp?.title || 'Paper'} · p.${item.pageNum}`
    }
    if (hay.toLowerCase().includes(q)) {
      matches.push({
        kind: 'item',
        itemType: item.type,
        id: item.id,
        label,
        bounds: { x: item.x, y: item.y, w: item.w, h: item.h },
      })
    }
  }
  for (const frame of Object.values(state.frames || {})) {
    if ((frame.title || '').toLowerCase().includes(q)) {
      matches.push({
        kind: 'frame',
        id: frame.id,
        label: frame.title,
        bounds: { x: frame.x, y: frame.y, w: frame.w, h: frame.h },
      })
    }
  }
  for (const conn of Object.values(state.connectors || {})) {
    const connHay = `${conn.label || ''} ${conn.description || ''}`.toLowerCase()
    if (connHay.includes(q)) {
      const geom = buildConnectorGeometry(state, conn)
      matches.push({
        kind: 'connector',
        id: conn.id,
        label: conn.label || conn.description || conn.relationType || 'Connector',
        bounds: geom ? { x: geom.labelX - 100, y: geom.labelY - 50, w: 200, h: 100 } : null,
      })
    }
  }
  return matches
}

// ── AI context ─────────────────────────────────────────────────────────────

function aiItemLines(item) {
  const join = (...parts) => parts.filter(Boolean).join(' — ')
  switch (item.type) {
    case 'sticky':
    case 'text': return item.text ? [`Sticky: ${item.text}`] : []
    case 'markdown': return [`Note: ${join(item.title, item.content)}`]
    case 'figure':
    case 'snippet': {
      const page = item.pageNum ? ` (p.${item.pageNum})` : ''
      return [`Figure: ${join(item.label, item.caption)}${page}`]
    }
    case 'matrix': return [
      [`Table: ${item.title || ''}`, ...(item.columns || [])].join(' | '),
      ...(item.rows || []).map(row => row.join(' | ')),
    ]
    case 'shape': return item.label ? [`Shape: ${item.label}`] : []
    default: return []
  }
}

function aiItemName(item) {
  if (!item) return ''
  return String(item.text || item.title || item.label || item.caption || item.type || '').slice(0, 80)
}

/**
 * The board as plain lines for an AI question: frames, papers, text items in z-order,
 * then labelled links. `itemIds` (a Set) limits it to those items; null means the whole board.
 * `excluded` (a Set of doc ids) leaves out those papers and every item taken from them.
 * Returns the text (cut at `maxChars`) and the paper ids it mentions (first 6).
 */
export function serializeBoardForAi(state, itemIds = null, { maxChars = 12000, excluded = null } = {}) {
  const isExcluded = docId => Boolean(docId && excluded?.has(docId))
  const items = Object.values(state.items || {})
    .filter(item => !isExcluded(item.docId || item.sourceDocId || state.groups?.[item.groupId]?.docId))
  const included = itemIds ? items.filter(item => itemIds.has(item.id)) : items
  const ids = new Set(included.map(item => item.id))
  const groupIds = new Set(included.map(item => item.groupId).filter(Boolean))
  const inside = (frame, item) => item.x >= frame.x && item.y >= frame.y && item.x + (item.w || 0) <= frame.x + frame.w && item.y + (item.h || 0) <= frame.y + frame.h
  const frames = Object.values(state.frames || {}).filter(frame => !itemIds || itemIds.has(frame.id) || included.some(item => inside(frame, item)))
  const groups = Object.values(state.groups || {}).filter(group => !isExcluded(group.docId) && (groupIds.has(group.id) || (!itemIds && group.docId)))
  const lines = [
    ...frames.map(frame => `Frame: ${frame.title || ''}`),
    ...groups.map(group => `Paper: ${group.title || group.filename || group.docId}`),
    ...included.slice().sort((a, b) => (a.z || 0) - (b.z || 0)).flatMap(aiItemLines),
  ]
  const endName = end => {
    if (end?.targetType === 'item' && ids.has(end.targetId)) return aiItemName(state.items[end.targetId])
    if (end?.targetType === 'group' && groups.some(group => group.id === end.targetId)) return state.groups[end.targetId].title || ''
    if (end?.targetType === 'frame' && frames.some(frame => frame.id === end.targetId)) return state.frames[end.targetId].title || ''
    return null
  }
  for (const connector of Object.values(state.connectors || {})) {
    const from = endName(connector.from)
    const to = endName(connector.to)
    if (connector.label && from != null && to != null) lines.push(`Link: ${from} → ${to}: ${connector.label}`)
  }
  let text = lines.join('\n')
  if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`
  // 12 = the request's related_doc_ids limit; the server checks policy on all of them and reads the first 6.
  const docIds = [...groups.map(group => group.docId), ...included.map(item => item.docId || item.sourceDocId)]
  return { text, docIds: [...new Set(docIds.filter(Boolean))].slice(0, 12) }
}

// ── Undo / Redo History ────────────────────────────────────────────────────

export function createHistoryManager(limit = 60) {
  let stack = []
  let index = -1

  return {
    reset(initialState) {
      stack = [cloneBoardState(initialState)]
      index = 0
    },
    push(nextState) {
      if (index < stack.length - 1) {
        stack = stack.slice(0, index + 1)
      }
      stack.push(cloneBoardState(nextState))
      if (stack.length > limit) {
        stack.shift()
      } else {
        index += 1
      }
    },
    undo() {
      if (index <= 0) return null
      index -= 1
      return cloneBoardState(stack[index])
    },
    redo() {
      if (index >= stack.length - 1) return null
      index += 1
      return cloneBoardState(stack[index])
    },
    canUndo: () => index > 0,
    canRedo: () => index >= 0 && index < stack.length - 1,
    size: () => stack.length,
  }
}

/**
 * Collect unique docIds currently placed on the whiteboard (across groups and items).
 */
export function getPlacedDocIds(state) {
  const ids = new Set()
  for (const group of Object.values(state.groups || {})) {
    if (group.docId) ids.add(group.docId)
  }
  for (const item of Object.values(state.items || {})) {
    if (item.docId) ids.add(item.docId)
  }
  return ids
}

// ── Power Editing: Duplicate, Clipboard, Lock, Layering, Nudge, Snap, Tidy ──

export function serializeItemsForClipboard(state, itemIds) {
  const idSet = new Set(itemIds)
  const items = [...idSet].map(id => state.items[id]).filter(Boolean).map(i => structuredClone(i))
  if (items.length === 0) return null
  const connectors = Object.values(state.connectors || {})
    .filter(c => c.from?.targetType === 'item' && c.to?.targetType === 'item' && idSet.has(c.from.targetId) && idSet.has(c.to.targetId))
    .map(c => structuredClone(c))
  const strokes = (state.strokes || [])
    .filter(s => s.anchorItemId && idSet.has(s.anchorItemId))
    .map(s => structuredClone(s))
  return { items, connectors, strokes }
}

export function pasteItemsIntoState(state, clipboard, { targetWorld = null, offsetX = 32, offsetY = 32 } = {}) {
  if (!clipboard || !Array.isArray(clipboard.items) || clipboard.items.length === 0) return []
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const item of clipboard.items) {
    if (item.x < minX) minX = item.x
    if (item.y < minY) minY = item.y
    if (item.x + item.w > maxX) maxX = item.x + item.w
    if (item.y + item.h > maxY) maxY = item.y + item.h
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const dx = targetWorld ? Math.round(targetWorld.x - cx) : offsetX
  const dy = targetWorld ? Math.round(targetWorld.y - cy) : offsetY

  const idMap = new Map()
  const createdIds = []
  let z = nextZIndex(state)

  for (const src of clipboard.items) {
    const copy = structuredClone(src)
    const newId = createId((copy.type || 'itm').slice(0, 3))
    idMap.set(src.id, newId)
    copy.id = newId
    copy.x = Math.round(copy.x + dx)
    copy.y = Math.round(copy.y + dy)
    copy.zIndex = z++
    copy.locked = false
    if (copy.groupId) {
      copy.detached = true
      copy.manuallyPositioned = true
    }
    state.items[newId] = copy
    createdIds.push(newId)
  }

  for (const srcConn of clipboard.connectors || []) {
    const fromId = idMap.get(srcConn.from?.targetId)
    const toId = idMap.get(srcConn.to?.targetId)
    if (!fromId || !toId) continue
    const conn = structuredClone(srcConn)
    conn.id = createId('con')
    conn.from.targetId = fromId
    conn.to.targetId = toId
    state.connectors[conn.id] = conn
  }

  for (const srcStroke of clipboard.strokes || []) {
    const newAnchor = idMap.get(srcStroke.anchorItemId)
    if (!newAnchor) continue
    const stroke = structuredClone(srcStroke)
    stroke.id = createId('str')
    stroke.anchorItemId = newAnchor
    state.strokes.push(stroke)
  }

  return createdIds
}

export function duplicateItemsInState(state, itemIds, { offsetX = 32, offsetY = 32 } = {}) {
  const payload = serializeItemsForClipboard(state, itemIds)
  if (!payload) return []
  return pasteItemsIntoState(state, payload, { offsetX, offsetY })
}

export function toggleLockItemsInState(state, itemIds) {
  const items = [...itemIds].map(id => state.items[id]).filter(Boolean)
  if (items.length === 0) return null
  const allLocked = items.every(i => Boolean(i.locked))
  const nextLocked = !allLocked
  for (const item of items) {
    item.locked = nextLocked
  }
  return nextLocked
}

export function reorderItemsInState(state, itemIds, direction) {
  const targetSet = new Set(itemIds)
  const all = Object.values(state.items || {}).sort((a, b) => (a.zIndex || 10) - (b.zIndex || 10))
  if (all.length < 2 || targetSet.size === 0) return false

  const selected = all.filter(i => targetSet.has(i.id))
  if (selected.length === 0) return false

  let ordered = all.slice()
  if (direction === 'front') {
    ordered = all.filter(i => !targetSet.has(i.id)).concat(selected)
  } else if (direction === 'back') {
    ordered = selected.concat(all.filter(i => !targetSet.has(i.id)))
  } else if (direction === 'forward') {
    for (let idx = ordered.length - 2; idx >= 0; idx--) {
      if (targetSet.has(ordered[idx].id) && !targetSet.has(ordered[idx + 1].id)) {
        const tmp = ordered[idx]
        ordered[idx] = ordered[idx + 1]
        ordered[idx + 1] = tmp
      }
    }
  } else if (direction === 'backward') {
    for (let idx = 1; idx < ordered.length; idx++) {
      if (targetSet.has(ordered[idx].id) && !targetSet.has(ordered[idx - 1].id)) {
        const tmp = ordered[idx]
        ordered[idx] = ordered[idx - 1]
        ordered[idx - 1] = tmp
      }
    }
  } else {
    return false
  }

  ordered.forEach((item, idx) => {
    item.zIndex = 10 + idx
  })
  return true
}

export function nudgeItemsInState(state, itemIds, dx, dy) {
  let moved = 0
  for (const id of itemIds) {
    const item = state.items[id]
    if (!item || item.locked) continue
    moveItemInState(state, id, dx, dy)
    moved += 1
  }
  return moved
}

export function computeSnapGuides(state, movingItemIds, proposedRect, threshold = 8) {
  const skip = new Set(movingItemIds)
  const mLeft = proposedRect.x
  const mCenterX = proposedRect.x + proposedRect.w / 2
  const mRight = proposedRect.x + proposedRect.w
  const mTop = proposedRect.y
  const mCenterY = proposedRect.y + proposedRect.h / 2
  const mBottom = proposedRect.y + proposedRect.h

  let bestDx = null
  let bestDistX = threshold + 0.001
  let guideX = null

  let bestDy = null
  let bestDistY = threshold + 0.001
  let guideY = null

  const candidates = []
  for (const item of Object.values(state.items || {})) {
    if (!skip.has(item.id)) candidates.push(item)
  }
  for (const frame of Object.values(state.frames || {})) {
    candidates.push(frame)
  }

  const mXs = [mLeft, mCenterX, mRight]
  const mYs = [mTop, mCenterY, mBottom]

  for (const other of candidates) {
    const oXs = [other.x, other.x + other.w / 2, other.x + other.w]
    const oYs = [other.y, other.y + other.h / 2, other.y + other.h]

    for (const mx of mXs) {
      for (const ox of oXs) {
        const dist = Math.abs(ox - mx)
        if (dist < bestDistX) {
          bestDistX = dist
          bestDx = ox - mx
          guideX = {
            axis: 'x',
            pos: ox,
            start: Math.min(mTop, other.y) - 24,
            end: Math.max(mBottom, other.y + other.h) + 24,
          }
        }
      }
    }

    for (const my of mYs) {
      for (const oy of oYs) {
        const dist = Math.abs(oy - my)
        if (dist < bestDistY) {
          bestDistY = dist
          bestDy = oy - my
          guideY = {
            axis: 'y',
            pos: oy,
            start: Math.min(mLeft, other.x) - 24,
            end: Math.max(mRight, other.x + other.w) + 24,
          }
        }
      }
    }
  }

  const guides = []
  if (guideX) guides.push(guideX)
  if (guideY) guides.push(guideY)
  return {
    dx: bestDx ?? 0,
    dy: bestDy ?? 0,
    guides,
  }
}

export function tidyUpItemsInState(state, itemIds, { gap = 28 } = {}) {
  const items = [...itemIds].map(id => state.items[id]).filter(i => i && !i.locked)
  if (items.length < 2) return false

  // Sort by reading order (coarse Y bands, then X)
  const avgH = items.reduce((sum, i) => sum + i.h, 0) / items.length
  const band = Math.max(80, avgH * 0.45)
  items.sort((a, b) => {
    const rowA = Math.round(a.y / band)
    const rowB = Math.round(b.y / band)
    if (rowA !== rowB) return rowA - rowB
    return a.x - b.x
  })

  const originX = Math.round(Math.min(...items.map(i => i.x)))
  const originY = Math.round(Math.min(...items.map(i => i.y)))
  const cols = Math.max(2, Math.ceil(Math.sqrt(items.length)))

  let cursorY = originY
  for (let rowStart = 0; rowStart < items.length; rowStart += cols) {
    const row = items.slice(rowStart, rowStart + cols)
    let cursorX = originX
    let maxH = 0
    for (const item of row) {
      item.x = cursorX
      item.y = cursorY
      if (item.groupId) item.manuallyPositioned = true
      cursorX += Math.round(item.w) + gap
      if (item.h > maxH) maxH = item.h
    }
    cursorY += Math.round(maxH) + gap
  }
  return true
}

export function wrapSelectionInFrame(state, itemIds, { title = 'Research Zone', color = 'blue', padding = 44 } = {}) {
  const bounds = computeContentBounds(state, [...itemIds])
  if (!bounds) return null
  const frameId = createId('frm')
  const frame = {
    id: frameId,
    title,
    x: Math.round(bounds.x - padding),
    y: Math.round(bounds.y - padding - 24),
    w: Math.round(bounds.w + padding * 2),
    h: Math.round(bounds.h + padding * 2 + 24),
    color,
    zIndex: nextFrameZIndex(state),
  }
  state.frames[frameId] = frame
  return frame
}

// ── PDF Deep Research Helpers (Page Range Filter, Cover Collapse, Snippet, Image) ──

export function parsePageRangeSpec(spec, totalPages) {
  const maxPage = Math.max(1, Math.floor(Number(totalPages) || 1))
  const trimmed = String(spec || '').trim().toLowerCase()
  if (!trimmed || trimmed === 'all' || trimmed === '*') {
    return Array.from({ length: maxPage }, (_, i) => i + 1)
  }
  const pages = new Set()
  const tokens = trimmed.split(/[\s,;]+/).filter(Boolean)
  for (const token of tokens) {
    const rangeMatch = token.match(/^(\d+)\s*[-–~]\s*(\d+)$/)
    if (rangeMatch) {
      const a = Math.max(1, Math.min(maxPage, Number(rangeMatch[1])))
      const b = Math.max(1, Math.min(maxPage, Number(rangeMatch[2])))
      const lo = Math.min(a, b)
      const hi = Math.max(a, b)
      for (let p = lo; p <= hi; p++) pages.add(p)
    } else if (/^\d+$/.test(token)) {
      const p = Number(token)
      if (p >= 1 && p <= maxPage) pages.add(p)
    }
  }
  return [...pages].sort((a, b) => a - b)
}

export function filterGroupPagesInState(state, groupId, pageNumbers, pageDimensions = null) {
  const group = state.groups[groupId]
  if (!group) return null
  const valid = [...new Set((pageNumbers || []).filter(p => Number.isInteger(p) && p >= 1 && p <= Math.max(1, group.totalPages || 1)))].sort((a, b) => a - b)
  if (valid.length === 0) return null
  const targetMode = group.collapsed ? (group.preCollapseLayoutMode || 'grid') : group.layoutMode
  const targetN = group.collapsed ? (group.preCollapseCountN || DEFAULT_GROUP_COUNT_N) : null
  const result = relayoutGroupInState(state, groupId, targetMode, targetN, pageDimensions, {
    explicitPages: valid,
    collapsed: false,
  })
  if (result?.group) {
    result.group.visiblePages = valid.length === (group.totalPages || 1) ? null : valid
    delete result.group.preCollapseLayoutMode
    delete result.group.preCollapseCountN
  }
  return result
}

export function toggleGroupCoverCollapseInState(state, groupId, pageDimensions = null) {
  const group = state.groups[groupId]
  if (!group) return null
  if (!group.collapsed) {
    const prevMode = group.layoutMode || 'grid'
    const prevN = prevMode === 'stack' ? (group.stackSize || DEFAULT_GROUP_COUNT_N) : (group.gridColumns || DEFAULT_GROUP_COUNT_N)
    const result = relayoutGroupInState(state, groupId, 'stack', null, pageDimensions, {
      allowLargeStack: true,
      collapsed: true,
    })
    if (result?.group) {
      result.group.preCollapseLayoutMode = prevMode
      result.group.preCollapseCountN = prevN
    }
    return result
  }
  const restoreMode = group.preCollapseLayoutMode || 'grid'
  const restoreN = group.preCollapseCountN || DEFAULT_GROUP_COUNT_N
  const result = relayoutGroupInState(state, groupId, restoreMode, restoreN, pageDimensions, {
    collapsed: false,
  })
  if (result?.group) {
    delete result.group.preCollapseLayoutMode
    delete result.group.preCollapseCountN
  }
  return result
}

export function createSnippetItem(state, { docId, pageNum, cropRect, originX, originY, w = 320, h = 220, label = '' }) {
  const id = createId('snp')
  const nx = Math.max(0, Math.min(0.98, Number(cropRect?.nx) || 0))
  const ny = Math.max(0, Math.min(0.98, Number(cropRect?.ny) || 0))
  const nw = Math.max(0.02, Math.min(1 - nx, Number(cropRect?.nw) || 0.5))
  const nh = Math.max(0.02, Math.min(1 - ny, Number(cropRect?.nh) || 0.3))
  const item = {
    id,
    type: 'snippet',
    docId,
    pageNum: Math.max(1, Math.floor(Number(pageNum) || 1)),
    cropRect: {
      nx: Math.round(nx * 10000) / 10000,
      ny: Math.round(ny * 10000) / 10000,
      nw: Math.round(nw * 10000) / 10000,
      nh: Math.round(nh * 10000) / 10000,
    },
    label: label || `Snippet · p.${pageNum || 1}`,
    caption: '',
    x: Math.round(originX),
    y: Math.round(originY),
    w: Math.max(140, Math.round(w)),
    h: Math.max(96, Math.round(h)),
    zIndex: nextZIndex(state),
  }
  state.items[id] = item
  return item
}

export function createImageItem(state, { imageDataUrl, width = 360, height = 260, originX = 0, originY = 0, title = 'Image' }) {
  const id = createId('img')
  const maxW = 460
  const maxH = 380
  const scale = Math.min(1, maxW / Math.max(1, width), maxH / Math.max(1, height))
  const w = Math.max(160, Math.round(width * scale))
  const h = Math.max(120, Math.round(height * scale) + 28)
  const item = {
    id,
    type: 'image',
    imageDataUrl,
    title: title || 'Image',
    x: Math.round(originX - w / 2),
    y: Math.round(originY - h / 2),
    w,
    h,
    zIndex: nextZIndex(state),
  }
  state.items[id] = item
  return item
}

// ── Comparison Matrix & Research Board Templates ───────────────────────────

export function createMatrixItem(state, { title = 'Comparison Matrix', columns = null, rows = null, originX = 0, originY = 0 }) {
  const id = createId('mtx')
  const cols = Array.isArray(columns) && columns.length > 0
    ? [...columns]
    : ['Paper', 'Method', 'Dataset', 'Key Metric', 'Limitations']
  const initRows = Array.isArray(rows) && rows.length > 0
    ? rows.map(r => cols.map((_, idx) => String(r[idx] ?? '')))
    : [cols.map(() => ''), cols.map(() => '')]
  const w = Math.max(540, Math.min(820, cols.length * 136))
  const h = Math.max(230, 86 + initRows.length * 52)
  const item = {
    id,
    type: 'matrix',
    title,
    columns: cols,
    rows: initRows,
    x: Math.round(originX - w / 2),
    y: Math.round(originY - h / 2),
    w,
    h,
    zIndex: nextZIndex(state),
  }
  state.items[id] = item
  return item
}

export function createBoardTemplateInState(state, templateKey, originX = 0, originY = 0, copy = {}) {
  const createdFrameIds = []
  const createdItemIds = []
  const createdConnectorIds = []
  const ox = Math.round(originX)
  const oy = Math.round(originY)

  const addFrame = (title, x, y, w, h, color) => {
    const id = createId('frm')
    state.frames[id] = { id, title, x, y, w, h, color, zIndex: nextFrameZIndex(state) }
    createdFrameIds.push(id)
    return state.frames[id]
  }
  const addMd = (title, content, x, y, w = 340, h = 250, color = 'neutral', tags = []) => {
    const id = createId('md')
    state.items[id] = { id, type: 'markdown', title, content, mode: 'preview', color, tags, x, y, w, h, zIndex: nextZIndex(state) }
    createdItemIds.push(id)
    return state.items[id]
  }
  const addSticky = (text, x, y, w = 240, h = 140, color = 'amber') => {
    const id = createId('stk')
    state.items[id] = { id, type: 'sticky', text, color, x, y, w, h, zIndex: nextZIndex(state) }
    createdItemIds.push(id)
    return state.items[id]
  }
  const addConnector = (fromId, toId, relationType, label) => {
    const id = createId('con')
    state.connectors[id] = {
      id,
      from: { targetType: 'item', targetId: fromId, anchor: 'auto' },
      to: { targetType: 'item', targetId: toId, anchor: 'auto' },
      label: label || '',
      relationType: relationType || 'related',
      style: 'curved',
      strokeStyle: 'solid',
      arrow: 'end',
      color: 'accent',
      source: 'user',
    }
    createdConnectorIds.push(id)
    return state.connectors[id]
  }

  if (templateKey === 'example-guide') {
    addFrame(copy.exampleZoneBaseline || '1. Baseline Paper & Problem', ox - 920, oy - 420, 470, 530, 'blue')
    addFrame(copy.exampleZoneApproaches || '2. Efficient Sequence Approaches', ox - 400, oy - 420, 840, 530, 'violet')
    addFrame(copy.exampleZoneSynthesis || '3. Synthesis & Research Questions', ox + 490, oy - 420, 460, 530, 'emerald')

    const paper1 = addMd(
      copy.examplePaper1Title || 'Vaswani et al. (NeurIPS 2017) — Attention Is All You Need',
      copy.examplePaper1Content || '### Core Idea\nReplaces recurrence/convolution with **Scaled Dot-Product & Multi-Head Self-Attention**.\n\n$$\\text{Attention}(Q,K,V)=\\text{softmax}\\!\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V$$\n\n- **Result:** WMT14 EN-DE `28.4 BLEU`\n- **Bottleneck:** $O(N^2)$ time & HBM memory with sequence length $N$',
      ox - 890,
      oy - 355,
      410,
      280,
      'blue',
      ['Transformer', 'NeurIPS 2017', 'Baseline'],
    )
    addSticky(
      copy.exampleTip1 || 'Tip 1 (PDF & Snippet): Drag a real PDF from the left drawer into this zone. Press S to crop key equations/figures as independent snippet cards, or O for side-by-side PDF + translation Quick Look.',
      ox - 890,
      oy - 55,
      410,
      140,
      'amber',
    )

    const paper2 = addMd(
      copy.examplePaper2Title || 'Dao et al. (NeurIPS 2022) — FlashAttention',
      copy.examplePaper2Content || '### IO-Aware Exact Attention\nComputes **exact** self-attention without materializing the $N\\times N$ attention matrix in HBM.\n\n- **Method:** SRAM block tiling + online softmax + backward recomputation\n- **Impact:** $O(N)$ HBM memory, **2–4× faster** GPT-2 training\n- **Trade-off:** FLOPs remain $O(N^2)$ for ultra-long contexts',
      ox - 370,
      oy - 355,
      380,
      280,
      'violet',
      ['IO-Aware', 'NeurIPS 2022', 'Exact'],
    )
    const paper3 = addMd(
      copy.examplePaper3Title || 'Gu & Dao (2023) — Mamba (Selective SSM)',
      copy.examplePaper3Content || '### Linear-Time Sequence Modeling\nReplaces attention with **input-dependent Selective State Space Models** ($\\Delta, B, C$ conditioned on $x_t$).\n\n- **Method:** Hardware-aware parallel scan in SRAM\n- **Impact:** $O(N)$ scaling, **5× higher inference throughput**\n- **Trade-off:** Fixed-size recurrent state weakens exact copy/recall',
      ox + 30,
      oy - 355,
      380,
      280,
      'violet',
      ['SSM', 'Linear-Time', '2023'],
    )
    addSticky(
      copy.exampleTip2 || 'Tip 2 (Connectors & Zones): Press C (or drag edge ports) to link papers with Extends / Compares / Contradicts labels. Drag a zone header to move all cards inside together, or click the × button / Delete to remove a zone.',
      ox - 370,
      oy - 55,
      780,
      140,
      'mint',
    )

    const synth = addMd(
      copy.exampleSynthTitle || 'Synthesis & Next Research Ideas',
      copy.exampleSynthContent || '### Key Takeaways\n- **FlashAttention** optimizes memory I/O while keeping exact retrieval quality.\n- **Mamba** breaks the $O(N^2)$ compute wall via selective state compression.\n\n### Follow-up Checklist\n- [ ] Compare Hybrid Attention + SSM models (e.g., Jamba)\n- [ ] Benchmark needle-in-a-haystack recall at 128K context\n- [ ] Select these cards and click **AI Synthesis Note**',
      ox + 520,
      oy - 355,
      400,
      280,
      'emerald',
      ['Synthesis', 'Next-Step'],
    )
    addSticky(
      copy.exampleTip3 || 'Tip 3 (AI & Present): Marquee-select multiple papers & notes, then click "AI Synthesis Note" on the top bar to draft a literature summary. Click ▶ (Presentation Mode) to tour zones slide-by-slide with a laser pointer.',
      ox + 520,
      oy - 55,
      400,
      140,
      'sky',
    )

    addConnector(paper1.id, paper2.id, 'extends', copy.exampleConnExtends || 'Solves HBM I/O bottleneck')
    addConnector(paper1.id, paper3.id, 'compares', copy.exampleConnCompares || 'O(N²) → O(N) architecture')
    addConnector(paper2.id, synth.id, 'supports', copy.exampleConnFlash || 'Exact long-context')
    addConnector(paper3.id, synth.id, 'supports', copy.exampleConnMamba || '5× inference throughput')

    const mtx = createMatrixItem(state, {
      title: copy.exampleMatrixTitle || 'Example Comparison Matrix: Transformer vs. FlashAttention vs. Mamba',
      columns: copy.exampleMatrixColumns || ['Paper', 'Year', 'Core Method', 'Complexity / Metric', 'Key Limitation'],
      rows: copy.exampleMatrixRows || [
        ['Attention Is All You Need (Vaswani et al.)', '2017', 'Multi-Head Self-Attention', 'O(N²d), WMT14 28.4 BLEU', 'Quadratic O(N²) HBM & compute cost'],
        ['FlashAttention (Dao et al.)', '2022', 'SRAM Tiling + Online Softmax', 'O(N) HBM, 3× GPT-2 speedup', 'Compute FLOPs still scale as O(N²)'],
        ['Mamba (Gu & Dao)', '2023', 'Selective SSM + Parallel Scan', 'O(N) linear, 5× throughput', 'Weaker exact copy / retrieval recall'],
      ],
      originX: ox,
      originY: oy + 320,
    })
    mtx.w = 960
    mtx.h = 300
    mtx.x = ox - 480
    mtx.y = oy + 165
    createdItemIds.push(mtx.id)
  } else if (templateKey === 'method-compare') {
    addFrame(copy.baselineZone || 'Baseline Papers', ox - 740, oy - 380, 680, 440, 'blue')
    addFrame(copy.proposedZone || 'Target / New Methods', ox + 40, oy - 380, 680, 440, 'emerald')
    const mtx = createMatrixItem(state, {
      title: copy.matrixTitle || 'Method Comparison Matrix',
      columns: copy.matrixColumns || ['Paper', 'Architecture / Method', 'Dataset', 'Metric / Score', 'Trade-offs'],
      rows: [['', '', '', '', ''], ['', '', '', '', ''], ['', '', '', '', '']],
      originX: ox - 10,
      originY: oy + 260,
    })
    createdItemIds.push(mtx.id)
  } else if (templateKey === 'experiment-ablation') {
    addFrame(copy.setupZone || 'Experimental Setup & Datasets', ox - 760, oy - 360, 480, 440, 'blue')
    addFrame(copy.resultsZone || 'Main Results & Figures', ox - 240, oy - 360, 520, 440, 'amber')
    addFrame(copy.ablationZone || 'Ablations & Error Analysis', ox + 320, oy - 360, 480, 440, 'rose')
    const mtx = createMatrixItem(state, {
      title: copy.ablationMatrixTitle || 'Ablation Study Tracker',
      columns: copy.ablationColumns || ['Variant', 'Changed Component', 'Primary Metric', 'Delta', 'Takeaway'],
      rows: [['Full Model', '-', '', '-', ''], ['w/o Component A', '', '', '', '']],
      originX: ox + 20,
      originY: oy + 250,
    })
    createdItemIds.push(mtx.id)
  } else if (templateKey === 'paper-rebuttal') {
    addFrame(copy.reviewerZone || 'Reviewer Concerns & Questions', ox - 760, oy - 340, 480, 460, 'rose')
    addFrame(copy.evidenceZone || 'Supporting Paper Evidence', ox - 240, oy - 340, 520, 460, 'amber')
    addFrame(copy.actionZone || 'Revision & Rebuttal Draft', ox + 320, oy - 340, 480, 460, 'emerald')
    addMd(
      copy.rebuttalNoteTitle || 'Rebuttal Checklist',
      copy.rebuttalNoteContent || '## Reviewer #1\n- [ ] Clarify assumption in Sec. 3\n- [ ] Add runtime comparison table\n\n## Reviewer #2\n- [ ] Cite related work',
      ox + 380,
      oy - 260,
      360,
      280,
      'emerald',
    )
  } else {
    // Default: 'lit-review'
    addFrame(copy.problemZone || '1. Problem & Motivation', ox - 780, oy - 360, 480, 440, 'blue')
    addFrame(copy.approachZone || '2. Key Approaches', ox - 260, oy - 360, 520, 440, 'violet')
    addFrame(copy.gapsZone || '3. Open Gaps & Future Ideas', ox + 300, oy - 360, 480, 440, 'emerald')
    const mtx = createMatrixItem(state, {
      title: copy.litMatrixTitle || 'Literature Survey Matrix',
      columns: copy.litColumns || ['Paper', 'Year', 'Core Idea', 'Benchmark', 'Open Gap'],
      rows: [['', '', '', '', ''], ['', '', '', '', '']],
      originX: ox,
      originY: oy + 250,
    })
    createdItemIds.push(mtx.id)
    addMd(
      copy.litNoteTitle || 'Synthesis Takeaways',
      copy.litNoteContent || '## Key Trends\n- \n\n## Research Questions\n- ',
      ox + 360,
      oy - 280,
      340,
      250,
      'emerald',
    )
  }

  return { frameIds: createdFrameIds, itemIds: createdItemIds, connectorIds: createdConnectorIds }
}

// ── Board Outline Tree ─────────────────────────────────────────────────────

export function buildBoardOutline(state) {
  const groups = Object.values(state.groups || {}).map(g => ({
    id: g.id,
    docId: g.docId,
    title: g.title || g.filename || g.docId,
    totalPages: g.totalPages || 1,
    visibleCount: Array.isArray(g.visiblePages) ? g.visiblePages.length : (g.totalPages || 1),
    collapsed: Boolean(g.collapsed),
    color: g.color || 'blue',
    bounds: getGroupHeaderBounds(state, g.id),
  }))

  const frames = Object.values(state.frames || {})
    .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0))
    .map(f => ({
      id: f.id,
      title: f.title || 'Zone',
      color: f.color || 'blue',
      bounds: { x: f.x, y: f.y, w: f.w, h: f.h },
    }))

  const markdowns = []
  const matrices = []
  const snippets = []
  for (const item of Object.values(state.items || {})) {
    const bounds = { x: item.x, y: item.y, w: item.w, h: item.h }
    if (item.type === 'markdown') {
      markdowns.push({ id: item.id, title: item.title || 'Research Note', bounds })
    } else if (item.type === 'matrix') {
      matrices.push({ id: item.id, title: item.title || 'Comparison Matrix', rowCount: (item.rows || []).length, bounds })
    } else if (item.type === 'snippet') {
      snippets.push({ id: item.id, title: item.label || `Snippet · p.${item.pageNum || '?'}`, pageNum: item.pageNum, bounds })
    }
  }

  const savedViews = (state.savedViews || []).map(v => ({
    id: v.id,
    name: v.name,
    x: v.x,
    y: v.y,
    zoom: v.zoom,
  }))

  return { groups, frames, markdowns, matrices, snippets, savedViews }
}
