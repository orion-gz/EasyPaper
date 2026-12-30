import autoAnimate from '@formkit/auto-animate'
import { animate } from 'motion'
import { computePosition, offset, flip, shift } from '@floating-ui/dom'

const autoAnimatedElements = new WeakMap()
const slidingIndicators = new WeakMap()
const layoutObservers = new WeakMap()
const revealAnimations = new WeakMap()
const iconPopAnimations = new WeakMap()
const floatingAnimations = new WeakMap()

function getBodyLayoutKey(body) {
  if (!body) return ''
  const layout = body.dataset?.uiLayout || ''
  const minimal = body.classList?.contains?.('minimal-ui') ? '1' : '0'
  const dockDocs = body.classList?.contains?.('dock-has-doc-tabs') ? '1' : '0'
  return `${layout}|${minimal}|${dockDocs}`
}

function subscribeBodyLayoutChange(doc, listener) {
  const body = doc?.body
  if (!body || typeof MutationObserver !== 'function') return () => {}
  let entry = layoutObservers.get(doc)
  if (!entry) {
    const listeners = new Set()
    let lastKey = getBodyLayoutKey(body)
    const observer = new MutationObserver(() => {
      const nextKey = getBodyLayoutKey(body)
      if (nextKey === lastKey) return
      lastKey = nextKey
      for (const fn of [...listeners]) fn()
    })
    observer.observe(body, { attributes: true, attributeFilter: ['data-ui-layout', 'class'] })
    entry = { observer, listeners }
    layoutObservers.set(doc, entry)
  }
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0) {
      entry.observer.disconnect()
      layoutObservers.delete(doc)
    }
  }
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
}

/**
 * Mounts @formkit/auto-animate once on any dynamic list, grid, tree, or feed container.
 */
export function enableAutoAnimate(container, options = {}) {
  if (!container || !(container instanceof HTMLElement)) return null
  if (autoAnimatedElements.has(container)) return autoAnimatedElements.get(container)
  const controller = autoAnimate(container, {
    duration: prefersReducedMotion() ? 0 : (options.duration ?? 180),
    easing: options.easing ?? 'cubic-bezier(0.16, 1, 0.3, 1)',
    disrespectUserMotionPreference: false,
  })
  autoAnimatedElements.set(container, controller)
  return controller
}

/**
 * Mounts auto-animate on multiple selectors within a root container.
 */
export function enableAutoAnimateAll(selectors, root = document, options = {}) {
  if (!root) return
  const list = Array.isArray(selectors) ? selectors : String(selectors).split(',').map(s => s.trim()).filter(Boolean)
  for (const selector of list) {
    root.querySelectorAll(selector).forEach(el => enableAutoAnimate(el, options))
  }
}

/**
 * Runs a synchronous DOM reset/view-mode swap with auto-animate temporarily paused
 * so outgoing clone nodes are not kept alive during full container replacement.
 */
export function withoutAutoAnimate(container, fn) {
  const controller = container ? autoAnimatedElements.get(container) : null
  if (!controller || typeof controller.disable !== 'function') {
    return fn()
  }
  controller.disable()
  try {
    return fn()
  } finally {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => controller.enable?.())
    } else {
      controller.enable?.()
    }
  }
}

/**
 * Performs a zero-clone FLIP transition across full innerHTML/replaceChildren rebuilds
 * by matching elements via a key attribute (default: data-id). Never leaves duplicate
 * outgoing DOM clones behind, keeping selectors and strict E2E queries deterministic.
 */
export function flipKeyedRebuild(container, renderFn, {
  itemSelector = '[data-id]',
  keyAttr = 'data-id',
} = {}) {
  if (!container || !(container instanceof HTMLElement) || prefersReducedMotion()) {
    return renderFn()
  }
  const prevRects = new Map()
  for (const el of container.querySelectorAll(itemSelector)) {
    const key = el.getAttribute(keyAttr)
    if (key && el.offsetWidth > 0) prevRects.set(key, el.getBoundingClientRect())
  }
  const result = renderFn()
  if (!prevRects.size) return result
  for (const el of container.querySelectorAll(itemSelector)) {
    const key = el.getAttribute(keyAttr)
    const prev = key ? prevRects.get(key) : null
    if (!prev) continue
    const next = el.getBoundingClientRect()
    const dx = prev.left - next.left
    const dy = prev.top - next.top
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      animate(
        el,
        { transform: [`translate3d(${dx}px, ${dy}px, 0)`, 'translate3d(0, 0, 0)'] },
        { duration: 0.2, easing: [0.16, 1, 0.3, 1] }
      )
    }
  }
  return result
}

/**
 * Measures target bounds relative to container using offsetParent accumulation so
 * active CSS transforms (e.g. :active scale or mid-FLIP translate) do not skew sizing.
 * Falls back to zoom-normalized getBoundingClientRect() when offsetParent misses container.
 */
export function measureBoundsInContainer(container, target) {
  if (!container || !target) return null
  let node = target
  let x = 0
  let y = 0
  let hops = 0
  while (node && node !== container && hops < 20) {
    x += Number(node.offsetLeft) || 0
    y += Number(node.offsetTop) || 0
    node = node.offsetParent
    if (node && node !== container) {
      x += Number(node.clientLeft) || 0
      y += Number(node.clientTop) || 0
    }
    hops += 1
  }
  if (node === container && target.offsetWidth > 0) {
    return { x, y, w: target.offsetWidth, h: target.offsetHeight }
  }
  if (
    typeof container.getBoundingClientRect !== 'function' ||
    typeof target.getBoundingClientRect !== 'function'
  ) {
    return null
  }
  const hostRect = container.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  if (!hostRect.width || !targetRect.width) return null
  const scale = Number(globalThis.document?.documentElement?.style?.zoom) || 1
  return {
    x: (targetRect.left - hostRect.left) / scale - (container.clientLeft || 0) + (container.scrollLeft || 0),
    y: (targetRect.top - hostRect.top) / scale - (container.clientTop || 0) + (container.scrollTop || 0),
    w: targetRect.width / scale,
    h: targetRect.height / scale,
  }
}

/**
 * Plays a directional entrance reveal using WAAPI with fill: 'none', cancelling
 * any prior in-flight reveal on the same element so rapid switches never pile up.
 */
export function animateDirectionalReveal(el, {
  direction = 0,
  axis = 'x',
  distance = 16,
  duration = 240,
} = {}) {
  if (!el || typeof el.animate !== 'function') return null
  const prev = revealAnimations.get(el)
  if (prev && typeof prev.cancel === 'function') prev.cancel()
  const anim = prefersReducedMotion()
    ? el.animate(
        [{ opacity: 0.92 }, { opacity: 1 }],
        { duration: 110, easing: 'ease-out', fill: 'none' }
      )
    : (() => {
        const fromTransform = direction === 0
          ? 'translate3d(0, 8px, 0)'
          : axis === 'y'
            ? `translate3d(0, ${direction * distance}px, 0)`
            : `translate3d(${direction * distance}px, 0, 0)`
        return el.animate(
          [
            { opacity: 0.9, transform: fromTransform },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ],
          { duration, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'none' }
        )
      })()
  if (anim) revealAnimations.set(el, anim)
  return anim ?? null
}

/**
 * FLIPs horizontally repositioned keyed children across a synchronous renderFn rebuild
 * and optionally animates newly inserted children after initial mount.
 */
export function flipChildrenMove(container, renderFn, {
  itemSelector = '[data-tab-id]',
  keyAttr = 'data-tab-id',
  enterNew = true,
  duration = 220,
} = {}) {
  if (!container || prefersReducedMotion() || typeof container.querySelectorAll !== 'function') {
    return renderFn()
  }
  const prevRects = new Map()
  for (const el of container.querySelectorAll(itemSelector)) {
    const key = el.getAttribute?.(keyAttr)
    if (key && el.offsetWidth > 0) {
      const rect = el.getBoundingClientRect()
      prevRects.set(key, { left: rect.left, top: rect.top })
    }
  }
  const result = renderFn()
  if (!prevRects.size) return result
  const scale = Number(globalThis.document?.documentElement?.style?.zoom) || 1
  const easing = 'cubic-bezier(0.16, 1, 0.3, 1)'
  for (const el of container.querySelectorAll(itemSelector)) {
    if (typeof el.animate !== 'function') continue
    const key = el.getAttribute?.(keyAttr)
    if (!key) continue
    if (prevRects.has(key)) {
      const prev = prevRects.get(key)
      const next = el.getBoundingClientRect()
      const rawDx = (prev.left - next.left) / scale
      const rawDy = (prev.top - next.top) / scale
      const dx = Math.abs(rawDx) > 1 ? rawDx : 0
      const dy = Math.abs(rawDy) > 1 ? rawDy : 0
      if (dx !== 0 || dy !== 0) {
        const tx = dx ? `${dx}px` : '0'
        const ty = dy ? `${dy}px` : '0'
        el.animate(
          [
            { transform: `translate3d(${tx}, ${ty}, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          { duration, easing, fill: 'none' }
        )
      }
    } else if (enterNew) {
      el.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 4px, 0) scale(0.94)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        { duration, easing, fill: 'none' }
      )
    }
  }
  return result
}

function findActiveControl(container, itemSelector, activePredicate) {
  const items = [...container.querySelectorAll(itemSelector)].filter(
    el => el instanceof HTMLElement && !el.hidden && !el.classList.contains('hidden') && el.offsetWidth > 0
  )
  return items.find(activePredicate) || null
}

/**
 * Binds a shared-element WAAPI FLIP sliding indicator pill or underline to a tab/segment bar.
 * Resilient to innerHTML re-renders by tracking previous bounds and re-attaching the indicator.
 */
export function bindSlidingIndicator(container, {
  itemSelector = 'button, [role="tab"]',
  variant = 'pill',
  activePredicate = el =>
    el.classList.contains('active') ||
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-pressed') === 'true',
  duration = 0.26,
  indicatorClass = '',
  indicatorHost = null,
} = {}) {
  if (!container || !(container instanceof HTMLElement)) return null
  if (slidingIndicators.has(container)) {
    const existing = slidingIndicators.get(container)
    existing.sync(true)
    return existing
  }

  const isExternalHost = Boolean(indicatorHost && indicatorHost !== container)
  const mountHost = isExternalHost ? indicatorHost : container
  if (!isExternalHost) container.classList.add('ui-sliding-host')
  const indicator = document.createElement('span')
  indicator.className = ['ui-sliding-indicator', `ui-sliding-${variant}`, indicatorClass].filter(Boolean).join(' ')
  indicator.setAttribute('aria-hidden', 'true')
  mountHost.prepend(indicator)

  let initialized = false
  let lastVisualRect = null
  let lastTarget = null
  let activeAnim = null
  let syncing = false

  const cancelActiveAnim = () => {
    if (activeAnim && typeof activeAnim.cancel === 'function') {
      activeAnim.cancel()
    }
    activeAnim = null
    indicator.style.willChange = ''
  }

  const alignExternalHost = () => {
    if (!isExternalHost) return
    if (container.offsetParent && container.offsetParent === indicatorHost.offsetParent) {
      indicatorHost.style.left = `${container.offsetLeft + (container.clientLeft || 0)}px`
      indicatorHost.style.top = `${container.offsetTop + (container.clientTop || 0)}px`
      indicatorHost.style.right = 'auto'
      indicatorHost.style.bottom = 'auto'
      indicatorHost.style.width = `${container.clientWidth}px`
      indicatorHost.style.height = `${container.clientHeight}px`
    }
  }

  const resolveEffectiveMode = () => {
    if (typeof globalThis.getComputedStyle === 'function') {
      try {
        const override = globalThis.getComputedStyle(container).getPropertyValue?.('--sliding-indicator-mode')?.trim()
        if (override === 'pill' || override === 'underline') return override
      } catch { /* ignore detached or mocked computedStyle errors */ }
    }
    return variant
  }

  const resolveCrossGroupMode = () => {
    if (typeof globalThis.getComputedStyle === 'function') {
      try {
        return globalThis.getComputedStyle(container).getPropertyValue?.('--sliding-cross-group')?.trim() || 'slide'
      } catch { /* ignore */ }
    }
    return 'slide'
  }

  const isMountHostHidden = () => {
    if (typeof globalThis.getComputedStyle !== 'function') return false
    try {
      return globalThis.getComputedStyle(mountHost)?.display === 'none'
    } catch {
      return false
    }
  }

  const computeVisualRect = (bounds) => {
    const effectiveMode = resolveEffectiveMode()
    indicator.classList?.toggle?.('is-mode-pill', effectiveMode === 'pill')
    indicator.classList?.toggle?.('is-mode-underline', effectiveMode === 'underline')
    if (effectiveMode === 'tab') {
      const isEditorial = indicator.ownerDocument?.body?.dataset.uiStyle === 'editorial'
      const inset = Math.min(8, Math.max(0, (bounds.w - 16) / 2))
      return {
        x: bounds.x + inset,
        y: isEditorial ? bounds.y : bounds.y + bounds.h - 2,
        w: Math.max(0, bounds.w - inset * 2),
        h: 2,
      }
    }
    if (effectiveMode === 'underline') {
      return { x: bounds.x, y: bounds.y + bounds.h - 2, w: bounds.w, h: 2 }
    }
    return { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h }
  }

  const applyVisualRect = (rect) => {
    indicator.style.opacity = '1'
    indicator.style.width = `${rect.w}px`
    indicator.style.height = `${rect.h}px`
    indicator.style.transformOrigin = '0 0'
    indicator.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`
  }

  const sync = (shouldAnimate = true) => {
    if (syncing) return
    syncing = true
    try {
      const reattached = indicator.parentElement !== mountHost
      if (reattached) {
        mountHost.prepend(indicator)
      }
      if (isMountHostHidden()) {
        cancelActiveAnim()
        indicator.style.opacity = '0'
        lastVisualRect = null
        lastTarget = null
        return
      }
      alignExternalHost()
      const target = findActiveControl(container, itemSelector, activePredicate)
      if (!target) {
        cancelActiveAnim()
        indicator.style.opacity = '0'
        lastVisualRect = null
        lastTarget = null
        return
      }
      const rawBounds = measureBoundsInContainer(container, target)
      if (!rawBounds || !rawBounds.w) {
        cancelActiveAnim()
        indicator.style.opacity = '0'
        lastVisualRect = null
        lastTarget = null
        return
      }
      const nextBounds = isExternalHost
        ? {
            x: rawBounds.x - (container.scrollLeft || 0),
            y: rawBounds.y - (container.scrollTop || 0),
            w: rawBounds.w,
            h: rawBounds.h,
          }
        : rawBounds
      const nextRect = computeVisualRect(nextBounds)

      const moved = Boolean(
        lastVisualRect &&
        (Math.abs(nextRect.x - lastVisualRect.x) > 1 ||
          Math.abs(nextRect.y - lastVisualRect.y) > 1 ||
          Math.abs(nextRect.w - lastVisualRect.w) > 1 ||
          Math.abs(nextRect.h - lastVisualRect.h) > 1)
      )
      const prevRect = lastVisualRect
      const prevTarget = lastTarget
      const canAnimate = initialized && shouldAnimate && !prefersReducedMotion() && moved
      const crossGroupFade = Boolean(
        canAnimate &&
        prevTarget &&
        prevTarget.parentElement &&
        target.parentElement &&
        prevTarget.parentElement !== target.parentElement &&
        resolveCrossGroupMode() === 'fade'
      )

      if (initialized && shouldAnimate && !reattached && lastVisualRect && !moved) {
        return
      }

      cancelActiveAnim()
      applyVisualRect(nextRect)

      if (canAnimate && prevRect && nextRect.w > 0 && nextRect.h > 0 && typeof indicator.animate === 'function') {
        let keyframes
        let animDuration
        if (crossGroupFade) {
          keyframes = [
            { opacity: 0, transform: `translate3d(${nextRect.x}px, ${nextRect.y}px, 0) scale(0.96)` },
            { opacity: 1, transform: `translate3d(${nextRect.x}px, ${nextRect.y}px, 0) scale(1)` },
          ]
          animDuration = 160
        } else {
          const sx = prevRect.w / nextRect.w
          const sy = prevRect.h / nextRect.h
          const needsScale = Math.abs(sx - 1) > 0.005 || Math.abs(sy - 1) > 0.005
          const fromTransform = needsScale
            ? `translate3d(${prevRect.x}px, ${prevRect.y}px, 0) scale(${sx}, ${sy})`
            : `translate3d(${prevRect.x}px, ${prevRect.y}px, 0)`
          const toTransform = needsScale
            ? `translate3d(${nextRect.x}px, ${nextRect.y}px, 0) scale(1, 1)`
            : `translate3d(${nextRect.x}px, ${nextRect.y}px, 0)`
          keyframes = [{ transform: fromTransform }, { transform: toTransform }]
          animDuration = Math.max(80, Math.round(duration * 1000))
        }
        indicator.style.willChange = crossGroupFade ? 'transform, opacity' : 'transform'
        const anim = indicator.animate(
          keyframes,
          {
            duration: animDuration,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            fill: 'none',
          },
        )
        if (anim) {
          activeAnim = anim
          const clear = () => {
            if (activeAnim === anim) {
              activeAnim = null
              indicator.style.willChange = ''
            }
          }
          anim.onfinish = clear
          anim.oncancel = clear
        } else {
          indicator.style.willChange = ''
        }
      }

      initialized = true
      lastVisualRect = nextRect
      lastTarget = target
    } finally {
      syncing = false
    }
  }

  const unsubscribeLayout = subscribeBodyLayoutChange(indicator.ownerDocument || globalThis.document, () => {
    sync(false)
  })

  const mutationObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(mutations => {
        const relevant = mutations.some(m => m.target !== indicator && !(m.addedNodes.length === 1 && m.addedNodes[0] === indicator))
        if (relevant) sync(true)
      })
    : null
  mutationObserver?.observe(container, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class', 'aria-selected', 'aria-pressed', 'hidden'],
  })

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => sync(false))
    : null
  resizeObserver?.observe(container)

  const onScroll = () => {
    cancelActiveAnim()
    sync(false)
  }
  if (isExternalHost) {
    container.addEventListener('scroll', onScroll, { passive: true })
  }

  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => sync(false))
  } else {
    sync(false)
  }

  const handle = {
    sync,
    destroy() {
      cancelActiveAnim()
      unsubscribeLayout()
      mutationObserver?.disconnect()
      resizeObserver?.disconnect()
      if (isExternalHost) {
        container.removeEventListener('scroll', onScroll)
      }
      indicator.remove()
      slidingIndicators.delete(container)
    },
  }
  slidingIndicators.set(container, handle)
  return handle
}

/**
 * Positions a floating menu using @floating-ui/dom and animates its entrance with WAAPI.
 */
export async function openFloatingElement(referenceEl, floatingEl, {
  placement = 'bottom-end',
  offsetPx = 6,
} = {}) {
  if (!referenceEl || !floatingEl) return
  const { x, y } = await computePosition(referenceEl, floatingEl, {
    placement,
    middleware: [offset(offsetPx), flip(), shift({ padding: 8 })],
  })
  Object.assign(floatingEl.style, {
    left: `${Math.round(x)}px`,
    top: `${Math.round(y)}px`,
    right: 'auto',
    bottom: 'auto',
  })
  if (!prefersReducedMotion() && typeof floatingEl.animate === 'function') {
    const prev = floatingAnimations.get(floatingEl)
    if (prev && typeof prev.cancel === 'function') prev.cancel()
    const anim = floatingEl.animate(
      [
        { opacity: 0, transform: 'scale(0.965) translateY(-5px)' },
        { opacity: 1, transform: 'scale(1) translateY(0)' },
      ],
      { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'none' }
    )
    if (anim) floatingAnimations.set(floatingEl, anim)
  }
}

/**
 * Animates a subtle tactile pulse for copy/save feedback buttons.
 */
export function pulseActionFeedback(buttonEl) {
  if (!buttonEl || prefersReducedMotion()) return
  animate(
    buttonEl,
    { transform: ['scale(0.93)', 'scale(1)'] },
    { duration: 0.18, easing: [0.16, 1, 0.3, 1] }
  )
}

/**
 * Plays a 4-step spring pop scale pulse on icon toggles (e.g. bookmark, favorite).
 */
export function pulseIconPop(el) {
  if (!el || prefersReducedMotion() || typeof el.animate !== 'function') return null
  const prev = iconPopAnimations.get(el)
  if (prev && typeof prev.cancel === 'function') prev.cancel()
  const anim = el.animate(
    [
      { transform: 'scale(1)' },
      { transform: 'scale(0.8)' },
      { transform: 'scale(1.22)' },
      { transform: 'scale(1)' },
    ],
    { duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'none' }
  )
  if (anim) iconPopAnimations.set(el, anim)
  return anim ?? null
}

const spotlightDocs = new WeakSet()
export function installProximitySpotlight(doc = globalThis.document) {
  if (!doc || spotlightDocs.has(doc)) return
  spotlightDocs.add(doc)
  let pendingEvent = null
  let rafId = null

  const applySpotlight = () => {
    rafId = null
    const event = pendingEvent
    pendingEvent = null
    if (!event || prefersReducedMotion() || doc.body?.dataset.uiStyle === 'editorial') return
    const target = event.target
    const isElement = typeof Element !== 'undefined'
      ? target instanceof Element
      : typeof target?.closest === 'function'
    const card = isElement
      ? target.closest('.doc-card, .dash-stat-card, .aic-card, .notes-paper-row')
      : null
    if (!card) return
    const rect = card.getBoundingClientRect()
    card.style.setProperty('--ui-mx', `${event.clientX - rect.left}px`)
    card.style.setProperty('--ui-my', `${event.clientY - rect.top}px`)
  }

  doc.addEventListener('pointermove', event => {
    if (prefersReducedMotion() || doc.body?.dataset.uiStyle === 'editorial') return
    pendingEvent = event
    if (typeof requestAnimationFrame === 'function') {
      if (rafId !== null) return
      rafId = requestAnimationFrame(applySpotlight)
    } else {
      applySpotlight()
    }
  }, { passive: true })
}

export function syncRangeInputProgress(input) {
  if (!input || input.type !== 'range' || !input.style) return
  const min = Number.isFinite(Number(input.min)) && input.min !== '' ? Number(input.min) : 0
  const max = Number.isFinite(Number(input.max)) && input.max !== '' ? Number(input.max) : 100
  const rawVal = Number(input.value)
  const val = Number.isFinite(rawVal) ? rawVal : min
  const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0
  input.style.setProperty('--range-pct', `${pct}%`)
}

const rangeSyncDocs = new WeakSet()
export function installRangeProgressSync(doc = globalThis.document) {
  if (!doc || rangeSyncDocs.has(doc)) return
  rangeSyncDocs.add(doc)

  const syncAllIn = root => {
    if (!root) return
    if (root.matches?.('input[type="range"]')) syncRangeInputProgress(root)
    root.querySelectorAll?.('input[type="range"]').forEach(syncRangeInputProgress)
  }

  syncAllIn(doc)

  const onRangeEvent = event => {
    const target = event.target
    if (target?.tagName === 'INPUT' && target.type === 'range') {
      syncRangeInputProgress(target)
    }
  }
  doc.addEventListener('input', onRangeEvent, { capture: true, passive: true })
  doc.addEventListener('change', onRangeEvent, { capture: true, passive: true })

  if (typeof MutationObserver === 'function' && doc.body) {
    const observer = new MutationObserver(mutations => {
      for (const mutation of mutations) {
        if (mutation.type === 'attributes') {
          if (mutation.target?.tagName === 'INPUT' && mutation.target.type === 'range') {
            syncRangeInputProgress(mutation.target)
          }
          continue
        }
        for (const node of mutation.addedNodes) {
          if (node.nodeType === 1) syncAllIn(node)
        }
      }
    })
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['value', 'min', 'max'],
    })
  }
}
