import { readerFeatureEnabled } from './readerPreferenceStore.js'
import { isMinimalTabAllowed } from './minimalUi.js'
// Persist only navigation and reading preferences, never document/chat contents.
export const WORKSPACE_PAGES = ['dashboard', 'library', 'chats', 'notes', 'history', 'graph', 'whiteboard']
export const tabKey = (kind, target) => `${kind}:${target}`
export const workspaceStorageKey = (origin, user, mode) =>
  `easypaper_workspace_v1:${encodeURIComponent(origin)}:${encodeURIComponent(user)}:${mode}`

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
  const listeners = new Set()
  function save() {
    try {
      storage.setItem(key, JSON.stringify({ version: 1, activeTabId, readings, tabs: tabs.map(({ id, kind, target, title, reading, route }) => ({ id, kind, target, title, reading, route })) }))
    } catch (error) { onStorageError(error) }
  }
  function notify(change) { save(); for (const listener of listeners) listener(change) }
  function allowed(kind, target) {
    return kind === 'document' || (kind === 'page' && WORKSPACE_PAGES.includes(target) && !(mode === 'general' && (target === 'graph' || target === 'whiteboard')))
  }
  const api = {
    get tabs() { return tabs },
    get visibleTabs() { return minimal ? tabs.filter(isMinimalTabAllowed) : tabs },
    setMinimal(enabled) {
      minimal = enabled
      if (minimal && !tabs.some(tab => tab.id === 'page:library')) {
        tabs.unshift({ id: 'page:library', kind: 'page', target: 'library', title: 'Library' })
      }
      if (minimal && !isMinimalTabAllowed(api.active || {})) activeTabId = 'page:library'
      notify()
    },
    get activeTabId() { return activeTabId },
    get active() { return tabs.find(tab => tab.id === activeTabId) },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    restoreWorkspace() {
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
        }
      } catch { tabs = [] }
      if (!tabs.length) api.openTab('page', minimal ? 'library' : 'dashboard')
      if (minimal) api.setMinimal(true)
      return api.active
    },
    openTab(kind, target, title = target) {
      if (!allowed(kind, target) || (minimal && !isMinimalTabAllowed({ kind, target }))) throw new Error('Unsupported workspace tab')
      const id = tabKey(kind, target)
      for (let i = closedTabs.length - 1; i >= 0; i--) if (closedTabs[i].id === id) closedTabs.splice(i, 1)
      let tab = tabs.find(item => item.id === id)
      if (!tab) {
        tab = { id, kind, target, title, ...(kind === 'document' && readerFeatureEnabled('restoreReading', storage) && readings[target] ? { reading: readings[target] } : {}) }
        tabs.push(tab)
      } else if (title) tab.title = title
      activeTabId = id
      tab.status = undefined
      notify()
      return tab
    },
    activateTab(id) {
      const tab = tabs.find(item => item.id === id)
      if (!tab || (minimal && !isMinimalTabAllowed(tab))) return null
      activeTabId = id
      if (tab.status === 'complete') tab.status = undefined
      notify()
      return tab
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
      if (activeTabId === id) activeTabId = (api.visibleTabs[visibleIndex] || api.visibleTabs[visibleIndex - 1])?.id || null
      if (!tabs.length) return api.openTab('page', minimal ? 'library' : 'dashboard')
      if (minimal && !isMinimalTabAllowed(api.active || {})) activeTabId = 'page:library'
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
