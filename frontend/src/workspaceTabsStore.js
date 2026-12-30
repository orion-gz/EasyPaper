import { readerFeatureEnabled } from './readerPreferenceStore.js'
import { isMinimalTabAllowed } from './minimalUi.js'
// Persist only navigation and reading preferences, never document/chat contents.
export const WORKSPACE_PAGES = ['dashboard', 'library', 'chats', 'notes', 'history', 'graph', 'whiteboard', 'paper2code', 'writing']
export const SPLIT_RATIO_MIN = 0.25
export const SPLIT_RATIO_MAX = 0.75
export const SPLIT_RATIO_DEFAULT = 0.5
export const tabKey = (kind, target) => `${kind}:${target}`
export const workspaceStorageKey = (origin, user, mode) =>
  `easypaper_workspace_v1:${encodeURIComponent(origin)}:${encodeURIComponent(user)}:${mode}`

export function sanitizeSplitRatio(value) {
  const num = Number(value)
  if (!Number.isFinite(num)) return SPLIT_RATIO_DEFAULT
  return Math.round(Math.max(SPLIT_RATIO_MIN, Math.min(SPLIT_RATIO_MAX, num)) * 10000) / 10000
}

export function resolveTabSwitchDirection(prevOrder, nextOrder, prevTabId, nextTabId) {
  if (!prevTabId || !nextTabId || prevTabId === nextTabId || !Array.isArray(prevOrder)) return 0
  const fromIdx = prevOrder.indexOf(prevTabId)
  const toIdxInPrev = prevOrder.indexOf(nextTabId)
  if (fromIdx !== -1 && toIdxInPrev !== -1) {
    return toIdxInPrev > fromIdx ? 1 : -1
  }
  return 0
}

export function sanitizeReading(value = {}) {
  return {
    page: Math.max(1, Math.floor(Number(value.page) || 1)),
    offset: Math.max(0, Math.min(1, Number(value.offset) || 0)),
    fitWidth: value.fitWidth === true,
    zoom: Math.max(0.5, Math.min(3, Number(value.zoom) || 1.5)),
    panel: value.panel === 'annotations' ? 'annotations' : 'notes',
    panelOpen: value.panelOpen === true,
    navigation: ['thumbnails', 'references'].includes(value.navigation) ? value.navigation : 'outline',
    translationCollapsed: value.translationCollapsed === true,
    panelWidth: Math.max(300, Math.min(480, Number(value.panelWidth) || 360)),
  }
}

export function createTabsStore({ storage, key, mode = 'research', minimal = false, splitMode: initialSplitMode = 'groups', onStorageError = () => {} }) {
  let tabs = []
  let readings = {}
  const closedTabs = []
  let activeTabId = null
  let previousActiveTabId = null
  let splitMode = initialSplitMode === 'pairs' ? 'pairs' : 'groups'
  let split = null
  let splitPairs = []
  let activeSplitPairId = null
  let pairSeq = 0
  const listeners = new Set()
  function setActiveId(nextId) {
    if (activeTabId && activeTabId !== nextId) previousActiveTabId = activeTabId
    activeTabId = nextId
  }
  function nextPairId() {
    let candidate
    do {
      pairSeq += 1
      candidate = `pair:${pairSeq}`
    } while (splitPairs.some(pair => pair.id === candidate))
    return candidate
  }
  function clonePair(pair) {
    return {
      id: pair.id,
      leftId: pair.leftId,
      rightId: pair.rightId,
      focused: pair.focused,
      ratio: pair.ratio,
    }
  }
  function visibleSplitPairObjects() {
    const visibleIds = new Set(api.visibleTabs.map(tab => tab.id))
    return splitPairs.filter(pair => visibleIds.has(pair.leftId) && visibleIds.has(pair.rightId))
  }
  function findVisiblePairById(pairId) {
    if (!pairId) return null
    return visibleSplitPairObjects().find(pair => pair.id === pairId) || null
  }
  function findVisiblePairOf(id) {
    for (const pair of visibleSplitPairObjects()) {
      if (pair.leftId === id) return { pair, side: 'left' }
      if (pair.rightId === id) return { pair, side: 'right' }
    }
    return null
  }
  function clearCompleteStatus(...ids) {
    for (const tabId of ids) {
      const entry = tabs.find(item => item.id === tabId)
      if (entry?.status === 'complete') entry.status = undefined
    }
  }
  function save() {
    try {
      storage.setItem(key, JSON.stringify({
        version: 1,
        activeTabId,
        readings,
        ...(split ? { split } : {}),
        ...(splitPairs.length ? { splitPairs } : {}),
        ...(activeSplitPairId ? { activeSplitPairId } : {}),
        tabs: tabs.map(({ id, kind, target, title, reading, route }) => ({ id, kind, target, title, reading, route })),
      }))
    } catch (error) { onStorageError(error) }
  }
  function notify(change) { save(); for (const listener of listeners) listener(change) }
  function allowed(kind, target) {
    return kind === 'document' || (kind === 'page' && WORKSPACE_PAGES.includes(target) && !(mode === 'general' && (target === 'graph' || target === 'whiteboard' || target === 'paper2code' || target === 'writing')))
  }
  function syncTabsOrderFromSplit() {
    if (!split) return
    const byId = new Map(tabs.map(tab => [tab.id, tab]))
    const ordered = []
    const seen = new Set()
    for (const id of [...split.leftIds, ...split.rightIds]) {
      const tab = byId.get(id)
      if (tab && !seen.has(id)) {
        seen.add(id)
        ordered.push(tab)
      }
    }
    for (const tab of tabs) {
      if (!seen.has(tab.id)) ordered.push(tab)
    }
    tabs = ordered
  }
  function groupList(side) {
    return side === 'left' ? split.leftIds : split.rightIds
  }
  function setGroupActive(side, id) {
    if (side === 'left') split.leftActiveId = id
    else split.rightActiveId = id
  }
  function getGroupActive(side) {
    return side === 'left' ? split.leftActiveId : split.rightActiveId
  }
  function reconcileSplit() {
    if (!split) return
    const allIds = new Set(tabs.map(tab => tab.id))
    const seen = new Set()
    const clean = list => (Array.isArray(list) ? list : []).filter(id => {
      if (typeof id !== 'string' || !allIds.has(id) || seen.has(id)) return false
      seen.add(id)
      return true
    })
    split.leftIds = clean(split.leftIds)
    split.rightIds = clean(split.rightIds)
    const targetForOrphans = split.focused === 'right' ? split.rightIds : split.leftIds
    for (const tab of tabs) {
      if (!seen.has(tab.id)) targetForOrphans.push(tab.id)
    }
    const visibleIds = new Set(api.visibleTabs.map(tab => tab.id))
    const leftVisible = split.leftIds.filter(id => visibleIds.has(id))
    const rightVisible = split.rightIds.filter(id => visibleIds.has(id))
    if (!leftVisible.length || !rightVisible.length) {
      const focusedActive = split.focused === 'right' ? split.rightActiveId : split.leftActiveId
      const otherActive = split.focused === 'right' ? split.leftActiveId : split.rightActiveId
      const survivor = visibleIds.has(focusedActive)
        ? focusedActive
        : visibleIds.has(otherActive)
          ? otherActive
          : (leftVisible[0] || rightVisible[0] || null)
      syncTabsOrderFromSplit()
      split = null
      if (survivor) setActiveId(survivor)
      return
    }
    if (!leftVisible.includes(split.leftActiveId)) split.leftActiveId = leftVisible[0]
    if (!rightVisible.includes(split.rightActiveId)) split.rightActiveId = rightVisible[0]
    split.ratio = sanitizeSplitRatio(split.ratio)
    if (activeTabId === split.leftActiveId) split.focused = 'left'
    else if (activeTabId === split.rightActiveId) split.focused = 'right'
    else {
      split.focused = split.focused === 'right' ? 'right' : 'left'
      setActiveId(getGroupActive(split.focused))
    }
    syncTabsOrderFromSplit()
  }
  function reconcileSplitPairs() {
    const allIds = new Set(tabs.map(tab => tab.id))
    const claimedTabs = new Set()
    const seenPairIds = new Set()
    const cleaned = []
    for (const raw of Array.isArray(splitPairs) ? splitPairs : []) {
      if (!raw || typeof raw !== 'object') continue
      const { leftId, rightId } = raw
      if (typeof leftId !== 'string' || typeof rightId !== 'string' || leftId === rightId) continue
      if (!allIds.has(leftId) || !allIds.has(rightId)) continue
      if (claimedTabs.has(leftId) || claimedTabs.has(rightId)) continue
      claimedTabs.add(leftId)
      claimedTabs.add(rightId)
      let id = typeof raw.id === 'string' && raw.id.trim() && !seenPairIds.has(raw.id) ? raw.id : null
      if (!id) {
        pairSeq += 1
        id = `pair:${pairSeq}`
        while (seenPairIds.has(id)) {
          pairSeq += 1
          id = `pair:${pairSeq}`
        }
      } else {
        const match = /^pair:(\d+)$/.exec(id)
        if (match) pairSeq = Math.max(pairSeq, Number(match[1]))
      }
      seenPairIds.add(id)
      cleaned.push({
        id,
        leftId,
        rightId,
        focused: raw.focused === 'right' ? 'right' : 'left',
        ratio: sanitizeSplitRatio(raw.ratio),
      })
    }
    splitPairs = cleaned
    if (splitMode !== 'pairs') {
      activeSplitPairId = null
      return
    }
    let activePair = findVisiblePairById(activeSplitPairId)
    if (!activePair) {
      activeSplitPairId = null
      const owning = findVisiblePairOf(activeTabId)
      if (owning) {
        activePair = owning.pair
        activePair.focused = owning.side
        activeSplitPairId = activePair.id
      }
    }
    if (activePair) {
      if (activeTabId === activePair.leftId) activePair.focused = 'left'
      else if (activeTabId === activePair.rightId) activePair.focused = 'right'
      else setActiveId(activePair.focused === 'right' ? activePair.rightId : activePair.leftId)
    }
  }
  function createOrUpdatePairInternal(leftId, rightId, { focused = 'right', ratio, activate = true } = {}) {
    if (leftId === rightId) return null
    const visibleIds = new Set(api.visibleTabs.map(tab => tab.id))
    if (!visibleIds.has(leftId) || !visibleIds.has(rightId)) return null
    const normalizedFocus = focused === 'left' ? 'left' : 'right'
    const existing = splitPairs.find(pair =>
      (pair.leftId === leftId && pair.rightId === rightId)
      || (pair.leftId === rightId && pair.rightId === leftId),
    )
    let pair
    if (existing) {
      existing.leftId = leftId
      existing.rightId = rightId
      existing.focused = normalizedFocus
      if (ratio !== undefined) existing.ratio = sanitizeSplitRatio(ratio)
      pair = existing
    } else {
      splitPairs = splitPairs.filter(item =>
        item.leftId !== leftId && item.rightId !== leftId
        && item.leftId !== rightId && item.rightId !== rightId,
      )
      pair = {
        id: nextPairId(),
        leftId,
        rightId,
        focused: normalizedFocus,
        ratio: sanitizeSplitRatio(ratio ?? SPLIT_RATIO_DEFAULT),
      }
      splitPairs.push(pair)
    }
    if (activate) {
      activeSplitPairId = pair.id
      setActiveId(normalizedFocus === 'left' ? pair.leftId : pair.rightId)
      clearCompleteStatus(pair.leftId, pair.rightId)
    } else if (activeSplitPairId && !splitPairs.some(item => item.id === activeSplitPairId)) {
      activeSplitPairId = null
    }
    return pair
  }
  function resolveCompanionFor(id, visible) {
    if (activeTabId && activeTabId !== id && visible.some(item => item.id === activeTabId)) return activeTabId
    if (previousActiveTabId && previousActiveTabId !== id && visible.some(item => item.id === previousActiveTabId)) return previousActiveTabId
    const index = visible.findIndex(item => item.id === id)
    return (visible[index - 1] || visible[index + 1])?.id || null
  }
  const api = {
    get tabs() { return tabs },
    get visibleTabs() { return minimal ? tabs.filter(isMinimalTabAllowed) : tabs },
    get splitMode() { return splitMode },
    get split() {
      if (!split) return null
      return {
        leftIds: [...split.leftIds],
        rightIds: [...split.rightIds],
        leftActiveId: split.leftActiveId,
        rightActiveId: split.rightActiveId,
        leftId: split.leftActiveId,
        rightId: split.rightActiveId,
        focused: split.focused,
        ratio: split.ratio,
      }
    },
    get splitPairs() { return visibleSplitPairObjects().map(clonePair) },
    get activeSplitPairId() {
      if (splitMode !== 'pairs') return null
      return findVisiblePairById(activeSplitPairId)?.id || null
    },
    get activeSplitPair() {
      if (splitMode !== 'pairs') return null
      const pair = findVisiblePairById(activeSplitPairId)
      return pair ? clonePair(pair) : null
    },
    get activeViewSplit() {
      if (splitMode === 'pairs') {
        const pair = findVisiblePairById(activeSplitPairId)
        if (!pair) return null
        return {
          mode: 'pairs',
          leftId: pair.leftId,
          rightId: pair.rightId,
          focused: pair.focused,
          ratio: pair.ratio,
          pairId: pair.id,
        }
      }
      if (!split) return null
      return {
        mode: 'groups',
        leftId: split.leftActiveId,
        rightId: split.rightActiveId,
        focused: split.focused,
        ratio: split.ratio,
        pairId: null,
      }
    },
    get splitTabIds() {
      const viewSplit = api.activeViewSplit
      return viewSplit ? [viewSplit.leftId, viewSplit.rightId] : activeTabId ? [activeTabId] : []
    },
    getGroupTabs(side) {
      if (!split) return side === 'left' ? api.visibleTabs : []
      const ids = side === 'left' ? split.leftIds : side === 'right' ? split.rightIds : []
      const byId = new Map(api.visibleTabs.map(tab => [tab.id, tab]))
      return ids.map(id => byId.get(id)).filter(Boolean)
    },
    getGroupOf(id) {
      if (!split) return null
      if (split.leftIds.includes(id)) return 'left'
      if (split.rightIds.includes(id)) return 'right'
      return null
    },
    getPairOf(id) {
      const found = findVisiblePairOf(id)
      return found ? { pair: clonePair(found.pair), side: found.side } : null
    },
    getPaneOf(id) {
      const viewSplit = api.activeViewSplit
      return !viewSplit ? null : viewSplit.leftId === id ? 'left' : viewSplit.rightId === id ? 'right' : null
    },
    setSplitMode(nextMode) {
      const normalized = nextMode === 'pairs' ? 'pairs' : 'groups'
      if (splitMode === normalized) return splitMode
      if (normalized === 'pairs') {
        splitMode = 'pairs'
        if (split) {
          const { leftActiveId, rightActiveId, focused, ratio } = split
          syncTabsOrderFromSplit()
          split = null
          createOrUpdatePairInternal(leftActiveId, rightActiveId, { focused, ratio, activate: true })
        } else {
          activeSplitPairId = null
          if (activeTabId) {
            splitPairs = splitPairs.filter(pair => pair.leftId !== activeTabId && pair.rightId !== activeTabId)
          }
        }
        reconcileSplitPairs()
      } else {
        const activePair = findVisiblePairById(activeSplitPairId)
        splitMode = 'groups'
        activeSplitPairId = null
        if (activePair) {
          splitPairs = splitPairs.filter(pair => pair.id !== activePair.id)
          const remainingIds = tabs.map(item => item.id).filter(itemId => itemId !== activePair.rightId)
          split = {
            leftIds: remainingIds,
            rightIds: [activePair.rightId],
            leftActiveId: activePair.leftId,
            rightActiveId: activePair.rightId,
            focused: activePair.focused,
            ratio: activePair.ratio,
          }
          setActiveId(activePair.focused === 'right' ? activePair.rightId : activePair.leftId)
          reconcileSplit()
        } else {
          split = null
        }
      }
      notify()
      return splitMode
    },
    setMinimal(enabled) {
      minimal = enabled
      if (minimal && !tabs.some(tab => tab.id === 'page:library')) {
        tabs.unshift({ id: 'page:library', kind: 'page', target: 'library', title: 'Library' })
        if (split) split.leftIds.unshift('page:library')
      }
      reconcileSplit()
      reconcileSplitPairs()
      if (minimal && !isMinimalTabAllowed(api.active || {})) {
        if (splitMode === 'pairs') activeSplitPairId = null
        setActiveId('page:library')
        reconcileSplitPairs()
      }
      notify()
    },
    get activeTabId() { return activeTabId },
    get active() { return tabs.find(tab => tab.id === activeTabId) },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    restoreWorkspace() {
      split = null
      splitPairs = []
      activeSplitPairId = null
      pairSeq = 0
      previousActiveTabId = null
      try {
        const saved = JSON.parse(storage.getItem(key))
        if (saved?.version === 1 && Array.isArray(saved.tabs)) {
          readings = Object.fromEntries(Object.entries(saved.readings || {}).filter(([id, value]) => id && value && typeof value === 'object').map(([id, value]) => [id, sanitizeReading(value)]))
          const seen = new Set()
          tabs = saved.tabs.filter(tab => {
            if (!tab || typeof tab.target !== 'string' || !tab.target || !allowed(tab.kind, tab.target)) return false
            const id = tabKey(tab.kind, tab.target)
            if (seen.has(id)) return false
            seen.add(id)
            return true
          }).map(tab => ({ id: tabKey(tab.kind, tab.target), kind: tab.kind, target: tab.target,
            title: typeof tab.title === 'string' ? tab.title : tab.target,
            reading: tab.kind === 'document' ? sanitizeReading(tab.reading) : undefined,
            route: typeof tab.route === 'string' && /^#(?:viewer\?|chat\?|dashboard|library|chats|notes|history|graph|whiteboard|(?:paper2code|writing)(?:\?|$))/.test(tab.route) ? tab.route : undefined,
          }))
          activeTabId = tabs.some(tab => tab.id === saved.activeTabId) ? saved.activeTabId : tabs[0]?.id
          if (Array.isArray(saved.splitPairs)) splitPairs = saved.splitPairs
          if (typeof saved.activeSplitPairId === 'string') activeSplitPairId = saved.activeSplitPairId
          if (saved.split && typeof saved.split === 'object') {
            if (Array.isArray(saved.split.leftIds) && Array.isArray(saved.split.rightIds)) {
              split = {
                leftIds: [...saved.split.leftIds],
                rightIds: [...saved.split.rightIds],
                leftActiveId: typeof saved.split.leftActiveId === 'string' ? saved.split.leftActiveId : saved.split.leftIds[0],
                rightActiveId: typeof saved.split.rightActiveId === 'string' ? saved.split.rightActiveId : saved.split.rightIds[0],
                focused: saved.split.focused === 'right' ? 'right' : 'left',
                ratio: sanitizeSplitRatio(saved.split.ratio),
              }
            } else if (typeof saved.split.leftId === 'string' && typeof saved.split.rightId === 'string'
              && saved.split.leftId !== saved.split.rightId
              && tabs.some(tab => tab.id === saved.split.leftId)
              && tabs.some(tab => tab.id === saved.split.rightId)) {
              // Migrate legacy split snapshot ({ leftId, rightId }) into tab groups.
              split = {
                leftIds: tabs.map(tab => tab.id).filter(id => id !== saved.split.rightId),
                rightIds: [saved.split.rightId],
                leftActiveId: saved.split.leftId,
                rightActiveId: saved.split.rightId,
                focused: saved.split.focused === 'right' ? 'right' : 'left',
                ratio: sanitizeSplitRatio(saved.split.ratio),
              }
            }
          }
        }
      } catch { tabs = []; split = null; splitPairs = []; activeSplitPairId = null }
      if (!tabs.length) api.openTab('page', minimal ? 'library' : 'dashboard')
      if (split) reconcileSplit()
      if (splitMode === 'pairs' && split) {
        const { leftActiveId, rightActiveId, focused, ratio } = split
        split = null
        reconcileSplitPairs()
        createOrUpdatePairInternal(leftActiveId, rightActiveId, { focused, ratio, activate: true })
      }
      if (minimal) api.setMinimal(true)
      else {
        reconcileSplit()
        reconcileSplitPairs()
      }
      return api.active
    },
    ensureTab(kind, target, title = target) {
      if (!allowed(kind, target) || (minimal && !isMinimalTabAllowed({ kind, target }))) throw new Error('Unsupported workspace tab')
      const id = tabKey(kind, target)
      for (let i = closedTabs.length - 1; i >= 0; i--) if (closedTabs[i].id === id) closedTabs.splice(i, 1)
      let tab = tabs.find(item => item.id === id)
      if (!tab) {
        tab = { id, kind, target, title, ...(kind === 'document' && readerFeatureEnabled('restoreReading', storage) && readings[target] ? { reading: readings[target] } : {}) }
        tabs.push(tab)
        if (split) {
          groupList(split.focused).push(id)
          syncTabsOrderFromSplit()
        }
        notify()
      } else if (title && tab.title !== title) {
        tab.title = title
        notify()
      }
      return tab
    },
    openTab(kind, target, title = target, { pane } = {}) {
      if (!allowed(kind, target) || (minimal && !isMinimalTabAllowed({ kind, target }))) throw new Error('Unsupported workspace tab')
      const id = tabKey(kind, target)
      for (let i = closedTabs.length - 1; i >= 0; i--) if (closedTabs[i].id === id) closedTabs.splice(i, 1)
      let tab = tabs.find(item => item.id === id)
      if (!tab) {
        tab = { id, kind, target, title, ...(kind === 'document' && readerFeatureEnabled('restoreReading', storage) && readings[target] ? { reading: readings[target] } : {}) }
        tabs.push(tab)
      } else if (title) tab.title = title
      if (splitMode === 'pairs') {
        const owning = findVisiblePairOf(id)
        if (owning) {
          owning.pair.focused = owning.side
          activeSplitPairId = owning.pair.id
          clearCompleteStatus(owning.pair.leftId, owning.pair.rightId)
        } else {
          activeSplitPairId = null
        }
      } else if (split) {
        const existingGroup = api.getGroupOf(id)
        if (existingGroup) {
          setGroupActive(existingGroup, id)
          split.focused = existingGroup
        } else {
          const targetPane = pane === 'left' || pane === 'right' ? pane : split.focused
          groupList(targetPane).push(id)
          setGroupActive(targetPane, id)
          split.focused = targetPane
          syncTabsOrderFromSplit()
        }
      }
      setActiveId(id)
      tab.status = undefined
      notify()
      return tab
    },
    activateTab(id) {
      const tab = tabs.find(item => item.id === id)
      if (!tab || (minimal && !isMinimalTabAllowed(tab))) return null
      if (splitMode === 'pairs') {
        const owning = findVisiblePairOf(id)
        if (owning) {
          owning.pair.focused = owning.side
          activeSplitPairId = owning.pair.id
          clearCompleteStatus(owning.pair.leftId, owning.pair.rightId)
        } else {
          activeSplitPairId = null
        }
      } else if (split) {
        const group = api.getGroupOf(id)
        if (group) {
          setGroupActive(group, id)
          split.focused = group
        }
      }
      setActiveId(id)
      if (tab.status === 'complete') tab.status = undefined
      notify()
      return tab
    },
    pairTabs(leftId, rightId, { focused = 'right', ratio, activate = true } = {}) {
      const pair = createOrUpdatePairInternal(leftId, rightId, { focused, ratio, activate })
      if (!pair) return null
      notify()
      return clonePair(pair)
    },
    replacePairSlot(pairId, side, sourceId, { activate = true } = {}) {
      if (side !== 'left' && side !== 'right') return null
      const pair = findVisiblePairById(pairId)
      const visibleIds = new Set(api.visibleTabs.map(tab => tab.id))
      if (!pair || !visibleIds.has(sourceId)) return null
      if (pair.leftId === sourceId || pair.rightId === sourceId) {
        const currentSide = pair.leftId === sourceId ? 'left' : 'right'
        if (currentSide !== side) {
          ;[pair.leftId, pair.rightId] = [pair.rightId, pair.leftId]
        }
        pair.focused = side
      } else {
        splitPairs = splitPairs.filter(item =>
          item.id === pair.id || (item.leftId !== sourceId && item.rightId !== sourceId),
        )
        if (side === 'left') pair.leftId = sourceId
        else pair.rightId = sourceId
        pair.focused = side
      }
      if (activate) {
        activeSplitPairId = pair.id
        setActiveId(side === 'left' ? pair.leftId : pair.rightId)
        clearCompleteStatus(pair.leftId, pair.rightId)
      }
      notify()
      return clonePair(pair)
    },
    unsplitPair(pairId, { keepTabId } = {}) {
      const index = splitPairs.findIndex(item => item.id === pairId)
      if (index < 0) return api.active
      const [removed] = splitPairs.splice(index, 1)
      if (activeSplitPairId === removed.id) {
        activeSplitPairId = null
        const targetKeep = keepTabId === removed.leftId || keepTabId === removed.rightId
          ? keepTabId
          : (activeTabId === removed.leftId || activeTabId === removed.rightId)
            ? activeTabId
            : (removed.focused === 'right' ? removed.rightId : removed.leftId)
        if (targetKeep) setActiveId(targetKeep)
      }
      notify()
      return api.active
    },
    splitTab(id, side, { companionId, targetPairId } = {}) {
      if (side !== 'left' && side !== 'right') return null
      const visible = api.visibleTabs
      const tab = visible.find(item => item.id === id)
      if (!tab || visible.length < 2) return null
      if (splitMode === 'pairs') {
        if (targetPairId) {
          return api.replacePairSlot(targetPairId, side, id, { activate: true })
        }
        if (companionId) {
          if (companionId === id || !visible.some(item => item.id === companionId)) return null
          return api.pairTabs(
            side === 'left' ? id : companionId,
            side === 'left' ? companionId : id,
            { focused: side, activate: true },
          )
        }
        const activePair = findVisiblePairById(activeSplitPairId)
        if (activePair) {
          return api.replacePairSlot(activePair.id, side, id, { activate: true })
        }
        const companion = resolveCompanionFor(id, visible)
        if (!companion) return null
        return api.pairTabs(
          side === 'left' ? id : companion,
          side === 'left' ? companion : id,
          { focused: side, activate: true },
        )
      }
      if (split) {
        const sourceSide = api.getGroupOf(id)
        if (!sourceSide) return null
        if (sourceSide === side) {
          setGroupActive(side, id)
          split.focused = side
        } else {
          const sourceVisible = api.getGroupTabs(sourceSide)
          if (sourceVisible.length <= 1) {
            ;[split.leftIds, split.rightIds] = [split.rightIds, split.leftIds]
            ;[split.leftActiveId, split.rightActiveId] = [split.rightActiveId, split.leftActiveId]
            split.focused = side
          } else {
            const prevIdx = sourceVisible.findIndex(item => item.id === id)
            const sourceList = groupList(sourceSide)
            const targetList = groupList(side)
            const removeAt = sourceList.indexOf(id)
            if (removeAt >= 0) sourceList.splice(removeAt, 1)
            targetList.push(id)
            if (getGroupActive(sourceSide) === id) {
              const remaining = api.getGroupTabs(sourceSide)
              const nextActive = (remaining[prevIdx] || remaining[prevIdx - 1] || remaining[0]).id
              setGroupActive(sourceSide, nextActive)
            }
            setGroupActive(side, id)
            split.focused = side
          }
          syncTabsOrderFromSplit()
        }
      } else {
        let companion = null
        if (companionId && companionId !== id && visible.some(item => item.id === companionId)) companion = companionId
        else companion = resolveCompanionFor(id, visible)
        if (!companion) return null
        const remainingIds = tabs.map(item => item.id).filter(itemId => itemId !== id)
        split = side === 'left'
          ? { leftIds: [id], rightIds: remainingIds, leftActiveId: id, rightActiveId: companion, focused: 'left', ratio: SPLIT_RATIO_DEFAULT }
          : { leftIds: remainingIds, rightIds: [id], leftActiveId: companion, rightActiveId: id, focused: 'right', ratio: SPLIT_RATIO_DEFAULT }
        syncTabsOrderFromSplit()
      }
      setActiveId(id)
      clearCompleteStatus(split.leftActiveId, split.rightActiveId)
      notify()
      return api.split
    },
    moveTabToGroup(id, targetSide, beforeId) {
      if (!split) { api.reorderTabs(id, beforeId); return }
      if (targetSide !== 'left' && targetSide !== 'right') return
      const sourceSide = api.getGroupOf(id)
      if (!sourceSide) return
      if (sourceSide === targetSide) {
        if (id === beforeId) return
        const list = groupList(targetSide)
        const from = list.indexOf(id)
        if (from < 0) return
        list.splice(from, 1)
        const to = beforeId ? list.indexOf(beforeId) : -1
        list.splice(to < 0 ? list.length : to, 0, id)
        syncTabsOrderFromSplit()
        notify()
        return
      }
      const prevVisibleIdx = api.getGroupTabs(sourceSide).findIndex(item => item.id === id)
      const sourceList = groupList(sourceSide)
      const targetList = groupList(targetSide)
      const from = sourceList.indexOf(id)
      if (from < 0) return
      sourceList.splice(from, 1)
      const to = beforeId ? targetList.indexOf(beforeId) : -1
      targetList.splice(to < 0 ? targetList.length : to, 0, id)
      const remainingSourceVisible = api.getGroupTabs(sourceSide)
      if (!remainingSourceVisible.length) {
        syncTabsOrderFromSplit()
        split = null
        setActiveId(id)
      } else {
        if (getGroupActive(sourceSide) === id) {
          const nextActive = (remainingSourceVisible[prevVisibleIdx] || remainingSourceVisible[prevVisibleIdx - 1] || remainingSourceVisible[0]).id
          setGroupActive(sourceSide, nextActive)
        }
        setGroupActive(targetSide, id)
        split.focused = targetSide
        setActiveId(id)
        syncTabsOrderFromSplit()
      }
      clearCompleteStatus(id)
      notify()
    },
    focusPane(side) {
      if (side !== 'left' && side !== 'right') return null
      if (splitMode === 'pairs') {
        const pair = findVisiblePairById(activeSplitPairId)
        if (!pair) return null
        const id = side === 'left' ? pair.leftId : pair.rightId
        const tab = tabs.find(item => item.id === id)
        if (!tab) return null
        pair.focused = side
        setActiveId(id)
        if (tab.status === 'complete') tab.status = undefined
        notify()
        return tab
      }
      if (!split) return null
      const id = getGroupActive(side)
      const tab = tabs.find(item => item.id === id)
      if (!tab) return null
      split.focused = side
      setActiveId(id)
      if (tab.status === 'complete') tab.status = undefined
      notify()
      return tab
    },
    swapSplit(pairId) {
      if (splitMode === 'pairs') {
        const pair = findVisiblePairById(pairId || activeSplitPairId)
        if (!pair) return null
        ;[pair.leftId, pair.rightId] = [pair.rightId, pair.leftId]
        pair.focused = pair.focused === 'left' ? 'right' : 'left'
        notify()
        return clonePair(pair)
      }
      if (!split) return null
      ;[split.leftIds, split.rightIds] = [split.rightIds, split.leftIds]
      ;[split.leftActiveId, split.rightActiveId] = [split.rightActiveId, split.leftActiveId]
      split.focused = split.focused === 'left' ? 'right' : 'left'
      syncTabsOrderFromSplit()
      notify()
      return api.split
    },
    setSplitRatio(ratio, pairId) {
      if (splitMode === 'pairs') {
        const pair = findVisiblePairById(pairId || activeSplitPairId)
        if (!pair) return null
        const next = sanitizeSplitRatio(ratio)
        if (pair.ratio === next) return clonePair(pair)
        pair.ratio = next
        notify('split-ratio')
        return clonePair(pair)
      }
      if (!split) return null
      const next = sanitizeSplitRatio(ratio)
      if (split.ratio === next) return api.split
      split.ratio = next
      notify('split-ratio')
      return api.split
    },
    closeSplit(keepSide, explicitKeepTabId) {
      if (splitMode === 'pairs') {
        const pair = findVisiblePairById(activeSplitPairId)
        if (!pair) return api.active
        const keepTabId = (explicitKeepTabId === pair.leftId || explicitKeepTabId === pair.rightId)
          ? explicitKeepTabId
          : keepSide === 'left' ? pair.leftId : keepSide === 'right' ? pair.rightId : activeTabId
        return api.unsplitPair(pair.id, { keepTabId })
      }
      if (!split) return api.active
      const hasExplicit = typeof explicitKeepTabId === 'string' && api.visibleTabs.some(tab => tab.id === explicitKeepTabId)
      const keepId = hasExplicit
        ? explicitKeepTabId
        : keepSide === 'left' ? split.leftActiveId : keepSide === 'right' ? split.rightActiveId : activeTabId
      syncTabsOrderFromSplit()
      split = null
      if (keepId) setActiveId(keepId)
      notify()
      return api.active
    },
    get canReopen() { return closedTabs.some(tab => !minimal || isMinimalTabAllowed(tab)) },
    reopenTab() {
      const index = closedTabs.findLastIndex(tab => !minimal || isMinimalTabAllowed(tab))
      if (index < 0) return null
      const [closed] = closedTabs.splice(index, 1)
      const tab = api.openTab(closed.kind, closed.target, closed.title)
      api.update(tab.id, { route: closed.route, ...(closed.reading ? { reading: closed.reading } : {}) })
      return tab
    },
    closeTab(id, { remember = true } = {}) {
      if (minimal && id === 'page:library') return api.active
      const index = tabs.findIndex(tab => tab.id === id)
      if (index < 0) return api.active
      const visibleIndex = api.visibleTabs.findIndex(tab => tab.id === id)
      const sourceSide = split ? api.getGroupOf(id) : null
      const groupVisibleIndex = sourceSide ? api.getGroupTabs(sourceSide).findIndex(tab => tab.id === id) : -1
      const owningPairIndex = splitPairs.findIndex(pair => pair.leftId === id || pair.rightId === id)
      const owningPair = owningPairIndex >= 0 ? splitPairs[owningPairIndex] : null
      if (remember) {
        closedTabs.push(structuredClone(tabs[index]))
        if (closedTabs.length > 20) closedTabs.shift()
      }
      tabs.splice(index, 1)
      if (owningPair) {
        splitPairs.splice(owningPairIndex, 1)
      }
      if (splitMode === 'pairs') {
        if (owningPair && activeSplitPairId === owningPair.id) {
          activeSplitPairId = null
          const survivor = owningPair.leftId === id ? owningPair.rightId : owningPair.leftId
          setActiveId(tabs.some(tab => tab.id === survivor) ? survivor : (api.visibleTabs[visibleIndex] || api.visibleTabs[visibleIndex - 1])?.id || null)
        } else if (activeTabId === id) {
          const nextTab = api.visibleTabs[visibleIndex] || api.visibleTabs[visibleIndex - 1]
          const nextOwning = nextTab ? findVisiblePairOf(nextTab.id) : null
          if (nextOwning) {
            nextOwning.pair.focused = nextOwning.side
            activeSplitPairId = nextOwning.pair.id
          } else {
            activeSplitPairId = null
          }
          setActiveId(nextTab?.id || null)
        }
      } else if (split && sourceSide) {
        const list = groupList(sourceSide)
        const at = list.indexOf(id)
        if (at >= 0) list.splice(at, 1)
        const remaining = api.getGroupTabs(sourceSide)
        if (!remaining.length) {
          const survivor = getGroupActive(sourceSide === 'left' ? 'right' : 'left')
          syncTabsOrderFromSplit()
          split = null
          setActiveId(survivor)
        } else {
          const wasPaneActive = getGroupActive(sourceSide) === id
          if (wasPaneActive) {
            const nextId = (remaining[groupVisibleIndex] || remaining[groupVisibleIndex - 1] || remaining[0]).id
            setGroupActive(sourceSide, nextId)
            if (activeTabId === id) setActiveId(nextId)
          } else if (activeTabId === id) {
            setActiveId(getGroupActive(sourceSide))
          }
          syncTabsOrderFromSplit()
        }
      } else if (activeTabId === id) {
        setActiveId((api.visibleTabs[visibleIndex] || api.visibleTabs[visibleIndex - 1])?.id || null)
      }
      if (!tabs.length) {
        split = null
        splitPairs = []
        activeSplitPairId = null
        return api.openTab('page', minimal ? 'library' : 'dashboard')
      }
      if (minimal && !isMinimalTabAllowed(api.active || {})) {
        split = null
        activeSplitPairId = null
        setActiveId('page:library')
      }
      reconcileSplitPairs()
      notify()
      return api.active
    },
    closeOtherTabs(keepTabId, { keepPair = true, keepStandalonePages = false } = {}) {
      const keepTab = tabs.find(tab => tab.id === keepTabId)
      if (!keepTab || (minimal && !isMinimalTabAllowed(keepTab))) return api.active
      const owning = keepPair && splitMode === 'pairs' ? findVisiblePairOf(keepTabId) : null
      const preservedIds = new Set([keepTabId])
      if (owning) {
        preservedIds.add(owning.pair.leftId)
        preservedIds.add(owning.pair.rightId)
      }
      if (minimal) preservedIds.add('page:library')

      if (keepStandalonePages) {
        const preservedPairId = owning?.pair.id || null
        splitPairs = preservedPairId ? splitPairs.filter(pair => pair.id === preservedPairId) : []
        const kept = []
        for (const tab of tabs) {
          if (preservedIds.has(tab.id) || tab.kind !== 'document') {
            kept.push(tab)
          } else {
            closedTabs.push(structuredClone(tab))
            if (closedTabs.length > 20) closedTabs.shift()
          }
        }
        tabs = kept
        if (owning) {
          owning.pair.focused = owning.side
          activeSplitPairId = owning.pair.id
          clearCompleteStatus(owning.pair.leftId, owning.pair.rightId)
        } else {
          activeSplitPairId = null
          clearCompleteStatus(keepTabId)
        }
        setActiveId(keepTabId)
        reconcileSplitPairs()
        notify()
        return api.active
      }

      const kept = []
      for (const tab of tabs) {
        if (preservedIds.has(tab.id) || (minimal && !isMinimalTabAllowed(tab))) {
          kept.push(tab)
        } else {
          closedTabs.push(structuredClone(tab))
          if (closedTabs.length > 20) closedTabs.shift()
        }
      }
      tabs = kept
      splitPairs = splitPairs.filter(pair => preservedIds.has(pair.leftId) && preservedIds.has(pair.rightId))
      if (split) {
        split.leftIds = split.leftIds.filter(id => preservedIds.has(id))
        split.rightIds = split.rightIds.filter(id => preservedIds.has(id))
        reconcileSplit()
      }
      if (splitMode === 'pairs') {
        if (owning) {
          owning.pair.focused = owning.side
          activeSplitPairId = owning.pair.id
        } else {
          activeSplitPairId = null
        }
      }
      setActiveId(keepTabId)
      clearCompleteStatus(keepTabId)
      reconcileSplitPairs()
      notify()
      return api.active
    },
    reorderTabs(id, beforeId) {
      if (split) {
        const targetSide = beforeId ? api.getGroupOf(beforeId) : api.getGroupOf(id)
        if (targetSide) api.moveTabToGroup(id, targetSide, beforeId)
        return
      }
      let unsplitHappened = false
      if (splitMode === 'pairs') {
        const owning = findVisiblePairOf(id)
        if (owning) {
          splitPairs = splitPairs.filter(pair => pair.id !== owning.pair.id)
          if (activeSplitPairId === owning.pair.id) {
            activeSplitPairId = null
            setActiveId(id)
          }
          unsplitHappened = true
        }
        if (beforeId) {
          const targetOwning = findVisiblePairOf(beforeId)
          if (targetOwning) {
            const leftIdx = tabs.findIndex(item => item.id === targetOwning.pair.leftId)
            const rightIdx = tabs.findIndex(item => item.id === targetOwning.pair.rightId)
            const anchorIdx = Math.min(leftIdx < 0 ? Infinity : leftIdx, rightIdx < 0 ? Infinity : rightIdx)
            if (Number.isFinite(anchorIdx)) beforeId = tabs[anchorIdx].id
          }
        }
      }
      if (id === beforeId) {
        if (unsplitHappened) notify()
        return
      }
      const index = tabs.findIndex(tab => tab.id === id)
      if (index < 0) return
      const [tab] = tabs.splice(index, 1)
      const destination = tabs.findIndex(item => item.id === beforeId)
      tabs.splice(destination < 0 ? tabs.length : destination, 0, tab)
      notify()
    },
    update(id, patch) {
      const tab = tabs.find(item => item.id === id)
      if (!tab) return
      const normalized = { ...patch, ...(patch.reading ? { reading: sanitizeReading(patch.reading) } : {}) }
      const changed = Object.keys(normalized).filter(key => JSON.stringify(tab[key]) !== JSON.stringify(normalized[key]))
      if (!changed.length) return
      if (normalized.reading && readerFeatureEnabled('restoreReading', storage)) readings[tab.target] = normalized.reading
      Object.assign(tab, normalized)
      notify(changed.every(key => key === 'reading') ? 'reading' : 'tabs')
    },
    save,
  }
  return api
}
