const PROBE_PX = 100

export function createSelectionRect(startX, startY, endX, endY) {
  const left = Math.min(startX, endX)
  const top = Math.min(startY, endY)
  const right = Math.max(startX, endX)
  const bottom = Math.max(startY, endY)
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  }
}

export function measureFixedCoordinateFrame(element) {
  if (!element?.style || typeof element.getBoundingClientRect !== 'function') {
    return { originX: 0, originY: 0, scaleX: 1, scaleY: 1, sizeScaleX: 1, sizeScaleY: 1 }
  }
  const prev = {
    left: element.style.left,
    top: element.style.top,
    width: element.style.width,
    height: element.style.height,
  }
  element.style.left = '0px'
  element.style.top = '0px'
  element.style.width = `${PROBE_PX}px`
  element.style.height = `${PROBE_PX}px`
  const r1 = element.getBoundingClientRect()

  element.style.left = `${PROBE_PX}px`
  element.style.top = `${PROBE_PX}px`
  element.style.width = `${PROBE_PX * 2}px`
  element.style.height = `${PROBE_PX * 2}px`
  const r2 = element.getBoundingClientRect()

  element.style.left = prev.left
  element.style.top = prev.top
  element.style.width = prev.width
  element.style.height = prev.height

  const posScaleX = (r2.left - r1.left) / PROBE_PX
  const posScaleY = (r2.top - r1.top) / PROBE_PX
  const rawSizeScaleX = (r2.width - r1.width) / PROBE_PX
  const rawSizeScaleY = (r2.height - r1.height) / PROBE_PX
  const scaleX = Number.isFinite(posScaleX) && posScaleX > 0 ? posScaleX : 1
  const scaleY = Number.isFinite(posScaleY) && posScaleY > 0 ? posScaleY : 1
  return {
    originX: Number.isFinite(r1.left) ? r1.left : 0,
    originY: Number.isFinite(r1.top) ? r1.top : 0,
    scaleX,
    scaleY,
    sizeScaleX: Number.isFinite(rawSizeScaleX) && rawSizeScaleX > 0 ? rawSizeScaleX : scaleX,
    sizeScaleY: Number.isFinite(rawSizeScaleY) && rawSizeScaleY > 0 ? rawSizeScaleY : scaleY,
  }
}

export function toMarqueeStyleRect(selectionRect, frame = {}) {
  const originX = Number.isFinite(frame?.originX) ? frame.originX : 0
  const originY = Number.isFinite(frame?.originY) ? frame.originY : 0
  const scaleX = Number.isFinite(frame?.scaleX) && frame.scaleX > 0 ? frame.scaleX : 1
  const scaleY = Number.isFinite(frame?.scaleY) && frame.scaleY > 0 ? frame.scaleY : 1
  const sizeScaleX = Number.isFinite(frame?.sizeScaleX) && frame.sizeScaleX > 0 ? frame.sizeScaleX : scaleX
  const sizeScaleY = Number.isFinite(frame?.sizeScaleY) && frame.sizeScaleY > 0 ? frame.sizeScaleY : scaleY
  return {
    left: (selectionRect.left - originX) / scaleX,
    top: (selectionRect.top - originY) / scaleY,
    width: selectionRect.width / sizeScaleX,
    height: selectionRect.height / sizeScaleY,
  }
}

export function clipRectToBounds(rect, bounds) {
  if (!rect || !bounds) return rect
  const left = Math.max(rect.left, bounds.left)
  const top = Math.max(rect.top, bounds.top)
  const right = Math.min(rect.right, bounds.right)
  const bottom = Math.min(rect.bottom, bounds.bottom)
  if (right <= left || bottom <= top) return null
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  }
}

export function selectionRectsIntersect(first, second) {
  return !(
    first.right < second.left ||
    first.left > second.right ||
    first.bottom < second.top ||
    first.top > second.bottom
  )
}

export function resolveDragSelection(baseIds, items, selectionRect, toggle = false) {
  const selected = toggle ? new Set(baseIds) : new Set()
  for (const item of items) {
    if (!selectionRectsIntersect(selectionRect, item.rect)) continue
    if (toggle && selected.has(item.id)) {
      selected.delete(item.id)
    } else {
      selected.add(item.id)
    }
  }
  return selected
}

export function resolveLibraryDragSelection(baseSelection, items, selectionRect, toggle = false) {
  return {
    docIds: resolveDragSelection(baseSelection?.docIds || [], items?.docs || [], selectionRect, toggle),
    folderIds: resolveDragSelection(baseSelection?.folderIds || [], items?.folders || [], selectionRect, toggle),
  }
}
