/**
 * Deterministic, collision-free spatial auto-layout engine for AI Auto-Whiteboard Builder.
 *
 * Pure and DOM-free so all geometry invariants (zero item/frame/header overlap,
 * clean multi-zone rows, non-destructive append beside existing content) are
 * 100% unit-testable.
 *
 * Layout strategy:
 * - Compact cover-stack papers (340px wide) pair SIDE-BY-SIDE with their Markdown
 *   research note (340px wide, matching height), forming a balanced 700px unit.
 *   Because `.wb-group-header` renders ~560-590px wide, a 700px slot guarantees
 *   the paper group header never collides with adjacent cards or overflows its zone.
 * - Expanded `first-pages` papers (>460px wide) place their paired note directly below.
 * - Standalone paper cards (when notes are disabled) reserve `AI_GROUP_HEADER_MIN_W`
 *   so headers still never overlap.
 */

import {
  GROUP_HEADER_GAP,
  GROUP_HEADER_HEIGHT,
  computeContentBounds,
} from './whiteboardModel.js'

export const AI_CARD_WIDTH = 340
export const AI_NOTE_WIDTH = 340
export const AI_NOTE_HEIGHT = 290
export const AI_NOTE_GAP_X = 20
export const AI_NOTE_GAP_Y = 20
export const AI_GROUP_HEADER_MIN_W = 620
export const AI_SLOT_GAP_X = 48
export const AI_SLOT_GAP_Y = 48
export const AI_ZONE_PAD_X = 44
export const AI_ZONE_PAD_TOP = 68
export const AI_ZONE_PAD_TOP_WITH_DESC = 94
export const AI_ZONE_PAD_BOTTOM = 44
export const AI_ZONE_GAP_X = 96
export const AI_ZONE_GAP_Y = 110
export const AI_MIN_ZONE_WIDTH = 480
export const AI_MIN_ZONE_HEIGHT = 320
export const AI_MAX_ZONES_PER_ROW = 3
export const AI_MAX_ZONE_ROW_WIDTH = 3600
export const AI_BOTTOM_GAP_Y = 92
export const AI_BOTTOM_ITEM_GAP_X = 48
export const AI_APPEND_MARGIN_X = 160

/**
 * Create a mutable layout session that tracks all elements created by a single
 * AI auto-build run and continuously reflows them without overlap as SSE commands arrive.
 */
export function createAutoBuildLayoutSession(state, { originMode = 'auto', originX = null, originY = null } = {}) {
  const existingBounds = computeContentBounds(state)
  let baseX = 0
  let baseY = 0

  if (Number.isFinite(originX) && Number.isFinite(originY)) {
    baseX = Math.round(originX)
    baseY = Math.round(originY)
  } else if (existingBounds && originMode !== 'origin') {
    baseX = Math.round(existingBounds.x + existingBounds.w + AI_APPEND_MARGIN_X)
    baseY = Math.round(existingBounds.y)
  }

  return {
    baseX,
    baseY,
    zoneOrder: [],
    zonesByLogicalId: new Map(),
    slotByDocId: new Map(),
    matrixItemId: null,
    synthesisItemId: null,
    createdFrameIds: [],
    createdGroupIds: [],
    createdItemIds: [],
    createdConnectorIds: [],
  }
}

function measurePaperSlotFootprint(state, slot) {
  let paperW = 0
  let paperCardH = 0
  let paperTotalH = 0
  let hasPaperCard = false

  if (!slot.reusedExisting && slot.groupId && state.groups?.[slot.groupId]) {
    const items = (slot.paperItemIds || []).map(id => state.items?.[id]).filter(Boolean)
    if (items.length > 0) {
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const it of items) {
        if (it.x < minX) minX = it.x
        if (it.y < minY) minY = it.y
        if (it.x + it.w > maxX) maxX = it.x + it.w
        if (it.y + it.h > maxY) maxY = it.y + it.h
      }
      paperW = Math.max(AI_CARD_WIDTH, Math.round(maxX - minX))
      paperCardH = Math.max(240, Math.round(maxY - minY))
      paperTotalH = Math.round(GROUP_HEADER_HEIGHT + GROUP_HEADER_GAP + paperCardH)
      hasPaperCard = true
    } else {
      paperW = AI_CARD_WIDTH
      paperCardH = 460
      paperTotalH = GROUP_HEADER_HEIGHT + GROUP_HEADER_GAP + paperCardH
      hasPaperCard = true
    }
  }

  const noteItem = slot.noteItemId ? state.items?.[slot.noteItemId] : null

  if (hasPaperCard && noteItem) {
    // Side-by-side pair for compact cover-stack cards (total width ~700px >= header width)
    if (paperW <= 460) {
      const noteW = AI_NOTE_WIDTH
      const noteH = Math.max(AI_NOTE_HEIGHT, paperCardH)
      return {
        placement: 'beside',
        w: Math.max(AI_GROUP_HEADER_MIN_W, paperW + AI_NOTE_GAP_X + noteW),
        h: Math.round(GROUP_HEADER_HEIGHT + GROUP_HEADER_GAP + Math.max(paperCardH, noteH)),
        paperW,
        paperH: paperTotalH,
        paperCardH,
        noteW,
        noteH,
        hasPaperCard: true,
        hasNote: true,
      }
    }
    // Wide multi-page papers place their note cleanly below the pages
    const noteW = Math.max(AI_NOTE_WIDTH, Math.min(640, paperW))
    const noteH = Math.max(240, Math.round(noteItem.h || AI_NOTE_HEIGHT))
    return {
      placement: 'below',
      w: Math.max(AI_GROUP_HEADER_MIN_W, paperW, noteW),
      h: paperTotalH + AI_NOTE_GAP_Y + noteH,
      paperW,
      paperH: paperTotalH,
      paperCardH,
      noteW,
      noteH,
      hasPaperCard: true,
      hasNote: true,
    }
  }

  if (hasPaperCard) {
    return {
      placement: 'paper-only',
      w: Math.max(AI_GROUP_HEADER_MIN_W, paperW),
      h: paperTotalH,
      paperW,
      paperH: paperTotalH,
      paperCardH,
      noteW: 0,
      noteH: 0,
      hasPaperCard: true,
      hasNote: false,
    }
  }

  if (noteItem) {
    const noteW = Math.max(AI_NOTE_WIDTH, Math.round(noteItem.w || AI_NOTE_WIDTH))
    const noteH = Math.max(220, Math.round(noteItem.h || AI_NOTE_HEIGHT))
    return {
      placement: 'note-only',
      w: noteW,
      h: noteH,
      paperW: 0,
      paperH: 0,
      paperCardH: 0,
      noteW,
      noteH,
      hasPaperCard: false,
      hasNote: true,
    }
  }

  return {
    placement: 'empty',
    w: 0,
    h: 0,
    paperW: 0,
    paperH: 0,
    paperCardH: 0,
    noteW: 0,
    noteH: 0,
    hasPaperCard: false,
    hasNote: false,
  }
}

function measureZoneLayout(state, zone) {
  const frame = state.frames?.[zone.frameId]
  const padTop = frame?.description ? AI_ZONE_PAD_TOP_WITH_DESC : AI_ZONE_PAD_TOP
  const activeSlots = []
  for (const slot of zone.slots) {
    const fp = measurePaperSlotFootprint(state, slot)
    if (fp.w > 0 && fp.h > 0) {
      activeSlots.push({ slot, fp })
    }
  }

  if (activeSlots.length === 0) {
    return {
      zone,
      w: AI_MIN_ZONE_WIDTH,
      h: AI_MIN_ZONE_HEIGHT,
      placements: [],
    }
  }

  const avgSlotW = activeSlots.reduce((sum, s) => sum + s.fp.w, 0) / activeSlots.length
  const k = activeSlots.length
  let cols = 1
  if (avgSlotW >= 620) {
    // 700px side-by-side pairs stack cleanly in 1 column for 1-3 papers (2 cols for 4+)
    cols = k >= 4 ? 2 : 1
  } else if (k <= 2) {
    cols = k
  } else {
    cols = 2
  }

  const colWidths = Array(cols).fill(0)
  const rowCount = Math.ceil(k / cols)
  const rowHeights = Array(rowCount).fill(0)

  activeSlots.forEach((entry, idx) => {
    const r = Math.floor(idx / cols)
    const c = idx % cols
    if (entry.fp.w > colWidths[c]) colWidths[c] = entry.fp.w
    if (entry.fp.h > rowHeights[r]) rowHeights[r] = entry.fp.h
  })

  const placements = []
  let relY = padTop
  for (let r = 0; r < rowCount; r++) {
    let relX = AI_ZONE_PAD_X
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c
      if (idx >= k) break
      const entry = activeSlots[idx]
      placements.push({
        slot: entry.slot,
        fp: entry.fp,
        relX,
        relY,
      })
      relX += colWidths[c] + AI_SLOT_GAP_X
    }
    relY += rowHeights[r] + AI_SLOT_GAP_Y
  }

  const innerW = colWidths.reduce((a, b) => a + b, 0) + Math.max(0, cols - 1) * AI_SLOT_GAP_X
  const innerH = rowHeights.reduce((a, b) => a + b, 0) + Math.max(0, rowCount - 1) * AI_SLOT_GAP_Y

  return {
    zone,
    w: Math.max(AI_MIN_ZONE_WIDTH, Math.round(innerW + AI_ZONE_PAD_X * 2)),
    h: Math.max(AI_MIN_ZONE_HEIGHT, Math.round(innerH + padTop + AI_ZONE_PAD_BOTTOM)),
    placements,
  }
}

function positionSlot(state, slot, fp, worldX, worldY) {
  if (fp.hasPaperCard && slot.groupId && state.groups?.[slot.groupId]) {
    const group = state.groups[slot.groupId]
    const dx = Math.round(worldX - group.x)
    const dy = Math.round(worldY - group.y)
    group.x = Math.round(worldX)
    group.y = Math.round(worldY)
    for (const itemId of slot.paperItemIds || []) {
      const item = state.items?.[itemId]
      if (!item) continue
      item.x = Math.round(item.x + dx)
      item.y = Math.round(item.y + dy)
    }
  }

  if (fp.hasNote && slot.noteItemId && state.items?.[slot.noteItemId]) {
    const note = state.items[slot.noteItemId]
    if (fp.placement === 'beside') {
      note.x = Math.round(worldX + fp.paperW + AI_NOTE_GAP_X)
      note.y = Math.round(worldY + GROUP_HEADER_HEIGHT + GROUP_HEADER_GAP)
    } else if (fp.placement === 'below') {
      note.x = Math.round(worldX)
      note.y = Math.round(worldY + fp.paperH + AI_NOTE_GAP_Y)
    } else {
      note.x = Math.round(worldX)
      note.y = Math.round(worldY)
    }
    note.w = Math.round(fp.noteW)
    note.h = Math.round(fp.noteH)
  }
}

/**
 * Deterministically reflow every zone, paper group, paired Markdown note,
 * comparison matrix, and synthesis card belonging to `session`.
 */
export function reflowAutoBuildSession(state, session) {
  const measuredZones = []
  for (const zid of session.zoneOrder) {
    const zone = session.zonesByLogicalId.get(zid)
    if (!zone) continue
    const measured = measureZoneLayout(state, zone)
    // Suppress redundant empty frame while all slots in this zone are reused on-board with no new notes,
    // and automatically restore it if a note or newly placed paper arrives in this zone later.
    if (measured.placements.length === 0 && zone.slots.length > 0 && zone.slots.every(s => s.reusedExisting)) {
      if (state.frames?.[zone.frameId]) delete state.frames[zone.frameId]
      session.createdFrameIds = session.createdFrameIds.filter(id => id !== zone.frameId)
      continue
    }
    if (!state.frames?.[zone.frameId]) {
      if (!zone.frameSpec) continue
      state.frames[zone.frameId] = { ...zone.frameSpec }
      if (!session.createdFrameIds.includes(zone.frameId)) {
        session.createdFrameIds.push(zone.frameId)
      }
    }
    measuredZones.push(measured)
  }

  // Pack zones into balanced horizontal rows
  const rows = []
  let currentRow = []
  let currentRowW = 0
  for (const mz of measuredZones) {
    const nextW = currentRow.length === 0 ? mz.w : currentRowW + AI_ZONE_GAP_X + mz.w
    if (
      currentRow.length > 0 &&
      (currentRow.length >= AI_MAX_ZONES_PER_ROW || nextW > AI_MAX_ZONE_ROW_WIDTH)
    ) {
      rows.push(currentRow)
      currentRow = [mz]
      currentRowW = mz.w
    } else {
      currentRow.push(mz)
      currentRowW = nextW
    }
  }
  if (currentRow.length > 0) rows.push(currentRow)

  let cursorY = session.baseY
  let maxRightX = session.baseX + AI_MIN_ZONE_WIDTH

  for (const row of rows) {
    const rowH = Math.max(...row.map(z => z.h))
    let cursorX = session.baseX
    for (const mz of row) {
      const frame = state.frames[mz.zone.frameId]
      frame.x = Math.round(cursorX)
      frame.y = Math.round(cursorY)
      frame.w = Math.round(mz.w)
      frame.h = Math.round(rowH)

      for (const p of mz.placements) {
        positionSlot(state, p.slot, p.fp, cursorX + p.relX, cursorY + p.relY)
      }

      cursorX += mz.w + AI_ZONE_GAP_X
      if (frame.x + frame.w > maxRightX) {
        maxRightX = frame.x + frame.w
      }
    }
    cursorY += rowH + AI_ZONE_GAP_Y
  }

  const totalSpanW = Math.max(AI_MIN_ZONE_WIDTH, maxRightX - session.baseX)
  const bottomY = measuredZones.length > 0
    ? Math.round(cursorY - AI_ZONE_GAP_Y + AI_BOTTOM_GAP_Y)
    : session.baseY

  const mtx = session.matrixItemId ? state.items?.[session.matrixItemId] : null
  const synth = session.synthesisItemId ? state.items?.[session.synthesisItemId] : null

  if (mtx && synth) {
    const targetMtxW = Math.max(580, Math.min(980, Math.round(totalSpanW * 0.58)))
    const remainW = totalSpanW - targetMtxW - AI_BOTTOM_ITEM_GAP_X
    const targetSynthW = Math.max(420, Math.min(620, remainW > 420 ? remainW : 480))
    const rowCount = Array.isArray(mtx.rows) ? mtx.rows.length : 3
    const mtxH = Math.max(280, Math.min(540, 96 + rowCount * 54))
    const synthH = Math.max(mtxH, 320)

    mtx.x = Math.round(session.baseX)
    mtx.y = bottomY
    mtx.w = targetMtxW
    mtx.h = mtxH

    synth.x = Math.round(mtx.x + mtx.w + AI_BOTTOM_ITEM_GAP_X)
    synth.y = bottomY
    synth.w = targetSynthW
    synth.h = synthH
  } else if (mtx) {
    const targetMtxW = Math.max(640, Math.min(1040, totalSpanW))
    const rowCount = Array.isArray(mtx.rows) ? mtx.rows.length : 3
    mtx.w = targetMtxW
    mtx.h = Math.max(280, Math.min(540, 96 + rowCount * 54))
    mtx.x = Math.round(session.baseX + Math.max(0, (totalSpanW - mtx.w) / 2))
    mtx.y = bottomY
  } else if (synth) {
    synth.w = Math.max(460, Math.min(680, totalSpanW))
    synth.h = 340
    synth.x = Math.round(session.baseX + Math.max(0, (totalSpanW - synth.w) / 2))
    synth.y = bottomY
  }

  return computeSessionBounds(state, session)
}

/**
 * Compute bounding box covering all frames and items created during `session`.
 */
export function computeSessionBounds(state, session) {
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

  for (const frameId of session.createdFrameIds || []) {
    const f = state.frames?.[frameId]
    if (f) expand(f.x, f.y, f.w, f.h)
  }
  for (const itemId of session.createdItemIds || []) {
    const it = state.items?.[itemId]
    if (it) expand(it.x, it.y, it.w, it.h)
  }

  if (!Number.isFinite(minX)) return null
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) }
}
