import { mergePdfHighlightRects } from './pdfSentenceGeometry.js'
import { placeFocusPreview, previewBelongsToSentence } from './focusPreview.js'

export const FOCUS_DEFAULTS = Object.freeze({ enabled: false, blurStrength: 6, dimOpacity: 20, scale: 104, hideOverlays: false })

export function normalizeFocusSettings(value = {}) {
  const number = (input, fallback, min, max, step = 1) => {
    const parsed = Number(input)
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(max, Math.max(min, Math.round(parsed / step) * step))
  }
  return {
    enabled: value.enabled === true,
    hideOverlays: value.hideOverlays === true,
    blurStrength: number(value.blurStrength, 6, 0, 16),
    dimOpacity: number(value.dimOpacity, 20, 0, 60, 5),
    scale: number(value.scale, 104, 100, 150),
  }
}

export function mergeClientRects(rects) {
  return mergePdfHighlightRects(Array.from(rects || [], rect => ({
    left: rect.left, top: rect.top,
    width: (rect.right ?? rect.left + rect.width) - rect.left,
    height: (rect.bottom ?? rect.top + rect.height) - rect.top,
  }))).map(rect => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }))
}

export function createFocusMask(rects, width, height, padding = 0) {
  const holes = mergeClientRects(rects).map(rect => `<rect x="${Math.max(0, rect.left - padding)}" y="${Math.max(0, rect.top - padding)}" width="${rect.width + padding * 2}" height="${rect.height + padding * 2}" rx="5" fill="black"/>`).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><mask id="holes" maskUnits="userSpaceOnUse"><rect width="100%" height="100%" fill="white"/>${holes}</mask></defs><rect width="100%" height="100%" fill="white" mask="url(#holes)"/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

export function focusCssVariables(settings) {
  const value = normalizeFocusSettings(settings)
  return { '--focus-blur': `${value.blurStrength}px`, '--focus-dim': String(value.dimOpacity / 100), '--focus-scale': String(value.scale / 100) }
}

// Keep the sentence openings independent of CSS image-mask support.
export function createFocusBackdropRects(rects, width, height, padding = 0) {
  const holes = mergeClientRects(rects).map(rect => ({
    left: Math.max(0, rect.left - padding), right: Math.min(width, rect.right + padding),
    top: Math.max(0, rect.top - padding), bottom: Math.min(height, rect.bottom + padding),
  })).filter(rect => rect.left < rect.right && rect.top < rect.bottom)
  const rows = [...new Set([0, height, ...holes.flatMap(rect => [rect.top, rect.bottom])])].sort((a, b) => a - b)
  const regions = []
  for (let i = 1; i < rows.length; i++) {
    const top = rows[i - 1], bottom = rows[i]
    let left = 0
    const spans = holes.filter(rect => rect.top < bottom && rect.bottom > top).sort((a, b) => a.left - b.left)
    const add = right => { if (right > left) regions.push({ left, top, width: right - left, height: bottom - top }) }
    for (const span of spans) { add(span.left); left = Math.max(left, span.right) }
    add(width)
  }
  return regions
}

export function isFocusKeyboardExcluded(target) {
  return !!target?.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="menu"], .chat-input-box')
}

export function revealFocusTranslation(elements) {
  const first = elements?.[0]
  const pane = first?.closest('.trans-page-content')
  if (!pane || !pane.clientHeight) return
  const bounds = pane.getBoundingClientRect()
  const scale = bounds.height / pane.offsetHeight || 1
  const top = bounds.top + pane.clientTop * scale
  const bottom = top + pane.clientHeight * scale
  const rects = elements.flatMap(element => Array.from(element.getClientRects()))
  if (!rects.length) return
  const start = Math.min(...rects.map(rect => rect.top))
  const end = Math.max(...rects.map(rect => rect.bottom))
  // Scroll only the translation pane, so the source stays under the pointer.
  if (start < top || end > bottom) {
    const offset = end - start > bottom - top ? start - top : (start + end - top - bottom) / 2
    pane.scrollTo({ top: pane.scrollTop + offset / scale, behavior: 'instant' })
  }
}

export function visibleFocusRects(element) {
  let rects = Array.from(element.getClientRects())
  // <html> reports the viewport as its clientWidth/clientHeight, ignoring its own
  // UI-scale zoom, so it must not take part. Callers clip to the window instead.
  for (let parent = element.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    const clipX = /auto|scroll|hidden|clip/.test(style.overflowX)
    const clipY = /auto|scroll|hidden|clip/.test(style.overflowY)
    if (!clipX && !clipY) continue
    const bounds = parent.getBoundingClientRect()
    const sx = bounds.width / parent.offsetWidth || 1, sy = bounds.height / parent.offsetHeight || 1
    const x = bounds.left + parent.clientLeft * sx, y = bounds.top + parent.clientTop * sy
    rects = rects.map(rect => {
      const left = clipX ? Math.max(rect.left, x) : rect.left
      const right = clipX ? Math.min(rect.right, x + parent.clientWidth * sx) : rect.right
      const top = clipY ? Math.max(rect.top, y) : rect.top
      const bottom = clipY ? Math.min(rect.bottom, y + parent.clientHeight * sy) : rect.bottom
      return { left, top, right, bottom, width: right - left, height: bottom - top }
    }).filter(rect => rect.width > 0 && rect.height > 0)
  }
  return rects
}

const FOCUS_PREVIEW_SELECTOR = '.figure-preview-tooltip, .citation-tooltip'

const SVG_NS = 'http://www.w3.org/2000/svg'
let filterId = 0
function isWebKit(userAgent) {
  return /AppleWebKit/.test(userAgent) && !/(?:Chrome|Chromium|Edg|OPR)\//.test(userAgent)
}
export function focusSvgCoordinateScale(zoom, userAgent) {
  // WebKit resolves SVG filter primitives on HTML in viewport pixels even
  // under CSS zoom; Blink/Gecko use the element's unzoomed CSS coordinates.
  return isWebKit(userAgent) ? 1 : zoom
}
function svgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name)
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value))
  return element
}

// Paint tint once. Tiled translucent HTML rectangles can overlap by a device
// pixel when fractional coordinates are rounded independently under CSS zoom.
export function createFocusTint(rects, width, height, padding = 0) {
  const svg = svgElement('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true' })
  svg.classList.add('focus-mode-backdrop')
  const id = `focus-tint-mask-${++filterId}`
  const defs = svgElement('defs')
  const mask = svgElement('mask', { id, maskUnits: 'userSpaceOnUse', maskContentUnits: 'userSpaceOnUse', x: 0, y: 0, width, height, 'mask-type': 'luminance' })
  mask.append(svgElement('rect', { width, height, fill: 'white' }))
  for (const rect of mergeClientRects(rects)) mask.append(svgElement('rect', {
    class: 'focus-tint-hole', x: rect.left - padding, y: rect.top - padding,
    width: rect.width + padding * 2, height: rect.height + padding * 2, fill: 'black',
  }))
  defs.append(mask)
  const tint = svgElement('rect', { width, height, mask: `url(#${id})`, fill: 'rgb(5, 7, 12)' })
  tint.style.fillOpacity = 'var(--focus-dim)'
  svg.append(defs, tint)
  return svg
}

// Filter SourceGraphic itself, not the browser's optional backdrop compositor.
// The original pixels inside each sentence are merged over the blurred pixels.
export function createSentenceFilter(id, rects, bounds, strength, zoom = 1) {
  const padding = Math.max(4, strength * 3) / zoom
  const filter = svgElement('filter', { id, filterUnits: 'userSpaceOnUse', primitiveUnits: 'userSpaceOnUse', x: -padding, y: -padding, width: bounds.width / zoom + padding * 2, height: bounds.height / zoom + padding * 2, 'color-interpolation-filters': 'sRGB' })
  filter.append(svgElement('feGaussianBlur', { in: 'SourceGraphic', stdDeviation: strength / zoom, result: 'blurred' }))
  rects.forEach((rect, index) => filter.append(svgElement('feFlood', {
    x: (rect.left - bounds.left) / zoom, y: (rect.top - bounds.top) / zoom,
    width: rect.width / zoom, height: rect.height / zoom,
    'flood-color': 'white', result: `hole${index}`,
  })))
  const holes = svgElement('feMerge', { result: 'holes' })
  rects.forEach((_, index) => holes.append(svgElement('feMergeNode', { in: `hole${index}` })))
  filter.append(holes, svgElement('feComposite', { in: 'blurred', in2: 'holes', operator: 'out', result: 'background' }), svgElement('feComposite', { in: 'SourceGraphic', in2: 'holes', operator: 'in', result: 'sentence' }))
  const output = svgElement('feMerge')
  output.append(svgElement('feMergeNode', { in: 'background' }), svgElement('feMergeNode', { in: 'sentence' }))
  filter.append(output)
  return filter
}

// Snapshot paint/layout properties, not interaction, scrolling, animation,
// counters or hundreds of unrelated browser defaults on every inline span.
const COPY_STYLE = /^(?:display$|position$|box-sizing$|(?:min-|max-)?(?:width|height)$|inset|top$|right$|bottom$|left$|margin|padding|border|background|color$|opacity$|font|line-height$|letter-spacing$|word-spacing$|white-space|word-break$|overflow-wrap$|text-|vertical-align$|direction$|unicode-bidi$|writing-mode$|transform|translate$|rotate$|scale$|zoom$|visibility$|overflow$|overflow-x$|overflow-y$|list-style|float$|clear$|flex|grid|align-|justify-|gap$|row-gap$|column-gap$|object-|fill|stroke|box-shadow$|filter$|clip-path$)/

function copyStyledTree(element) {
  const clone = element.cloneNode(false)
  if (element instanceof Element) {
    const style = getComputedStyle(element)
    // Set the declaration once instead of reparsing a growing declaration for
    // every computed property (hundreds per element).
    clone.style.cssText = Array.from(style).filter(property => COPY_STYLE.test(property)).map(property => `${property}:${style.getPropertyValue(property)}`).join(';')
    clone.removeAttribute('id')
    clone.removeAttribute('contenteditable')
    clone.classList.remove('sentence-highlight', 'active-mapped-sentence', 'sentence-pulse')
    // Computed styles can capture an in-flight hover transition even after the
    // class is removed. Copies must never retain that transient decoration.
    if (element.matches('.trans-sentence')) {
      Object.assign(clone.style, { background: 'transparent', boxShadow: 'none', outline: 'none', animation: 'none', transition: 'none' })
    }
  }
  for (const child of element.childNodes) clone.append(child instanceof Element ? copyStyledTree(child) : child.cloneNode(true))
  return clone
}

function sentenceBackground(element) {
  for (let current = element; current; current = current.parentElement) {
    const color = getComputedStyle(current).backgroundColor
    if (color !== 'transparent' && color !== 'rgba(0, 0, 0, 0)') return color
  }
  return 'var(--bg-primary, white)'
}

// Magnify visual copies only; native PDF/text layout and selection stay intact.
export function createFocusMagnification(pair, viewportRects, scale, preserveNative = false) {
  if (scale <= 1 && !preserveNative) return []
  const groups = [], erasures = []
  const containment = element => {
    const bounds = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
    for (let parent = element?.parentElement; parent && parent !== document.documentElement; parent = parent.parentElement) {
      const style = getComputedStyle(parent)
      const panel = parent.matches('.pdf-page-inner, .pdf-page-wrapper, .trans-page-content')
      const clipX = panel || /auto|scroll|hidden|clip/.test(style.overflowX)
      const clipY = panel || /auto|scroll|hidden|clip/.test(style.overflowY)
      if (!clipX && !clipY) continue
      const rect = parent.getBoundingClientRect()
      const sx = rect.width / parent.offsetWidth || 1, sy = rect.height / parent.offsetHeight || 1
      const left = rect.left + parent.clientLeft * sx, top = rect.top + parent.clientTop * sy
      if (clipX) { bounds.left = Math.max(bounds.left, left); bounds.right = Math.min(bounds.right, left + parent.clientWidth * sx) }
      if (clipY) { bounds.top = Math.max(bounds.top, top); bounds.bottom = Math.min(bounds.bottom, top + parent.clientHeight * sy) }
    }
    return bounds
  }
  const build = (rects, draw, kind, background, filter = 'none', element, finish) => {
    const limits = containment(element)
    const visible = mergeClientRects(rects).flatMap(rect => viewportRects.map(view => {
      const left = Math.max(rect.left, view.left, limits.left), top = Math.max(rect.top, view.top, limits.top)
      const right = Math.min(rect.right, view.left + view.width, limits.right), bottom = Math.min(rect.bottom, view.top + view.height, limits.bottom)
      return { left, top, right, bottom, width: right - left, height: bottom - top }
    })).filter(rect => rect.width > 0 && rect.height > 0).filter((rect, index, all) => {
      // Adjacent OCR lines can overlap vertically. Clipping each line against
      // all visible openings also yields thin intersections already contained
      // in a full line. Do not paint those strips again as separate crops.
      return !all.some((other, otherIndex) => otherIndex !== index
        && other.left <= rect.left && other.top <= rect.top
        && other.right >= rect.right && other.bottom >= rect.bottom
        && (otherIndex < index || other.left < rect.left || other.top < rect.top
          || other.right > rect.right || other.bottom > rect.bottom))
    })
    if (!visible.length) return
    const left = Math.min(...visible.map(r => r.left)), top = Math.min(...visible.map(r => r.top))
    const width = Math.max(...visible.map(r => r.right)) - left, height = Math.max(...visible.map(r => r.bottom)) - top
    // Keep the entire sentence inside its own pane, including its scrollbar and
    // clipped ancestors. Moving it inward preserves more zoom than clipping it.
    const insetX = Math.min(4, Math.max(0, (limits.right - limits.left - width) / 2))
    const insetY = Math.min(4, Math.max(0, (limits.bottom - limits.top - height) / 2))
    const effectiveScale = Math.max(1, Math.min(scale, (limits.right - limits.left - insetX * 2) / width, (limits.bottom - limits.top - insetY * 2) / height))
    const group = document.createElement('div')
    group.className = 'focus-mode-magnification'; group.dataset.kind = kind; group.inert = true
    if (preserveNative && scale === 1) group.classList.add('focus-mode-native-copy')
    const dx = Math.max(limits.left + insetX - (left - width * (effectiveScale - 1) / 2), Math.min(0, limits.right - insetX - (left + width * (effectiveScale + 1) / 2)))
    const dy = Math.max(limits.top + insetY - (top - height * (effectiveScale - 1) / 2), Math.min(0, limits.bottom - insetY - (top + height * (effectiveScale + 1) / 2)))
    Object.assign(group.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, transform: `translate(${dx}px, ${dy}px) scale(${effectiveScale})`, transformOrigin: 'center' })
    group.focusTransform = { left, top, width, height, dx, dy, scale: effectiveScale }
    group.focusRects = visible.map(rect => ({
      left: left + dx + (rect.left - left - width / 2) * effectiveScale + width / 2,
      top: top + dy + (rect.top - top - height / 2) * effectiveScale + height / 2,
      width: rect.width * effectiveScale, height: rect.height * effectiveScale,
    }))
    for (const rect of visible) {
      const erasure = document.createElement('div')
      erasure.className = 'focus-mode-erasure'
      erasure.focusRect = rect
      Object.assign(erasure.style, { position: 'absolute', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, background, filter })
      erasures.push(erasure)
      const crop = document.createElement('div')
      Object.assign(crop.style, { position: 'absolute', overflow: 'hidden', left: `${rect.left - left}px`, top: `${rect.top - top}px`, width: `${rect.width}px`, height: `${rect.height}px` })
      draw(crop, rect); group.append(crop)
    }
    finish?.(group, visible, left, top, width, height)
    groups.push(group)
  }
  if (pair.sourceCanvas) {
    const source = pair.sourceCanvas, bounds = source.getBoundingClientRect()
    if (bounds.width && bounds.height) build(pair.sourceRects || [], (crop, rect) => {
      if (preserveNative && scale === 1) return
      const canvas = document.createElement('canvas')
      const sx = source.width / bounds.width, sy = source.height / bounds.height
      canvas.width = Math.ceil(rect.width * sx); canvas.height = Math.ceil(rect.height * sy)
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'; ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(source, (rect.left - bounds.left) * sx, (rect.top - bounds.top) * sy, rect.width * sx, rect.height * sy, 0, 0, canvas.width, canvas.height)
      Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', filter: getComputedStyle(source).filter })
      crop.append(canvas)
    }, 'source', 'white', getComputedStyle(source).filter, source, preserveNative && scale === 1 ? (group, visible, left, top) => {
      // Keep the full canvas transform/origin. Resampling each fractional crop
      // independently changes glyph antialiasing even when its pixels match.
      const canvas = document.createElement('canvas')
      canvas.width = source.width; canvas.height = source.height
      canvas.getContext('2d').drawImage(source, 0, 0)
      Object.assign(canvas.style, { position: 'absolute', display: 'block', left: `${bounds.left - left}px`, top: `${bounds.top - top}px`, width: `${bounds.width}px`, height: `${bounds.height}px`, filter: getComputedStyle(source).filter })
      const content = document.createElement('div')
      const path = visible.map(rect => `M${rect.left - left} ${rect.top - top}h${rect.width}v${rect.height}h${-rect.width}Z`).join(' ')
      Object.assign(content.style, { position: 'absolute', inset: '0', overflow: 'hidden', clipPath: `path("${path}")` })
      content.append(canvas); group.append(content)
      if (!group.focusTransform.dx && !group.focusTransform.dy) group.style.transform = 'none'
    } : undefined)
  }
  const translationHosts = new Map()
  for (const element of pair.elements || []) {
    const host = element.closest('p, li, h1, h2, h3, h4, h5, h6') || element.parentElement
    if (!host) continue
    if (!translationHosts.has(host)) translationHosts.set(host, [])
    translationHosts.get(host).push(element)
  }
  // Markdown and math split a sentence into multiple spans. Transform their
  // union once, so each fragment keeps its position relative to the others.
  for (const [host, elements] of translationHosts) {
    // offsetWidth is rounded, so a zoom derived from it alters glyph widths and
    // can wrap the copy differently from the paragraph it covers.
    const bounds = host.getBoundingClientRect(), zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    const clone = copyStyledTree(host)
    Object.assign(clone.style, { position: 'absolute', right: 'auto', bottom: 'auto', margin: '0', width: `${bounds.width / zoom}px`, height: 'auto', boxSizing: 'border-box', transform: 'none', zoom: String(zoom) })
    build(elements.flatMap(visibleFocusRects), (crop, rect) => {
      crop.style.background = sentenceBackground(host)
    }, 'translation', sentenceBackground(host), 'none', elements[0], (group, visible, left, top, width, height) => {
      // One styled paragraph per sentence, not one complete paragraph per
      // visible line. A single union clip preserves the same line openings.
      const content = document.createElement('div')
      content.className = 'focus-mode-text-copy'
      const path = visible.map(rect => {
        const x = rect.left - left, y = rect.top - top
        return `M${x} ${y}h${rect.width}v${rect.height}h${-rect.width}Z`
      }).join(' ')
      Object.assign(content.style, { position: 'absolute', inset: '0', width: `${width}px`, height: `${height}px`, overflow: 'hidden', clipPath: `path("${path}")` })
      clone.style.left = `${(bounds.left - left) / zoom}px`; clone.style.top = `${(bounds.top - top) / zoom}px`
      content.append(clone); group.append(content)
    })
  }
  return [...erasures, ...groups]
}

export class FocusModeController {
  constructor({ root, resolvePair, listSentences, announce = () => {}, notifyFallback = () => {}, releaseDelay = 150 }) {
    Object.assign(this, { root, resolvePair, listSentences, announce, notifyFallback, releaseDelay })
    this.settings = normalizeFocusSettings(); this.current = null; this.pinned = false
    this.filteredElements = new Map(); this.hiddenMemos = new Map()
    this.previewAnchors = new Map()
    this.previews = new Map(); this.activePreviews = new Set()
    this.onKeyDown = event => this.handleKeyDown(event); this.onViewportChange = () => this.scheduleRender()
    this.onLeave = () => this.leave()
    this.onPreviewOver = event => {
      if (this.activePreviews.has(event.target.closest?.(FOCUS_PREVIEW_SELECTOR))) this.cancelLeave()
    }
    this.onPreviewOut = event => {
      if (event.target.closest?.(FOCUS_PREVIEW_SELECTOR) && !event.relatedTarget?.closest?.(FOCUS_PREVIEW_SELECTOR)) this.leave()
    }
    document.addEventListener('mouseover', this.onPreviewOver)
    document.addEventListener('mouseout', this.onPreviewOut)
    this.onInteraction = event => {
      if (!event.target.closest?.('.textLayer, .trans-sentence')
        && !this.activePreviews.has(event.target.closest?.(FOCUS_PREVIEW_SELECTOR))
        && !this.isPreviewAnchor(event.target.closest?.('[data-focus-start]'))) this.clear()
    }
    this.onVisibility = () => { if (document.hidden) this.clear() }
    document.addEventListener('keydown', this.onKeyDown)
    document.addEventListener('pointerdown', this.onInteraction, true)
    document.addEventListener('visibilitychange', this.onVisibility)
    window.addEventListener('resize', this.onViewportChange)
    root?.addEventListener('mouseleave', this.onLeave)
    root?.addEventListener('scroll', this.onViewportChange, { passive: true, capture: true })
  }
  applySettings(settings) {
    this.settings = normalizeFocusSettings(settings)
    if (this.settings.enabled && this.settings.hideOverlays) {
      for (const preview of this.previews.values()) preview.hide()
    }
    // Disable card hover transitions before focus overlays are activated.
    this.root?.classList.toggle('focus-mode-enabled', this.settings.enabled)
    if (!this.settings.enabled) this.clear(); else if (this.current) this.scheduleRender()
  }
  isPreviewAnchor(anchor, pair) {
    if (!anchor || !this.current || !this.settings.enabled || this.settings.hideOverlays) return false
    return previewBelongsToSentence(anchor, this.current, (pair || this.resolvePair?.(this.current) || {}).sourceRange)
  }
  registerPreview(element, anchor, hide) {
    this.restorePreviewLayout(element)
    this.previews.set(element, { anchor, hide })
    this.scheduleRender()
  }
  unregisterPreview(element) {
    this.restorePreviewLayout(element)
    this.previews.delete(element)
    this.activePreviews.delete(element)
    this.scheduleRender()
  }
  restorePreviewAnchors() {
    for (const [anchor, styles] of this.previewAnchors) {
      for (const [property, original] of Object.entries(styles)) anchor.style.setProperty(property, original.value, original.priority)
    }
    this.previewAnchors.clear()
  }
  positionPreviewAnchors(groups, pair) {
    this.restorePreviewAnchors()
    const transform = groups.find(group => group.dataset.kind === 'source')?.focusTransform
    if (!transform || this.settings.hideOverlays) return
    const { left, top, width, height, dx, dy, scale } = transform
    for (const anchor of this.root.querySelectorAll('[data-focus-start]')) {
      if (!this.isPreviewAnchor(anchor, pair)) continue
      const rect = anchor.getBoundingClientRect()
      if (!anchor.offsetWidth || !anchor.offsetHeight) continue
      const sx = rect.width / anchor.offsetWidth, sy = rect.height / anchor.offsetHeight
      const x = left + dx + (rect.left - left - width / 2) * scale + width / 2
      const y = top + dy + (rect.top - top - height / 2) * scale + height / 2
      this.previewAnchors.set(anchor, Object.fromEntries(['transform', 'transform-origin'].map(property =>
        [property, { value: anchor.style.getPropertyValue(property), priority: anchor.style.getPropertyPriority(property) }])))
      // Move the real controls, retaining hover, click, keyboard and ARIA state.
      // Client rectangles include PDF/app zoom; CSS translations do not.
      anchor.style.setProperty('transform-origin', '0 0')
      anchor.style.setProperty('transform', `translate(${(x - rect.left) / sx}px, ${(y - rect.top) / sy}px) scale(${scale})`)
    }
  }
  restorePreviewLayout(element) {
    const preview = this.previews.get(element)
    if (!preview?.layout) return
    for (const [property, original] of Object.entries(preview.layout)) {
      element.style.setProperty(property, original.value, original.priority)
    }
    delete preview.layout
  }
  positionPreview(element, obstacles) {
    const preview = this.previews.get(element)
    const bounds = element.getBoundingClientRect()
    const position = placeFocusPreview(bounds, obstacles, window.innerWidth, window.innerHeight)
    if (!position) { preview.hide(); return false }
    if (!preview.layout) {
      preview.layout = Object.fromEntries(['left', 'top', 'min-width', 'min-height', 'max-width', 'max-height', 'overflow', 'animation'].map(property =>
        [property, { value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property) }]))
    }
    // Preview elements are fixed body children; convert viewport pixels back
    // to the application's CSS zoom coordinates.
    const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    for (const [property, value] of Object.entries({ left: position.left, top: position.top, 'min-width': 0, 'min-height': 0,
      'max-width': position.maxWidth, 'max-height': position.maxHeight })) element.style.setProperty(property, `${value / zoom}px`)
    element.style.overflow = 'auto'
    element.style.animation = 'none'
    return true
  }
  sameRef(a, b) { return !!a && !!b && a.pageNum === b.pageNum && a.sentenceIdx === b.sentenceIdx && a.partIdx === b.partIdx }
  focus(ref, { pin = false } = {}) {
    if (!this.settings.enabled || !ref) return false
    this.cancelLeave()
    if (this.pinned && !pin) return true
    if (pin && this.pinned && this.sameRef(ref, this.current)) { this.clear(); return true }
    if (!pin && this.sameRef(ref, this.current)) {
      if (ref.revealTranslation && !this.current.revealTranslation) {
        this.current = ref; this.revealedTranslation = false; this.scheduleRender()
      }
      return true
    }
    this.current = ref; this.revealedTranslation = false; if (pin) this.pinned = true; this.scheduleRender(); this.announce(this.pinned ? 'focusPinned' : 'focusActive'); return true
  }
  leave() { if (!this.pinned && !this.releaseTimer) this.releaseTimer = setTimeout(() => {
    this.releaseTimer = null
    if (![...this.activePreviews].some(element => element.matches(':hover') && element.getClientRects().length)) this.clear()
  }, this.releaseDelay) }
  cancelLeave() { clearTimeout(this.releaseTimer); this.releaseTimer = null }
  clear() {
    this.restorePreviewAnchors()
    this.cancelLeave()
    for (const element of this.previews.keys()) this.restorePreviewLayout(element)
    this.activePreviews.clear()
    clearTimeout(this.idleTimer); this.idleTimer = null
    if (this.raf) cancelAnimationFrame(this.raf)
    this.raf = null
    this.current = null; this.pinned = false; this.lastGeometry = null
    this.layer?.remove()
    this.layer = null
    for (const [element, original] of this.filteredElements) {
      element.style.setProperty('filter', original.value, original.priority)
      for (const [property, value] of Object.entries(original.overflow)) element.style.setProperty(property, value.value, value.priority)
    }
    this.filteredElements.clear()
    for (const [element, original] of this.hiddenMemos) element.style.setProperty('visibility', original.value, original.priority)
    this.hiddenMemos.clear()
    this.filterSvg?.remove(); this.filterSvg = null
    this.root?.classList.remove('focus-mode-active')
    this.root?.querySelectorAll('.trans-sentence[aria-pressed]').forEach(element => element.removeAttribute('aria-pressed'))
  }
  togglePin(ref) { return this.focus(ref, { pin: true }) }
  navigate(delta) {
    if (!this.settings.enabled || !this.current) return false
    const sequence = this.listSentences?.() || []; const index = sequence.findIndex(ref => this.sameRef(ref, this.current))
    if (index < 0) return false
    const next = sequence[Math.max(0, Math.min(sequence.length - 1, index + delta))]
    // Keyboard navigation owns focus until Escape/click, so scroll-triggered
    // mouseleave or hover cannot reset the sentence selected by the arrows.
    this.cancelLeave()
    this.pinned = true
    if (!next || this.sameRef(next, this.current)) return true
    const pageChanged = next.pageNum !== this.current.pageNum
    this.current = next
    if (pageChanged) {
      this.root?.querySelector(`.page-pair[data-page="${next.pageNum}"]`)
        ?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' })
    }
    // Reveal the sentence before measuring the new pair. A
    // smooth center scroll was being retargeted by translation reveal and by
    // repeated keys, rebuilding magnification on every intermediate position.
    const element = next.element?.getClientRects().length ? next.element : null
    element?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
    // scrollIntoView already reveals the translation through all ancestors;
    // do not follow it with a second, centered translation-pane scroll.
    this.revealedTranslation = !!element
    this.scheduleRender(); this.announce('focusMoved'); return true
  }
  handleKeyDown(event) {
    if (!this.settings.enabled || !this.current || isFocusKeyboardExcluded(event.target)) return
    if (event.key === 'Escape') { event.preventDefault(); this.clear(); return }
    const delta = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 0
    if (delta) { event.preventDefault(); this.navigate(delta) }
  }
  scheduleRender() {
    // Explicit input (hover, scroll, resize, settings) never waits for the idle
    // geometry check. Only unchanged frames are polled at a lower frequency.
    clearTimeout(this.idleTimer); this.idleTimer = null
    if (!this.current || !this.settings.enabled || this.raf) return
    this.raf = requestAnimationFrame(() => { this.raf = null; this.render() })
  }
  render() {
    if (!this.current || !this.settings.enabled) return
    let pair = this.resolvePair?.(this.current) || {}
    // Fit/zoom rerenders temporarily remove the PDF text layer. Keep the last
    // source magnification until the new layer is segmented and can be measured.
    const page = this.current.pageNum
    const sourceWrapper = pair.sourceCanvas?.closest('.pdf-page-wrapper')
    const sourceLayerReady = sourceWrapper?.querySelector('.textLayer[data-segmented="true"]')
    if (sourceWrapper && !sourceLayerReady && this.layer?.querySelector('.focus-mode-magnification[data-kind=source]')) return
    if (this.current.revealTranslation && !this.revealedTranslation && pair.elements?.length) {
      revealFocusTranslation(pair.elements)
      this.revealedTranslation = true
      pair = this.resolvePair(this.current)
    }
    const bounds = this.root.getBoundingClientRect()
    const rects = [...(pair.sourceRects || []), ...(pair.translationRects || [])].map(rect => {
      const left = Math.max(0, bounds.left, rect.left)
      const top = Math.max(0, bounds.top, rect.top)
      const right = Math.min(window.innerWidth, bounds.right, rect.right ?? rect.left + rect.width)
      const bottom = Math.min(window.innerHeight, bounds.bottom, rect.bottom ?? rect.top + rect.height)
      return { left, top, width: right - left, height: bottom - top }
    }).filter(rect => rect.width > 0 && rect.height > 0)
    if (this.root?.closest('#viewer-screen')?.classList.contains('active') === false) { this.clear(); return }
    let previews = [...this.previews].flatMap(([element, preview]) => {
      const style = getComputedStyle(element)
      if (!element.isConnected || style.visibility === 'hidden' || style.display === 'none' || !element.getClientRects().length) return []
      if (!this.isPreviewAnchor(preview.anchor, pair)) { preview.hide(); this.restorePreviewLayout(element); return [] }
      return [element]
    })
    let previewRects = previews.map(element => element.getBoundingClientRect())
    this.activePreviews = new Set(previews)
    // Reveal reading previews alongside the sentence, including outside the viewer.
    // Rendering can temporarily disappear during PDF zoom; retain the pinned reference.
    const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
    const memoRects = Array.from(document.querySelectorAll('.floating-memo')).map(element => ({ element, bounds: element.getBoundingClientRect() }))
    for (const { element, bounds: memo } of memoRects) {
      const overlaps = rects.some(rect => rect.left < memo.right && rect.left + rect.width > memo.left && rect.top < memo.bottom && rect.top + rect.height > memo.top)
      if (overlaps && !this.hiddenMemos.has(element)) {
        this.hiddenMemos.set(element, { value: element.style.getPropertyValue('visibility'), priority: element.style.getPropertyPriority('visibility') })
        element.style.setProperty('visibility', 'hidden', 'important')
      } else if (!overlaps && this.hiddenMemos.has(element)) {
        const original = this.hiddenMemos.get(element)
        element.style.setProperty('visibility', original.value, original.priority); this.hiddenMemos.delete(element)
      }
    }
    const targets = Array.from(document.body.children).filter(element => element instanceof HTMLElement && !['SCRIPT', 'STYLE', 'LINK'].includes(element.tagName) && element !== this.layer)
      .filter(element => { const bounds = element.getBoundingClientRect(); return bounds.width > 0 && bounds.height > 0 })
    const targetBounds = targets.map(element => element.getBoundingClientRect())
    const panes = [pair.sourceCanvas?.closest('.pdf-page-inner, .pdf-page-wrapper'), ...(pair.elements || []).map(e => e.closest('.trans-page-content'))].filter(Boolean)
    const paneGeometry = [...new Set(panes)].map(element => {
      const b = element.getBoundingClientRect()
      return [b.left, b.top, b.width, b.height, element.clientWidth, element.clientHeight]
    })
    const geometry = JSON.stringify([rects, previewRects, window.innerWidth, window.innerHeight, zoom, this.settings, targetBounds.map(b => [b.left, b.top, b.width, b.height]), paneGeometry, pair.elements?.map(e => e.textContent), document.body.className])
    if (geometry === this.lastGeometry && targets.every(element => this.filteredElements.has(element))) {
      this.idleTimer = setTimeout(() => { this.idleTimer = null; this.scheduleRender() }, 120)
      return
    }
    this.lastGeometry = geometry
    // WebKit rasterizes a filtered HTML subtree below Retina resolution.
    // Reuse unfiltered visual copies at 100% so the sentence stays sharp.
    const copies = createFocusMagnification(pair, rects, this.settings.scale / 100, isWebKit(navigator.userAgent))
    const erasures = copies.filter(element => element.classList.contains('focus-mode-erasure'))
    const groups = copies.filter(element => element.classList.contains('focus-mode-magnification'))
    this.positionPreviewAnchors(groups, pair)
    const obstacles = [...rects, ...groups.flatMap(element => element.focusRects)]
    previews = previews.filter(element => this.positionPreview(element, obstacles))
    previewRects = previews.map(element => element.getBoundingClientRect())
    this.activePreviews = new Set(previews)
    if (!this.filterSvg) {
      this.filterSvg = svgElement('svg', { width: 0, height: 0, 'aria-hidden': 'true' })
      this.filterSvg.style.position = 'absolute'; document.body.append(this.filterSvg)
    }
    this.filterSvg.replaceChildren()
    targets.forEach((element, index) => {
      if (!this.filteredElements.has(element)) {
        const computed = getComputedStyle(element)
        const original = { value: element.style.getPropertyValue('filter'), priority: element.style.getPropertyPriority('filter'), computed: computed.filter, overflow: {} }
        // Constrain the SVG source surface to its measured box. Offscreen
        // descendants otherwise expand the filter's paint/reference bounds.
        // Existing scroll/hidden overflow already clips and must stay intact.
        for (const property of ['overflow-x', 'overflow-y']) if (element.contains(this.root) && computed.getPropertyValue(property) === 'visible') {
          original.overflow[property] = { value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property) }
        }
        this.filteredElements.set(element, original)
        for (const property of Object.keys(original.overflow)) element.style.setProperty(property, 'hidden', 'important')
      }
      const original = this.filteredElements.get(element)
      const prefix = original.computed === 'none' ? '' : original.computed
      if (previews.includes(element)) {
        element.style.setProperty('filter', original.value, original.priority)
      } else if (element.contains(this.root)) {
        const id = `focus-sentence-filter-${++filterId}`
        this.filterSvg.append(createSentenceFilter(id, [...rects, ...previewRects], targetBounds[index], this.settings.blurStrength, focusSvgCoordinateScale(zoom, navigator.userAgent)))
        element.style.setProperty('filter', `${prefix} url("#${id}")`, 'important')
      } else {
        // Other UI has no sentence pixels to reveal. A pixel-based CSS filter
        // avoids out-of-bounds SVG cutouts on small floating panels.
        element.style.setProperty('filter', `${prefix} blur(${this.settings.blurStrength / zoom}px)`, 'important')
      }
    })
    if (!this.layer) { this.layer = document.createElement('div'); this.layer.className = 'focus-mode-layer'; this.layer.setAttribute('aria-hidden', 'true'); document.body.append(this.layer) }
    for (const layer of [this.layer]) {
      // Client rects use viewport pixels; cancel the application's root CSS zoom.
      layer.style.zoom = String(1 / zoom)
      for (const [name, value] of Object.entries(focusCssVariables(this.settings))) layer.style.setProperty(name, value)
    }
    this.root?.classList.add('focus-mode-active')
    // Erase native glyphs BELOW the tint. Only the transformed sentence gets
    // an opening; otherwise the old white holes remain behind enlarged text.
    const displayedRects = [
      ...previewRects,
      ...rects.filter(rect => !erasures.some(element => {
        const original = element.focusRect
        return original.left < rect.left + rect.width && original.right > rect.left && original.top < rect.top + rect.height && original.bottom > rect.top
      })),
      ...groups.flatMap(element => element.focusRects),
    ]
    this.layer.replaceChildren(...erasures, createFocusTint(displayedRects, window.innerWidth, window.innerHeight, 0), ...groups)
    this.scheduleRender()
  }
  destroy() {
    this.clear()
    this.root?.classList.remove('focus-mode-enabled')
    document.removeEventListener('mouseover', this.onPreviewOver)
    document.removeEventListener('mouseout', this.onPreviewOut)
    document.removeEventListener('keydown', this.onKeyDown)
    document.removeEventListener('pointerdown', this.onInteraction, true)
    document.removeEventListener('visibilitychange', this.onVisibility)
    window.removeEventListener('resize', this.onViewportChange)
    this.root?.removeEventListener('mouseleave', this.onLeave)
    this.root?.removeEventListener('scroll', this.onViewportChange, true)
  }
}
