import { getMemoLayoutPreferences } from './readerPreferenceStore.js'

export function compareMemoAnchors(a, b, ranges = []) {
  const position = memo => {
    if (Number.isFinite(memo.charStart) && memo.charStart >= 0) return memo.charStart
    const range = ranges.find(item => (item.originalSentenceIdx ?? item.sentenceIdx) === memo.sentenceIdx)
    if (range) return range.charStart
    return memo.sentenceIdx >= 0 ? memo.sentenceIdx : Infinity
  }
  const delta = position(a) - position(b)
  return (Number.isNaN(delta) ? 0 : delta) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id))
}

export function stackMemoCards(items, gap = 12) {
  let top = 0
  return items.map(item => {
    const result = { ...item, top }
    top += item.height + gap
    return result
  })
}

export function computeSharedMemoSpace(entries) {
  let hasAligned = false
  let sidePadding = 0
  let columnGap = 0
  for (const entry of entries) {
    hasAligned = true
    if (entry.sidePadding > sidePadding) sidePadding = entry.sidePadding
    if (entry.columnGap > columnGap) columnGap = entry.columnGap
  }
  return { hasAligned, sidePadding, columnGap }
}

const controllers = new WeakMap()
const containerStates = new WeakMap()

function getContainerState(container) {
  let state = containerStates.get(container)
  if (!state) {
    state = { entries: new Map(), hasAligned: false, sidePadding: 0, columnGap: 0, observer: null }
    containerStates.set(container, state)
  }
  return state
}

function syncContainerMemoSpace(container, anchorWrapper = null) {
  const state = containerStates.get(container)
  if (!state) return
  for (const pair of [...state.entries.keys()]) {
    if (!pair.isConnected || pair.parentElement !== container) state.entries.delete(pair)
  }
  const next = computeSharedMemoSpace(state.entries.values())
  if (next.hasAligned && !state.observer && typeof MutationObserver !== 'undefined') {
    state.observer = new MutationObserver(() => {
      let pruned = false
      for (const pair of [...state.entries.keys()]) {
        if (!pair.isConnected || pair.parentElement !== container) {
          state.entries.delete(pair)
          pruned = true
        }
      }
      if (pruned) syncContainerMemoSpace(container)
    })
    state.observer.observe(container, { childList: true })
  } else if (!next.hasAligned && state.observer) {
    state.observer.disconnect()
    state.observer = null
  }
  if (next.hasAligned === state.hasAligned && next.sidePadding === state.sidePadding && next.columnGap === state.columnGap) return

  const anchor = anchorWrapper?.isConnected && anchorWrapper.offsetWidth
    ? anchorWrapper
    : [...container.querySelectorAll('.page-pair > .pdf-page-wrapper')].find(el => el.offsetWidth) || null
  const canAnchor = Boolean(container.clientWidth && anchor)
  const scale = canAnchor ? container.getBoundingClientRect().width / Math.max(1, container.offsetWidth) || 1 : 1
  const beforeLeft = canAnchor ? anchor.getBoundingClientRect().left : null

  container.classList.toggle('has-aligned-memos', next.hasAligned)
  if (next.sidePadding > 0) container.style.setProperty('--memo-side-padding', `${next.sidePadding}px`)
  else container.style.removeProperty('--memo-side-padding')
  if (next.columnGap > 0) container.style.setProperty('--memo-column-gap', `${next.columnGap}px`)
  else container.style.removeProperty('--memo-column-gap')

  state.hasAligned = next.hasAligned
  state.sidePadding = next.sidePadding
  state.columnGap = next.columnGap

  if (beforeLeft !== null && anchor?.isConnected) {
    const delta = (anchor.getBoundingClientRect().left - beforeLeft) / scale
    if (Math.abs(delta) > 0.5) container.scrollLeft += delta
  }
}

export function releaseMemoAlignment(wrapper, options) {
  controllers.get(wrapper)?.destroy(options)
  controllers.delete(wrapper)
}

function clearMemoAlignmentSpace(pair, container = pair.parentElement) {
  pair.classList.remove('has-aligned-memos')
  for (const name of ['paddingLeft', 'paddingRight', 'paddingBottom', 'columnGap']) pair.style[name] = ''
  const state = container ? containerStates.get(container) : null
  if (state) {
    state.entries.delete(pair)
    syncContainerMemoSpace(container, pair.querySelector('.pdf-page-wrapper'))
  }
}

export function installMemoAlignment(wrapper, memos, ranges, updateConnector) {
  const pair = wrapper.closest('.page-pair')
  if (!pair) {
    releaseMemoAlignment(wrapper)
    return
  }
  const cards = [...wrapper.querySelectorAll('.floating-memo')]
  releaseMemoAlignment(wrapper, { preserveSpace: cards.length > 0 })
  if (!cards.length) {
    clearMemoAlignmentSpace(pair)
    return
  }
  const container = pair.parentElement
  const lanes = {}
  let frame = 0
  const schedule = () => { if (!frame) frame = requestAnimationFrame(layout) }
  memos = cards.map(card => card._memoData || memos.find(memo => memo.id === card.dataset.id)).filter(Boolean)
  const byId = new Map(memos.map(memo => [memo.id, memo]))
  function layout() {
    frame = 0
    if (!wrapper.isConnected) { releaseMemoAlignment(wrapper); return }
    const focused = cards.some(card => card.contains(document.activeElement)) ? document.activeElement : null
    const prefs = getMemoLayoutPreferences()
    const paperHeight = wrapper.querySelector('.pdf-page-inner')?.offsetHeight || wrapper.offsetHeight
    const sentenceRanges = typeof ranges === 'function' ? ranges() : ranges
    const groups = { left: [], right: [] }
    for (const card of cards) {
      const memo = byId.get(card.dataset.id)
      if (memo?.alignment === 'left' || memo?.alignment === 'right') groups[memo.alignment].push(card)
      else if (card.parentElement !== wrapper) wrapper.append(card)
      card.querySelectorAll('[data-memo-align]').forEach(button => {
        button.setAttribute('aria-pressed', String(button.dataset.memoAlign === memo?.alignment))
      })
    }
    const widths = {}
    const heights = {}
    for (const side of ['left', 'right']) {
      const group = groups[side].sort((a, b) => compareMemoAnchors(byId.get(a.dataset.id), byId.get(b.dataset.id), sentenceRanges))
      if (!lanes[side]) {
        const lane = document.createElement('div')
        lane.className = `memo-margin-lane memo-margin-${side}`
        lane.addEventListener('scroll', connectors)
        wrapper.append(lane)
        lanes[side] = lane
      }
      const lane = lanes[side]
      lane.hidden = !group.length
      group.forEach((card, index) => {
        if (lane.children[index] !== card) lane.insertBefore(card, lane.children[index] || null)
      })
      widths[side] = group.length ? Math.max(...group.map(card => card.offsetWidth)) + (prefs.overflow === 'scroll' ? 12 : 0) : 0
      const positions = stackMemoCards(group.map(card => ({ card, height: card.offsetHeight })))
      heights[side] = positions.length ? positions.at(-1).top + positions.at(-1).height : 0
      lane.hidden = !group.length
      lane.style.width = `${widths[side]}px`
      lane.style.height = `${prefs.overflow === 'scroll' ? paperHeight : heights[side]}px`
      lane.classList.toggle('memo-margin-scroll', prefs.overflow === 'scroll')
      for (const { card, top } of positions) {
        card.style.top = `${top}px`
        card.style.left = `${side === 'left' ? widths[side] - card.offsetWidth - (prefs.overflow === 'scroll' ? 12 : 0) : 0}px`
      }
    }
    const free = cards.filter(card => !['left', 'right'].includes(byId.get(card.dataset.id)?.alignment))
    const leftEdge = Math.min(0, ...free.map(card => card.offsetLeft - 16))
    const rightEdge = Math.max(wrapper.offsetWidth, ...free.map(card => card.offsetLeft + card.offsetWidth + 16))
    const translation = pair.querySelector('.trans-page-block')
    const hasTranslation = Boolean(translation && translation.offsetWidth)
    const between = prefs.rightPosition === 'between' && hasTranslation
    const hasAligned = Boolean(widths.left || widths.right)
    pair.classList.toggle('has-aligned-memos', hasAligned)
    // Pad all pages in the scroll container by the widest memo lane so pages with
    // and without aligned memos stay horizontally aligned with each other.
    const sidePadding = Math.max(
      widths.left ? 28 + widths.left + 16 - leftEdge : 0,
      widths.right && !between ? 28 + widths.right + 16 + Math.max(0, rightEdge - wrapper.offsetWidth) : 0,
    )
    const columnGap = widths.right && between
      ? Math.max(40, widths.right + 32 + rightEdge - wrapper.offsetWidth)
      : 0
    pair.style.paddingLeft = pair.style.paddingRight = pair.style.columnGap = ''
    pair.style.paddingBottom = prefs.overflow === 'expand' && hasAligned
      ? `${28 + Math.max(0, heights.left - paperHeight, heights.right - paperHeight)}px` : ''
    const host = pair.parentElement || container
    if (host) {
      const hostState = getContainerState(host)
      if (hasAligned) hostState.entries.set(pair, { sidePadding, columnGap })
      else hostState.entries.delete(pair)
      syncContainerMemoSpace(host, wrapper)
    }
    lanes.left.style.left = `${leftEdge - widths.left - 16}px`
    const scale = wrapper.getBoundingClientRect().width / Math.max(1, wrapper.offsetWidth) || 1
    const transRight = translation && translation.offsetWidth && !between
      ? (translation.getBoundingClientRect().right - wrapper.getBoundingClientRect().left) / scale : wrapper.offsetWidth
    lanes.right.style.left = `${Math.max(rightEdge, transRight) + 16}px`
    if (focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true })
    connectors()
  }
  function connectors() { for (const memo of memos) updateConnector(wrapper, memo) }
  const observer = new ResizeObserver(schedule)
  observer.observe(wrapper)
  const translation = pair.querySelector('.trans-page-block')
  if (translation) observer.observe(translation)
  for (const card of cards) observer.observe(card)
  window.addEventListener('easypaper:reader-preferences', schedule)
  window.addEventListener('storage', schedule)
  window.addEventListener('resize', schedule)
  const lifecycle = new MutationObserver(() => {
    if (!wrapper.isConnected) releaseMemoAlignment(wrapper)
  })
  if (container) lifecycle.observe(container, { childList: true })
  controllers.set(wrapper, { destroy({ preserveSpace = false } = {}) {
    lifecycle.disconnect()
    delete wrapper._scheduleMemoAlignment
    cancelAnimationFrame(frame)
    observer.disconnect()
    window.removeEventListener('easypaper:reader-preferences', schedule)
    window.removeEventListener('storage', schedule)
    window.removeEventListener('resize', schedule)
    for (const lane of Object.values(lanes)) { for (const card of [...lane.children]) wrapper.append(card); lane.remove() }
    // Evicted PDF pages retain their full footprint until their cards remount.
    if (!preserveSpace) clearMemoAlignmentSpace(pair, pair.parentElement || container)
  } })
  wrapper._scheduleMemoAlignment = schedule
  schedule()
  return schedule
}
