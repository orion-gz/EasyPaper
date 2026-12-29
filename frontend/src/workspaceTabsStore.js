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

export function createTabsStore({ storage, key, mode = 'research', minimal = false, onStorageError = () => {} }) {
  let tabs = []
  let readings = {}
  const closedTabs = []
  let activeTabId = null
  let previousActiveTabId = null
  let split = null
  const listeners = new Set()
  function setActiveId(nextId) {
    if (activeTabId && activeTabId !== nextId) previousActiveTabId = activeTabId
    activeTabId = nextId
  }
  function save() {
    try {
      storage.setItem(key, JSON.stringify({
        version: 1,
        activeTabId,
        readings,
        ...(split ? { split } : {}),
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
  const api = {
    get tabs() { return tabs },
    get visibleTabs() { return minimal ? tabs.filter(isMinimalTabAllowed) : tabs },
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
    get splitTabIds() { return split ? [split.leftActiveId, split.rightActiveId] : activeTabId ? [activeTabId] : [] },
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
    getPaneOf(id) { return !split ? null : split.leftActiveId === id ? 'left' : split.rightActiveId === id ? 'right' : null },
    setMinimal(enabled) {
      minimal = enabled
      if (minimal && !tabs.some(tab => tab.id === 'page:library')) {
        tabs.unshift({ id: 'page:library', kind: 'page', target: 'library', title: 'Library' })
        if (split) split.leftIds.unshift('page:library')
      }
      reconcileSplit()
      if (minimal && !isMinimalTabAllowed(api.active || {})) setActiveId('page:library')
      notify()
    },
    get activeTabId() { return activeTabId },
    get active() { return tabs.find(tab => tab.id === activeTabId) },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    restoreWorkspace() {
      split = null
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
      } catch { tabs = []; split = null }
      if (!tabs.length) api.openTab('page', minimal ? 'library' : 'dashboard')
      if (minimal) api.setMinimal(true)
      else reconcileSplit()
      return api.active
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
      if (split) {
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
      if (split) {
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
    splitTab(id, side, { companionId } = {}) {
      if (side !== 'left' && side !== 'right') return null
      const visible = api.visibleTabs
      const tab = visible.find(item => item.id === id)
      if (!tab || visible.length < 2) return null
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
        else if (activeTabId && activeTabId !== id && visible.some(item => item.id === activeTabId)) companion = activeTabId
        else if (previousActiveTabId && previousActiveTabId !== id && visible.some(item => item.id === previousActiveTabId)) companion = previousActiveTabId
        else {
          const index = visible.findIndex(item => item.id === id)
          companion = (visible[index - 1] || visible[index + 1])?.id || null
        }
        if (!companion) return null
        const remainingIds = tabs.map(item => item.id).filter(itemId => itemId !== id)
        split = side === 'left'
          ? { leftIds: [id], rightIds: remainingIds, leftActiveId: id, rightActiveId: companion, focused: 'left', ratio: SPLIT_RATIO_DEFAULT }
          : { leftIds: remainingIds, rightIds: [id], leftActiveId: companion, rightActiveId: id, focused: 'right', ratio: SPLIT_RATIO_DEFAULT }
        syncTabsOrderFromSplit()
      }
      setActiveId(id)
      for (const tabId of [split.leftActiveId, split.rightActiveId]) {
        const entry = tabs.find(item => item.id === tabId)
        if (entry?.status === 'complete') entry.status = undefined
      }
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
      const moved = tabs.find(item => item.id === id)
      if (moved?.status === 'complete') moved.status = undefined
      notify()
    },
    focusPane(side) {
      if (!split || (side !== 'left' && side !== 'right')) return null
      const id = getGroupActive(side)
      const tab = tabs.find(item => item.id === id)
      if (!tab) return null
      split.focused = side
      setActiveId(id)
      if (tab.status === 'complete') tab.status = undefined
      notify()
      return tab
    },
    swapSplit() {
      if (!split) return null
      ;[split.leftIds, split.rightIds] = [split.rightIds, split.leftIds]
      ;[split.leftActiveId, split.rightActiveId] = [split.rightActiveId, split.leftActiveId]
      split.focused = split.focused === 'left' ? 'right' : 'left'
      syncTabsOrderFromSplit()
      notify()
      return api.split
    },
    setSplitRatio(ratio) {
      if (!split) return null
      const next = sanitizeSplitRatio(ratio)
      if (split.ratio === next) return api.split
      split.ratio = next
      notify('split-ratio')
      return api.split
    },
    closeSplit(keepSide) {
      if (!split) return api.active
      const keepId = keepSide === 'left' ? split.leftActiveId : keepSide === 'right' ? split.rightActiveId : activeTabId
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
      if (remember) {
        closedTabs.push(structuredClone(tabs[index]))
        if (closedTabs.length > 20) closedTabs.shift()
      }
      tabs.splice(index, 1)
      if (split && sourceSide) {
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
      if (!tabs.length) { split = null; return api.openTab('page', minimal ? 'library' : 'dashboard') }
      if (minimal && !isMinimalTabAllowed(api.active || {})) { split = null; setActiveId('page:library') }
      notify()
      return api.active
    },
    reorderTabs(id, beforeId) {
      if (split) {
        const targetSide = beforeId ? api.getGroupOf(beforeId) : api.getGroupOf(id)
        if (targetSide) api.moveTabToGroup(id, targetSide, beforeId)
        return
      }
      if (id === beforeId) return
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
