/**
 * Declarative Whiteboard Command Executor.
 *
 * This module is the official manipulation layer between EasyPaper's AI backend
 * and the Research Whiteboard domain model (`whiteboardModel.js`).
 *
 * Instead of fragile DOM clicking or raw pixel coordinate generation, the AI
 * streams high-level semantic commands (`create_zone`, `add_paper`, `add_paper_note`,
 * `connect_papers`, `add_matrix`, `add_synthesis`, `set_title`), and this executor
 * safely mutates `boardState` while delegating all 2D coordinates to
 * `whiteboardAutoLayout.js`.
 */

import {
  RELATION_TYPES,
  addPaperToState,
  computeContentBounds,
  createId,
  createMatrixItem,
  getPlacedDocIds,
  nextFrameZIndex,
  nextZIndex,
} from './whiteboardModel.js'
import {
  AI_BOTTOM_GAP_Y,
  AI_CARD_WIDTH,
  AI_GROUP_HEADER_MIN_W,
  AI_NOTE_GAP_X,
  AI_NOTE_HEIGHT,
  AI_NOTE_WIDTH,
  computeSessionBounds,
  createAutoBuildLayoutSession,
  reflowAutoBuildSession,
} from './whiteboardAutoLayout.js'

const VALID_FRAME_COLORS = new Set(['blue', 'emerald', 'amber', 'violet', 'rose', 'neutral'])
const FRAME_COLOR_CYCLE = ['blue', 'violet', 'emerald', 'amber', 'rose', 'neutral']
const VALID_NOTE_COLORS = new Set(['blue', 'emerald', 'amber', 'violet', 'rose', 'neutral', 'mint', 'sky'])

function normalizeZoneColor(raw, idx = 0) {
  const c = String(raw || '').trim().toLowerCase()
  return VALID_FRAME_COLORS.has(c) ? c : FRAME_COLOR_CYCLE[idx % FRAME_COLOR_CYCLE.length]
}

function normalizeNoteColor(zoneColor) {
  if (VALID_NOTE_COLORS.has(zoneColor)) return zoneColor
  return 'neutral'
}

function sanitizeSafeHttpUrl(raw) {
  const s = String(raw || '').trim()
  if (/^https?:\/\/\S+/i.test(s)) return s.slice(0, 1000)
  return ''
}

function findExistingGroupForDoc(state, docId) {
  for (const grp of Object.values(state.groups || {})) {
    if (grp.docId === docId) return grp
  }
  return null
}

function hasConnectorBetweenTargets(state, fromType, fromId, toType, toId) {
  for (const conn of Object.values(state.connectors || {})) {
    const aMatch =
      conn.from?.targetType === fromType &&
      conn.from?.targetId === fromId &&
      conn.to?.targetType === toType &&
      conn.to?.targetId === toId
    const bMatch =
      conn.from?.targetType === toType &&
      conn.from?.targetId === toId &&
      conn.to?.targetType === fromType &&
      conn.to?.targetId === fromId
    if (aMatch || bMatch) return true
  }
  return false
}

export function createWhiteboardCommandExecutor(
  state,
  {
    papersById = new Map(),
    pageDimensionsByDoc = new Map(),
    paperDisplayMode = 'cover-stack', // 'cover-stack' | 'first-pages'
    firstPagesCount = 3,
    reuseExistingPapers = true,
    originMode = 'auto',
    originX = null,
    originY = null,
  } = {},
) {
  const session = createAutoBuildLayoutSession(state, { originMode, originX, originY })
  const groupIdByDoc = new Map()
  const noteItemIdByDoc = new Map()
  const externalItemIdByExtId = new Map()
  let suggestedTitle = null

  const resolveDoc = docId => {
    if (papersById instanceof Map) return papersById.get(docId) || null
    if (papersById && typeof papersById === 'object') return papersById[docId] || null
    return null
  }

  const resolveDims = docId => {
    if (pageDimensionsByDoc instanceof Map) return pageDimensionsByDoc.get(docId) || null
    if (pageDimensionsByDoc && typeof pageDimensionsByDoc === 'object') return pageDimensionsByDoc[docId] || null
    return null
  }

  function ensureZone(zoneId, fallbackTitle = 'Research Zone') {
    const key = String(zoneId || '').trim() || `z${session.zoneOrder.length + 1}`
    if (session.zonesByLogicalId.has(key)) {
      return session.zonesByLogicalId.get(key)
    }
    const idx = session.zoneOrder.length
    const color = normalizeZoneColor(null, idx)
    const frameId = createId('frm')
    const frameSpec = {
      id: frameId,
      title: fallbackTitle,
      x: session.baseX,
      y: session.baseY,
      w: 460,
      h: 340,
      color,
      zIndex: nextFrameZIndex(state),
    }
    state.frames[frameId] = { ...frameSpec }
    const zone = { zoneId: key, frameId, frameSpec, color, slots: [] }
    session.zoneOrder.push(key)
    session.zonesByLogicalId.set(key, zone)
    session.createdFrameIds.push(frameId)
    return zone
  }

  function applyCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return { applied: false }
    const op = String(cmd.op || '').trim().toLowerCase()

    if (op === 'set_title') {
      const title = String(cmd.title || '').trim().slice(0, 120)
      if (!title) return { applied: false }
      suggestedTitle = title
      return { applied: true, op, title }
    }

    if (op === 'create_zone') {
      const zoneKey = String(cmd.zone_id || `z${session.zoneOrder.length + 1}`).trim()
      if (session.zonesByLogicalId.has(zoneKey)) {
        return { applied: false, op }
      }
      const idx = session.zoneOrder.length
      const color = normalizeZoneColor(cmd.color, idx)
      const title = String(cmd.title || `Zone ${idx + 1}`).trim().slice(0, 96)
      const frameId = createId('frm')
      const frameSpec = {
        id: frameId,
        title,
        description: String(cmd.description || '').trim().slice(0, 260),
        x: session.baseX,
        y: session.baseY,
        w: 460,
        h: 340,
        color,
        zIndex: nextFrameZIndex(state),
      }
      state.frames[frameId] = { ...frameSpec }
      const zone = { zoneId: zoneKey, frameId, frameSpec, color, slots: [] }
      session.zoneOrder.push(zoneKey)
      session.zonesByLogicalId.set(zoneKey, zone)
      session.createdFrameIds.push(frameId)
      const bounds = reflowAutoBuildSession(state, session)
      return { applied: true, op, frameId, bounds }
    }

    if (op === 'add_paper') {
      const docId = String(cmd.doc_id || '').trim()
      if (!docId || session.slotByDocId.has(docId)) return { applied: false, op }
      const doc = resolveDoc(docId)
      const existingGroup = reuseExistingPapers ? findExistingGroupForDoc(state, docId) : null
      if (!doc && !existingGroup) return { applied: false, op }

      const zone = ensureZone(cmd.zone_id)
      let slot
      if (existingGroup) {
        groupIdByDoc.set(docId, existingGroup.id)
        slot = {
          docId,
          zoneId: zone.zoneId,
          groupId: existingGroup.id,
          paperItemIds: [],
          noteItemId: null,
          reusedExisting: true,
        }
      } else {
        const totalPages = Math.max(1, Number(doc.total_pages || doc.totalPages || 1))
        const dims = resolveDims(docId)
        let added
        if (paperDisplayMode === 'first-pages') {
          const count = Math.min(totalPages, Math.max(1, Number(firstPagesCount) || 3))
          const pageNumbers = Array.from({ length: count }, (_, i) => i + 1)
          added = addPaperToState(state, doc, {
            originX: session.baseX,
            originY: session.baseY,
            layoutMode: 'horizontal',
            pageGap: 18,
            pageWidth: 260,
            pageNumbers,
            pageDimensions: dims,
            color: zone.color === 'neutral' ? 'blue' : zone.color,
          })
        } else {
          added = addPaperToState(state, doc, {
            originX: session.baseX,
            originY: session.baseY,
            collapsed: true,
            allowLargeStack: true,
            stackWidth: AI_CARD_WIDTH,
            pageDimensions: dims,
            color: zone.color === 'neutral' ? 'blue' : zone.color,
          })
        }
        groupIdByDoc.set(docId, added.group.id)
        session.createdGroupIds.push(added.group.id)
        const itemIds = added.items.map(i => i.id)
        session.createdItemIds.push(...itemIds)
        slot = {
          docId,
          zoneId: zone.zoneId,
          groupId: added.group.id,
          paperItemIds: itemIds,
          noteItemId: null,
          reusedExisting: false,
        }
      }

      zone.slots.push(slot)
      session.slotByDocId.set(docId, slot)
      const bounds = reflowAutoBuildSession(state, session)
      return { applied: true, op, docId, groupId: slot.groupId, reusedExisting: slot.reusedExisting, bounds }
    }

    if (op === 'add_paper_note') {
      const docId = String(cmd.doc_id || '').trim()
      if (!docId || noteItemIdByDoc.has(docId)) return { applied: false, op }
      const content = String(cmd.content || '').trim()
      if (!content) return { applied: false, op }

      let slot = session.slotByDocId.get(docId)
      if (!slot) {
        const lastZoneId = session.zoneOrder[session.zoneOrder.length - 1] || 'z1'
        const autoAdd = applyCommand({ op: 'add_paper', zone_id: lastZoneId, doc_id: docId })
        if (!autoAdd.applied) return { applied: false, op }
        slot = session.slotByDocId.get(docId)
      }
      const zone = session.zonesByLogicalId.get(slot.zoneId)
      const doc = resolveDoc(docId)
      const title = String(cmd.title || doc?.metadata?.title || doc?.filename || docId).trim().slice(0, 110)
      const tags = Array.isArray(cmd.tags)
        ? cmd.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim().slice(0, 32)).slice(0, 6)
        : ['ai-note']

      const noteId = createId('md')
      state.items[noteId] = {
        id: noteId,
        type: 'markdown',
        title,
        content,
        mode: 'preview',
        color: normalizeNoteColor(zone?.color || 'neutral'),
        tags,
        sourceDocId: docId,
        x: session.baseX,
        y: session.baseY,
        w: AI_NOTE_WIDTH,
        h: AI_NOTE_HEIGHT,
        zIndex: nextZIndex(state),
      }
      slot.noteItemId = noteId
      noteItemIdByDoc.set(docId, noteId)
      session.createdItemIds.push(noteId)
      const bounds = reflowAutoBuildSession(state, session)
      return { applied: true, op, docId, itemId: noteId, bounds }
    }

    if (op === 'add_external_paper') {
      const extId = String(cmd.ext_id || '').trim()
      if (!extId || externalItemIdByExtId.has(extId)) return { applied: false, op }
      const title = String(cmd.title || '').trim().slice(0, 140)
      const content = String(cmd.content || cmd.summary || '').trim()
      if (!title || !content) return { applied: false, op }

      const zone = ensureZone(cmd.zone_id, 'Recommended External Papers')
      const tags = Array.isArray(cmd.tags)
        ? cmd.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim().slice(0, 32)).slice(0, 6)
        : ['external-rec']
      if (!tags.includes('external-rec')) tags.push('external-rec')

      const externalUrl = sanitizeSafeHttpUrl(cmd.url)
      const externalScholarUrl = sanitizeSafeHttpUrl(cmd.scholar_url)
      const itemId = createId('md')
      state.items[itemId] = {
        id: itemId,
        type: 'markdown',
        title,
        content,
        mode: 'preview',
        color: normalizeNoteColor(zone?.color || 'amber'),
        tags: tags.slice(0, 6),
        isExternalRecommendation: true,
        externalPaperId: extId,
        externalUrl,
        externalScholarUrl,
        externalVerified: Boolean(cmd.url_verified && externalUrl),
        x: session.baseX,
        y: session.baseY,
        w: 380,
        h: 340,
        zIndex: nextZIndex(state),
      }

      const slot = {
        docId: extId,
        zoneId: zone.zoneId,
        groupId: null,
        paperItemIds: [],
        noteItemId: itemId,
        reusedExisting: false,
        isExternal: true,
      }
      zone.slots.push(slot)
      externalItemIdByExtId.set(extId, itemId)
      session.createdItemIds.push(itemId)
      const bounds = reflowAutoBuildSession(state, session)
      return { applied: true, op, extId, itemId, bounds }
    }

    if (op === 'connect_papers') {
      const fromDocId = String(cmd.from_doc_id || '').trim()
      const toDocId = String(cmd.to_doc_id || '').trim()
      if (!fromDocId || !toDocId || fromDocId === toDocId) return { applied: false, op }

      const resolveEndpoint = docId => {
        const gid = groupIdByDoc.get(docId) || findExistingGroupForDoc(state, docId)?.id
        if (gid && state.groups?.[gid]) return { targetType: 'group', targetId: gid }
        const extItemId = externalItemIdByExtId.get(docId)
        if (extItemId && state.items?.[extItemId]) return { targetType: 'item', targetId: extItemId }
        const nid = noteItemIdByDoc.get(docId)
        if (nid && state.items?.[nid]) return { targetType: 'item', targetId: nid }
        return null
      }

      const fromTarget = resolveEndpoint(fromDocId)
      const toTarget = resolveEndpoint(toDocId)
      if (!fromTarget || !toTarget) return { applied: false, op }
      if (
        hasConnectorBetweenTargets(
          state,
          fromTarget.targetType,
          fromTarget.targetId,
          toTarget.targetType,
          toTarget.targetId,
        )
      ) {
        return { applied: false, op }
      }

      const relType = RELATION_TYPES.includes(cmd.relation_type) ? cmd.relation_type : 'related'
      const label = String(cmd.label || '').trim().slice(0, 56)
      const description = String(cmd.explanation || cmd.description || '').trim().slice(0, 600)
      const touchesExternal = externalItemIdByExtId.has(fromDocId) || externalItemIdByExtId.has(toDocId)
      const connId = createId('con')
      state.connectors[connId] = {
        id: connId,
        from: { ...fromTarget, anchor: 'auto' },
        to: { ...toTarget, anchor: 'auto' },
        label,
        description,
        relationType: relType,
        style: 'curved',
        strokeStyle: touchesExternal ? 'dashed' : 'solid',
        arrow: relType === 'compares' || relType === 'related' ? 'both' : 'end',
        color: 'accent',
        source: 'ai',
      }
      session.createdConnectorIds.push(connId)
      return { applied: true, op, connectorId: connId }
    }

    if (op === 'add_matrix') {
      if (session.matrixItemId) return { applied: false, op }
      const columns = Array.isArray(cmd.columns) ? cmd.columns : null
      const rows = Array.isArray(cmd.rows) ? cmd.rows : null
      if (!columns || columns.length < 2 || !rows || rows.length === 0) return { applied: false, op }
      const mtx = createMatrixItem(state, {
        title: String(cmd.title || 'Comparison Matrix').trim().slice(0, 110),
        columns,
        rows,
        originX: session.baseX,
        originY: session.baseY,
      })
      session.matrixItemId = mtx.id
      session.createdItemIds.push(mtx.id)
      const bounds = reflowAutoBuildSession(state, session)
      return { applied: true, op, itemId: mtx.id, bounds }
    }

    if (op === 'add_synthesis') {
      if (session.synthesisItemId) return { applied: false, op }
      const content = String(cmd.content || '').trim()
      if (!content) return { applied: false, op }
      const itemId = createId('md')
      state.items[itemId] = {
        id: itemId,
        type: 'markdown',
        title: String(cmd.title || 'Synthesis Insights').trim().slice(0, 110),
        content,
        mode: 'preview',
        color: 'emerald',
        tags: ['ai-synthesis'],
        x: session.baseX,
        y: session.baseY,
        w: 480,
        h: 340,
        zIndex: nextZIndex(state),
      }
      session.synthesisItemId = itemId
      session.createdItemIds.push(itemId)
      const bounds = reflowAutoBuildSession(state, session)
      return { applied: true, op, itemId, bounds }
    }

    return { applied: false, op }
  }

  function getSummary() {
    return {
      suggestedTitle,
      zones: session.createdFrameIds.length,
      papers: session.slotByDocId.size,
      newPapers: session.createdGroupIds.length,
      externalPapers: externalItemIdByExtId.size,
      notes: noteItemIdByDoc.size,
      connectors: session.createdConnectorIds.length,
      hasMatrix: Boolean(session.matrixItemId),
      hasSynthesis: Boolean(session.synthesisItemId),
      bounds: computeSessionBounds(state, session),
    }
  }

  return {
    applyCommand,
    getSummary,
    getSession: () => session,
  }
}

function findConnectorBetweenTargets(state, a, b) {
  for (const conn of Object.values(state.connectors || {})) {
    const from = conn.from || {}
    const to = conn.to || {}
    if (from.targetType === a.targetType && from.targetId === a.targetId && to.targetType === b.targetType && to.targetId === b.targetId) {
      return { conn, reversed: false }
    }
    if (from.targetType === b.targetType && from.targetId === b.targetId && to.targetType === a.targetType && to.targetId === a.targetId) {
      return { conn, reversed: true }
    }
  }
  return null
}

/**
 * Fill the current board in place: never moves existing items. Zones and paper
 * placement commands are ignored; notes and connector text are written onto what is
 * already there (overwriting it); matrix, synthesis, and external papers are added
 * below the existing content.
 */
export function createWhiteboardFillExecutor(state, options = {}) {
  let inner = null
  let suggestedTitle = null
  const writtenNoteDocs = new Set()
  const writtenConnectorIds = new Set()

  // Created lazily so matrix/synthesis land below notes written earlier in the stream.
  const getInner = () => {
    if (!inner) {
      const bounds = computeContentBounds(state)
      inner = createWhiteboardCommandExecutor(state, {
        ...options,
        reuseExistingPapers: true,
        originX: bounds ? bounds.x : 0,
        originY: bounds ? bounds.y + bounds.h + AI_BOTTOM_GAP_Y : 0,
      })
    }
    return inner
  }

  const groupTargetForDoc = docId => {
    const group = findExistingGroupForDoc(state, docId)
    return group ? { targetType: 'group', targetId: group.id } : null
  }

  function writeNote(cmd) {
    const docId = String(cmd.doc_id || '').trim()
    const content = String(cmd.content || '').trim()
    if (!docId || !content || writtenNoteDocs.has(docId)) return { applied: false, op: 'add_paper_note' }
    const group = findExistingGroupForDoc(state, docId)
    const title = String(cmd.title || group?.title || docId).trim().slice(0, 110)
    const tags = Array.isArray(cmd.tags)
      ? cmd.tags.filter(t => typeof t === 'string' && t.trim()).map(t => t.trim().slice(0, 32)).slice(0, 6)
      : ['ai-note']
    const existing = Object.values(state.items || {}).find(
      it => it.type === 'markdown' && it.sourceDocId === docId && !it.isExternalRecommendation,
    )
    if (existing) {
      Object.assign(existing, { title, content, tags })
    } else {
      if (!group) return { applied: false, op: 'add_paper_note' }
      const groupItemIds = Object.values(state.items || {})
        .filter(it => it.groupId === group.id && !it.detached)
        .map(it => it.id)
      const b = groupItemIds.length ? computeContentBounds(state, groupItemIds) : null
      if (!b) return { applied: false, op: 'add_paper_note' }
      // ponytail: placed beside the paper inside the skeleton's reserved slot width;
      // on hand-arranged boards it can overlap a neighbor. Add collision search if that bites.
      const noteId = createId('md')
      state.items[noteId] = {
        id: noteId,
        type: 'markdown',
        title,
        content,
        mode: 'preview',
        color: 'neutral',
        tags,
        sourceDocId: docId,
        x: Math.round(b.x + b.w + AI_NOTE_GAP_X),
        y: Math.round(b.y),
        w: Math.max(260, AI_GROUP_HEADER_MIN_W - Math.round(b.w) - AI_NOTE_GAP_X),
        h: Math.max(AI_NOTE_HEIGHT, Math.round(b.h)),
        zIndex: nextZIndex(state),
      }
    }
    writtenNoteDocs.add(docId)
    return { applied: true, op: 'add_paper_note', docId }
  }

  function writeConnector(cmd) {
    const from = groupTargetForDoc(String(cmd.from_doc_id || '').trim())
    const to = groupTargetForDoc(String(cmd.to_doc_id || '').trim())
    const found = from && to ? findConnectorBetweenTargets(state, from, to) : null
    if (!found) {
      const res = getInner().applyCommand(cmd)
      if (res.applied) writtenConnectorIds.add(res.connectorId)
      return res
    }
    const { conn, reversed } = found
    if (writtenConnectorIds.has(conn.id)) return { applied: false, op: 'connect_papers' }
    const relType = RELATION_TYPES.includes(cmd.relation_type) ? cmd.relation_type : 'related'
    if (reversed) [conn.from, conn.to] = [conn.to, conn.from]
    conn.relationType = relType
    conn.label = String(cmd.label || '').trim().slice(0, 56)
    conn.description = String(cmd.explanation || cmd.description || '').trim().slice(0, 600)
    conn.arrow = relType === 'compares' || relType === 'related' ? 'both' : 'end'
    writtenConnectorIds.add(conn.id)
    return { applied: true, op: 'connect_papers', connectorId: conn.id }
  }

  function applyCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return { applied: false }
    const op = String(cmd.op || '').trim().toLowerCase()
    if (op === 'set_title') {
      const title = String(cmd.title || '').trim().slice(0, 120)
      if (!title) return { applied: false, op }
      suggestedTitle = title
      return { applied: true, op, title }
    }
    if (op === 'create_zone' || op === 'add_paper') return { applied: false, op }
    if (op === 'add_paper_note') return writeNote(cmd)
    if (op === 'connect_papers') return writeConnector(cmd)
    return getInner().applyCommand(cmd)
  }

  function getSummary() {
    const innerSummary = inner?.getSummary()
    return {
      suggestedTitle,
      zones: 0,
      papers: getPlacedDocIds(state).size,
      newPapers: 0,
      externalPapers: innerSummary?.externalPapers || 0,
      notes: writtenNoteDocs.size,
      connectors: writtenConnectorIds.size,
      hasMatrix: Boolean(innerSummary?.hasMatrix),
      hasSynthesis: Boolean(innerSummary?.hasSynthesis),
      bounds: computeContentBounds(state),
    }
  }

  return { applyCommand, getSummary }
}
