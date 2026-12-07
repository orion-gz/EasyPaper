import { readerFeatureEnabled } from './readerPreferenceStore.js'
import { isMinimalTabAllowed } from './minimalUi.js'
// Persist only navigation and reading preferences, never document/chat contents.
export const WORKSPACE_PAGES = ['dashboard', 'library', 'chats', 'notes', 'history', 'graph', 'whiteboard']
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

export function sanitizeReading(value = {}) {
  return {
    page: Math.max(1, Math.floor(Number(value.page) || 1)),
    offset: Math.max(0, Math.min(1, Number(value.offset) || 0)),
    fitWidth: value.fitWidth === true,
    zoom: Math.max(0.5, Math.min(3, Number(value.zoom) || 1.5)),
    panel: ['chat', 'notes', 'annotations'].includes(value.panel) ? value.panel : 'chat',
    panelOpen: value.panelOpen === true,
    navigation: value.navigation === 'thumbnails' ? 'thumbnails' : 'outline',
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
    return kind === 'document' || (kind === 'page' && WORKSPACE_PAGES.includes(target) && !(mode === 'general' && (target === 'graph' || target === 'whiteboard')))
  }
  function reconcileSplit() {
    if (!split) return
    const visibleIds = new Set(api.visibleTabs.map(tab => tab.id))
    const leftVisible = visibleIds.has(split.leftId)
    const rightVisible = visibleIds.has(split.rightId)
    if (!leftVisible || !rightVisible || split.leftId === split.rightId) {
      const focusedId = split.focused === 'right' ? split.rightId : split.leftId
      const otherId = split.focused === 'right' ? split.leftId : split.rightId
      const survivor = visibleIds.has(focusedId) ? focusedId : visibleIds.has(otherId) ? otherId : null
      split = null
      if (survivor) setActiveId(survivor)
      return
    }
    split.ratio = sanitizeSplitRatio(split.ratio)
    if (activeTabId === split.leftId) split.focused = 'left'
    else if (activeTabId === split.rightId) split.focused = 'right'
    else {
      split.focused = split.focused === 'right' ? 'right' : 'left'
      setActiveId(split.focused === 'right' ? split.rightId : split.leftId)
    }
  }
  const api = {
    get tabs() { return tabs },
    get visibleTabs() { return minimal ? tabs.filter(isMinimalTabAllowed) : tabs },
    get split() { return split ? { ...split } : null },
    get splitTabIds() { return split ? [split.leftId, split.rightId] : activeTabId ? [activeTabId] : [] },
    getPaneOf(id) { return !split ? null : split.leftId === id ? 'left' : split.rightId === id ? 'right' : null },
    setMinimal(enabled) {
      minimal = enabled
      if (minimal && !tabs.some(tab => tab.id === 'page:library')) {
        tabs.unshift({ id: 'page:library', kind: 'page', target: 'library', title: 'Library' })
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
            route: typeof tab.route === 'string' && /^#(?:viewer\?|chat\?|compare\?|dashboard|library|chats|notes|history|graph|whiteboard)/.test(tab.route) ? tab.route : undefined,
          }))
          activeTabId = tabs.some(tab => tab.id === saved.activeTabId) ? saved.activeTabId : tabs[0]?.id
          if (saved.split && typeof saved.split === 'object'
            && typeof saved.split.leftId === 'string' && typeof saved.split.rightId === 'string'
            && saved.split.leftId !== saved.split.rightId) {
            split = {
              leftId: saved.split.leftId,
              rightId: saved.split.rightId,
              focused: saved.split.focused === 'right' ? 'right' : 'left',
              ratio: sanitizeSplitRatio(saved.split.ratio),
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
        if (id === split.leftId) split.focused = 'left'
        else if (id === split.rightId) split.focused = 'right'
        else {
          const targetPane = pane === 'left' || pane === 'right' ? pane : split.focused
          if (targetPane === 'left') split.leftId = id
          else split.rightId = id
          split.focused = targetPane
        }
      }
      setActiveId(id)
      tab.status = undefined
      notify()
      return tab
    },
    activateTab(id, { pane } = {}) {
      const tab = tabs.find(item => item.id === id)
      if (!tab || (minimal && !isMinimalTabAllowed(tab))) return null
      if (split) {
        if (id === split.leftId) split.focused = 'left'
        else if (id === split.rightId) split.focused = 'right'
        else {
          const targetPane = pane === 'left' || pane === 'right' ? pane : split.focused
          if (targetPane === 'left') split.leftId = id
          else split.rightId = id
          split.focused = targetPane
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
        if ((side === 'left' && split.leftId === id) || (side === 'right' && split.rightId === id)) {
          split.focused = side
        } else if ((side === 'left' && split.rightId === id) || (side === 'right' && split.leftId === id)) {
          ;[split.leftId, split.rightId] = [split.rightId, split.leftId]
          split.focused = side
        } else {
          if (side === 'left') split.leftId = id
          else split.rightId = id
          split.focused = side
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
        split = side === 'left'
          ? { leftId: id, rightId: companion, focused: 'left', ratio: SPLIT_RATIO_DEFAULT }
          : { leftId: companion, rightId: id, focused: 'right', ratio: SPLIT_RATIO_DEFAULT }
      }
      setActiveId(id)
      for (const tabId of [split.leftId, split.rightId]) {
        const entry = tabs.find(item => item.id === tabId)
        if (entry?.status === 'complete') entry.status = undefined
      }
      notify()
      return { ...split }
    },
    focusPane(side) {
      if (!split || (side !== 'left' && side !== 'right')) return null
      const id = side === 'left' ? split.leftId : split.rightId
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
      ;[split.leftId, split.rightId] = [split.rightId, split.leftId]
      split.focused = split.focused === 'left' ? 'right' : 'left'
      notify()
      return { ...split }
    },
    setSplitRatio(ratio) {
      if (!split) return null
      const next = sanitizeSplitRatio(ratio)
      if (split.ratio === next) return { ...split }
      split.ratio = next
      notify('split-ratio')
      return { ...split }
    },
    closeSplit(keepSide) {
      if (!split) return api.active
      const keepId = keepSide === 'left' ? split.leftId : keepSide === 'right' ? split.rightId : activeTabId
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
      if (remember) {
        closedTabs.push(structuredClone(tabs[index]))
        if (closedTabs.length > 20) closedTabs.shift()
      }
      tabs.splice(index, 1)
      if (split && (split.leftId === id || split.rightId === id)) {
        const survivor = split.leftId === id ? split.rightId : split.leftId
        split = null
        setActiveId(survivor)
      } else if (activeTabId === id) {
        setActiveId((api.visibleTabs[visibleIndex] || api.visibleTabs[visibleIndex - 1])?.id || null)
      }
      if (!tabs.length) { split = null; return api.openTab('page', minimal ? 'library' : 'dashboard') }
      if (minimal && !isMinimalTabAllowed(api.active || {})) { split = null; setActiveId('page:library') }
      notify()
      return api.active
    },
    reorderTabs(id, beforeId) {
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
