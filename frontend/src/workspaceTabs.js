import { installCommandSearch } from './commandSearch.js'
import { isMinimalUi, isMinimalTabAllowed } from './minimalUi.js'
import { createTabsStore, tabKey, WORKSPACE_PAGES, workspaceStorageKey } from './workspaceTabsStore.js'
import { t } from './i18n.js'
import { icon } from './icons.js'
import './styles/workspace-tabs.css'
import { attachDesktopWindow } from './desktopWindow.js'
import { initUiStyleSync, syncDocumentUiStyle } from './themes/uiStyleEngine.js'
import { bindSlidingIndicator } from './interactiveUi.js'

// The legacy reader's DOM IDs and module globals are scoped to one same-origin
// browsing context per document. The host owns navigation, auth and persistence.
export function createWorkspaceTabs(adapter) {
  const $ = id => document.getElementById(id)
  const shell = document.createElement('div')
  shell.id = 'tab-workspace'
  const main = document.createElement('div')
  main.className = 'tab-workspace-main'
  const topnav = document.querySelector('.workspace-topnav')
  const sidebar = $('app-sidebar')
  sidebar.querySelector('[data-page=notes]')?.after(sidebar.querySelector('[data-page=history]'))
  if (window.innerWidth < 1440 && localStorage.getItem('easypaper_sidebar_collapsed') === null) {
    sidebar.classList.add('collapsed')
    document.body.classList.add('sidebar-collapsed')
  }
  const library = $('library-screen')
  const compare = $('compare-screen')
  const outlet = document.createElement('div')
  outlet.id = 'workspace-tab-panel'
  outlet.setAttribute('role', 'tabpanel')
  outlet.tabIndex = -1
  const loading = document.createElement('div')
  loading.className = 'workspace-document-loading'
  loading.setAttribute('role', 'status')
  loading.hidden = true
  const card = document.createElement('div')
  card.className = 'workspace-loading-card'
  const heading = document.createElement('strong')
  heading.textContent = t('navigation:loadProgress.title')
  const filename = document.createElement('div')
  filename.className = 'workspace-loading-filename'
  const info = document.createElement('div')
  info.className = 'workspace-loading-info'
  const loadingText = document.createElement('span')
  const percentage = document.createElement('span')
  const bar = document.createElement('progress')
  bar.max = 100
  bar.setAttribute('aria-label', t('navigation:loadProgress.title'))
  const hint = document.createElement('small')
  hint.textContent = t('navigation:loadProgress.hint')
  info.append(loadingText, percentage)
  card.append(heading, filename, info, bar, hint)
  loading.append(card)
  function renderLoading(record) {
    const progress = record.progress || { stage: 'preparing', percent: 0 }
    filename.textContent = record.frame.title
    const labels = {
      preparing: t('navigation:loadProgress.preparing'),
      metadata: t('navigation:loadProgress.metadata'),
      loading: t('navigation:loadProgress.loading'),
      extracting: progress.total > 0
        ? t('navigation:loadProgress.extractingPages', { current: progress.current || 0, total: progress.total })
        : t('navigation:loadProgress.extracting'),
      rendering: t('navigation:loadProgress.rendering'),
      restoring: t('navigation:loadProgress.restoring'),
    }
    loadingText.textContent = progress.detail || labels[progress.stage]
    percentage.textContent = `${progress.percent}%`
    bar.value = progress.percent
  }
  outlet.append(loading)
  $('workspace-page-title').hidden = true
  const controls = document.createElement('div')
  controls.className = 'workspace-tab-controls'
  const tablist = document.createElement('div')
  tablist.className = 'workspace-tab-list'
  tablist.setAttribute('role', 'tablist')
  tablist.setAttribute('aria-label', t('navigation:tabs.label'))
  controls.append(tablist)
  topnav.prepend(controls)
  shell.append(sidebar, main)
  main.append(topnav, outlet)
  document.body.append(shell)
  outlet.append(library, compare, $('chat-drawer'))
  const tabResize = new ResizeObserver(() => {
    if (!shell.hidden && !dragId) tablist.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  tabResize.observe(tablist)
  shell.hidden = true
  initUiStyleSync(document)
  bindSlidingIndicator(document.getElementById('workspace-mode-switch'))
  bindSlidingIndicator(document.getElementById('workspace-mode-switch-compact'))
  attachDesktopWindow(shell, topnav, controls, tablist)
  document.body.classList.add('has-tab-workspace')

  let store
  let scope
  let generation = 0
  let saveWarningShown = false
  let transition = Promise.resolve()
  let frames = new Map()
  let pageScroll = new Map()
  let initializedPages = new Set()
  const scopes = new Map()
  const allFrames = () => [...scopes.values()].flatMap(value => [...value.frames])
  let visibleId = null
  const commandSearch = installCommandSearch({
    shell, mode: adapter.mode,
    runtime: () => frames.get(visibleId)?.frame.contentWindow?.__easypaperDocument,
    navigate: hash => { location.hash = hash }, toast: adapter.toast,
    actions: {
      upload: adapter.uploadFile, importUrl: adapter.importUrl, theme: adapter.theme,
      sidebar: adapter.toggleSidebar,
      fullscreen: () => document.fullscreenElement ? document.exitFullscreen() : shell.requestFullscreen(),
      canClose: () => Boolean(store?.active) && !(isMinimalUi() && store.activeTabId === 'page:library'),
      closeTab: () => enqueue(() => closeTab(store.activeTabId)),
      canReopen: () => Boolean(store?.canReopen),
      reopenTab: () => enqueue(async () => {
        await leaveCurrent()
        const tab = store.reopenTab()
        if (tab) { visibleId = null; await activate(tab.id, { push: true }) }
      }),
    },
  })
  function syncScale() {
    const scale = Number(document.documentElement.style.zoom) || 1
    shell.style.setProperty('--workspace-ui-scale', scale)
    syncDocumentUiStyle(undefined, document)
    const light = document.body.classList.contains('light-theme')
    const locale = adapter.locale()
    for (const [, record] of allFrames()) {
      const runtime = record.frame.contentWindow?.__easypaperDocument
      runtime?.syncScale(scale)
      if (runtime?.syncAppearance) runtime.syncAppearance(light, locale)
      else record.frame.contentWindow?.__easypaperSyncAppearance?.()
    }
  }
  const scaleObserver = new MutationObserver(syncScale)
  scaleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
  scaleObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme-id'] })
  syncScale()
  const icons = { dashboard: 'home', library: 'bookOpen', chats: 'messageCircle', notes: 'fileText', history: 'clock', graph: 'network', whiteboard: 'whiteboard' }
  function title(tab) { return tab.kind === 'page' ? adapter.pageLabel(tab.target) : tab.title }
  function report(error) { adapter.toast(error?.message || t('navigation:tabs.loadError'), 'error') }
  function enqueue(action) {
    const result = transition.then(action)
    transition = result.catch(report)
    return result
  }
  function snapshotFrames() {
    for (const [id, record] of allFrames()) {
      const runtime = record.frame.contentWindow?.__easypaperDocument
      if (runtime?.ready) record.store.update(id, { reading: runtime.snapshot(), title: runtime.title() })
    }
  }
  let readingRefreshTimer
  function refreshReadingPages() {
    adapter.invalidateReadData?.()
    clearTimeout(readingRefreshTimer)
    readingRefreshTimer = setTimeout(() => {
      if (shell.hidden || !['page:history', 'page:dashboard', 'page:library'].includes(visibleId)) return
      // Reuse navigation's generation guard; a late save must not reopen a page.
      const id = visibleId
      enqueue(() => { if (id === visibleId && !shell.hidden) return activate(id, { push: false }) })
    }, 50)
  }
  document.addEventListener('easypaper:reading-saved', refreshReadingPages)
  function flushFrame(record, runtime, closing = false) {
    // Keep the iframe alive until all saves finish when the tab is closed.
    const pending = Promise.all([record.pendingFlush, runtime.flush(), closing ? runtime.finish?.() : null])
    record.pendingFlush = pending
    const clear = () => { if (record.pendingFlush === pending) record.pendingFlush = null }
    pending.then(() => { clear(); refreshReadingPages() }, error => { clear(); report(error) })
    return pending
  }
  async function leaveCurrent() {
    const record = frames.get(visibleId)
    if (record) {
      const runtime = record.frame.contentWindow?.__easypaperDocument
      if (runtime?.ready) {
        // Leaving a document tab ends this visit; returning starts a new session.
        flushFrame(record, runtime, true)
        store.update(visibleId, { reading: runtime.snapshot(), title: runtime.title() })
        await runtime.setActive(false)
      }
      record.frame.hidden = true
    } else if (visibleId) {
      const page = document.querySelector('.workspace-page.active')
      if (page) pageScroll.set(visibleId, page.scrollTop)
      Promise.resolve(adapter.flushPage()).catch(report)
    }
  }
  let dragId = null
  let dragX = 0
  let dragScrollFrame = null
  let dragScrollTime = 0
  let dropBeforeId
  let dropTarget = null
  function clearDropTarget() {
    dropTarget?.classList.remove('drop-before', 'drop-after')
    dropTarget = null
  }
  function updateDropTarget() {
    clearDropTarget()
    const items = [...tablist.children].filter(item => item.dataset.tabId !== dragId)
    const next = items.find(item => {
      const rect = item.getBoundingClientRect()
      return dragX < rect.left + rect.width / 2
    })
    dropBeforeId = next?.dataset.tabId
    dropTarget = next || items.at(-1)
    dropTarget?.classList.add(next ? 'drop-before' : 'drop-after')
  }
  function scrollWhileDragging(time) {
    // Native drags can throttle frames; keep the speed independent of refresh rate.
    const elapsed = Math.min(time - (dragScrollTime || time - 16), 64)
    dragScrollTime = time
    const rect = tablist.getBoundingClientRect()
    const edge = Math.min(40, rect.width / 4)
    const speed = dragX < rect.left + edge ? -8 : dragX > rect.right - edge ? 8 : 0
    if (speed) {
      tablist.scrollLeft += speed * elapsed / 16
      updateDropTarget()
    }
    dragScrollFrame = requestAnimationFrame(scrollWhileDragging)
  }
  function endDrag() {
    cancelAnimationFrame(dragScrollFrame)
    dragScrollFrame = null
    clearDropTarget()
    tablist.querySelector('.dragging')?.classList.remove('dragging')
    dragId = null
  }
  tablist.addEventListener('dragover', event => {
    if (!dragId) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    dragX = event.clientX
    updateDropTarget()
    if (dragScrollFrame === null) {
      dragScrollTime = 0
      dragScrollFrame = requestAnimationFrame(scrollWhileDragging)
    }
  })
  tablist.addEventListener('dragleave', event => {
    if (tablist.contains(event.relatedTarget)) return
    cancelAnimationFrame(dragScrollFrame)
    dragScrollFrame = null
    clearDropTarget()
  })
  tablist.addEventListener('drop', event => {
    if (!dragId) return
    event.preventDefault()
    dragX = event.clientX
    updateDropTarget()
    const id = dragId
    const beforeId = dropBeforeId
    const positions = new Map([...tablist.children].map(item => [item.dataset.tabId, item.getBoundingClientRect().left]))
    endDrag()
    store.reorderTabs(id, beforeId)
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // DOM rectangles include UI zoom; CSS transforms use unscaled pixels.
      const scale = Number(document.documentElement.style.zoom) || 1
      for (const item of tablist.children) {
        const offset = (positions.get(item.dataset.tabId) - item.getBoundingClientRect().left) / scale
        if (offset) item.animate([{ transform: `translateX(${offset}px)` }, { transform: 'translateX(0)' }], { duration: 180, easing: 'ease-out' })
      }
    }
  })
  let revealedTabId = null
  function render() {
    // Preserve the native drag source when background document status changes.
    if (dragId) {
      if (store.visibleTabs.some(tab => tab.id === dragId)) return
      // A deleted or newly hidden document can no longer be a drag source.
      endDrag()
    }
    const focusedId = tablist.contains(document.activeElement) ? document.activeElement.closest('[data-tab-id]')?.dataset.tabId : null
    tablist.replaceChildren()
    for (const [index, tab] of store.visibleTabs.entries()) {
      const item = document.createElement('div')
      item.className = 'workspace-tab' + (tab.id === store.activeTabId ? ' active' : '')
      item.dataset.tabId = tab.id
      item.draggable = true
      const button = document.createElement('button')
      button.type = 'button'
      button.id = `workspace-tab-${encodeURIComponent(tab.id)}`
      button.setAttribute('role', 'tab')
      if (index < 9) button.setAttribute('aria-keyshortcuts', `Control+${index + 1} Meta+${index + 1}`)
      button.setAttribute('aria-selected', String(tab.id === store.activeTabId))
      button.setAttribute('aria-controls', outlet.id)
      button.tabIndex = tab.id === store.activeTabId ? 0 : -1
      button.title = title(tab)
      button.innerHTML = icon(tab.kind === 'document' ? 'fileText' : icons[tab.target], 16)
      const label = document.createElement('span')
      label.className = 'workspace-tab-title'
      label.textContent = title(tab)
      button.append(label)
      if (tab.status) {
        const status = document.createElement('span')
        status.className = `workspace-tab-status ${tab.status}`
        status.setAttribute('aria-label', { busy: t('navigation:tabs.busy'), complete: t('navigation:tabs.complete'), error: t('navigation:tabs.error') }[tab.status])
        status.innerHTML = icon(tab.status === 'busy' ? 'refreshCw' : tab.status === 'error' ? 'alertTriangle' : 'checkCircle', 12, 'aria-hidden="true"')
        button.append(status)
      }
      button.addEventListener('click', () => enqueue(() => activate(tab.id)))
      const close = document.createElement('button')
      close.type = 'button'
      close.className = 'workspace-tab-close'
      close.textContent = '×'
      close.setAttribute('aria-label', t('navigation:tabs.close', { title: title(tab) }))
      if (tab.id === store.activeTabId) close.setAttribute('aria-keyshortcuts', 'Control+W Meta+W')
      close.addEventListener('click', () => enqueue(() => closeTab(tab.id)))
      item.append(button)
      if (!isMinimalUi() || tab.id !== 'page:library') item.append(close)
      item.addEventListener('dragstart', event => {
        if (event.target.closest('.workspace-tab-close')) { event.preventDefault(); return }
        dragId = tab.id
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/x-easypaper-tab', tab.id)
        item.classList.add('dragging')
      })
      item.addEventListener('dragend', () => { if (dragId) { endDrag(); render() } })
      tablist.append(item)
    }
    if (store.active) outlet.setAttribute('aria-labelledby', `workspace-tab-${encodeURIComponent(store.activeTabId)}`)
    const active = tablist.querySelector('[aria-selected="true"]')
    if (focusedId) tablist.querySelector(`[data-tab-id="${CSS.escape(focusedId)}"] [role="tab"]`)?.focus({ preventScroll: true })
    if (revealedTabId !== store.activeTabId) active?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    revealedTabId = store.activeTabId
    sidebar.querySelectorAll('[data-page]').forEach(button => {
      button.classList.toggle('active', button.dataset.page === (store.active?.kind === 'document' ? 'library' : store.active?.target))
    })
  }
  function writeHistory(tab, push) {
    const hash = tab.route || (tab.kind === 'document' ? `#viewer?id=${encodeURIComponent(tab.target)}` : `#${tab.target}`)
    if (push && location.hash !== hash) history.pushState({ screen: tab.kind === 'document' ? 'viewer' : 'library', page: tab.target, docId: tab.kind === 'document' ? tab.target : undefined }, '', hash)
  }
  function makeFrame(tab) {
    const existing = frames.get(tab.id)
    if (existing) return existing
    const frame = document.createElement('iframe')
    frame.className = 'workspace-document-frame'
    frame.dataset.documentId = tab.target
    frame.title = title(tab)
    frame.hidden = true
    const record = { frame, busy: false, closed: false, status: null, store, ownerFrames: frames }
    frames.set(tab.id, record)
    const url = new URL(location.href)
    url.searchParams.set('documentRuntime', '1')
    url.searchParams.set('workspaceMode', adapter.mode())
    url.hash = tab.route || `#viewer?id=${encodeURIComponent(tab.target)}`
    // Keyboard events inside a document iframe do not bubble to the host.
    frame.addEventListener('load', () => {
      frame.contentDocument?.addEventListener('keydown', event => {
        if (record.closed || record.store !== store || visibleId !== tab.id) return
        commandSearch.handleShortcut(event)
        handleTabShortcut(event)
      })
    })
    frame.src = url.href
    outlet.append(frame)
    return record
  }
  async function activate(id, { push = true, route } = {}) {
    const tab = store.visibleTabs.find(item => item.id === id)
    if (!tab || (isMinimalUi() && !isMinimalTabAllowed(tab))) return
    if (visibleId !== id) await leaveCurrent()
    store.activateTab(id)
    if (isMinimalUi() && tab.kind === 'page') store.update(id, { route: '#library' })
    else if (route) store.update(id, { route })
    const token = ++generation
    visibleId = id
    loading.hidden = true
    library.classList.remove('active')
    compare.classList.remove('active')
    adapter.hideChatDrawer()
    for (const record of frames.values()) record.frame.hidden = true
    if (tab.kind === 'document') {
      const record = makeFrame(tab)
      record.closed = false
      record.frame.hidden = false
      renderLoading(record)
      loading.hidden = Boolean(record.loaded || record.loadFailed || record.gateOpen)
      const runtime = record.frame.contentWindow?.__easypaperDocument
      if (runtime?.ready) {
        // PDF resumption belongs to this document, not the navigation queue.
        runtime.setActive(true).then(async () => {
          if (token !== generation || record.closed) return
          if (route) await runtime.navigate(route)
        }).catch(report)
      }
    } else {
      library.classList.add('active')
      const restored = initializedPages.has(tab.id) && document.getElementById(`page-${tab.target}`)?.dataset.renderedMode === adapter.mode()
      const ownerStore = store
      const ownerPages = initializedPages
      const mode = adapter.mode()
      const isCurrent = () => token === generation && ownerStore === store && !shell.hidden
      // Loading must never occupy the navigation queue. Only the current
      // activation may restore scroll or open a route-specific overlay.
      Promise.resolve(adapter.showPage(tab.target, restored, isCurrent)).then(async () => {
        if (!isCurrent()) return
        ownerPages.add(tab.id)
        const page = document.getElementById(`page-${tab.target}`)
        if (page) {
          page.dataset.renderedMode = mode
          page.scrollTop = pageScroll.get(tab.id) || 0
        }
        if (tab.route?.startsWith('#chat?')) await adapter.openChat(new URLSearchParams(tab.route.split('?')[1]).get('id'), isCurrent)
        if (isCurrent() && tab.route?.startsWith('#compare?')) await adapter.openCompare(tab.route, isCurrent)
      }).catch(error => { if (isCurrent()) report(error) })
    }
    writeHistory(tab, push)
    render()
    if (!dragId) tablist.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  async function closeTab(id, { remember = true } = {}) {
    if (isMinimalUi() && id === 'page:library') return
    const active = store.activeTabId === id
    const record = frames.get(id)
    const runtime = record?.frame.contentWindow?.__easypaperDocument
    if (active) await leaveCurrent()
    if (runtime?.ready) flushFrame(record, runtime, true)
    store.closeTab(id, { remember })
    if (record) {
      record.closed = true
      record.frame.hidden = true
      const release = () => {
        if (record.closed && !record.pendingFlush && !runtime?.busy()) {
          record.frame.remove()
          record.ownerFrames.delete(id)
        }
      }
      if (record.pendingFlush) record.pendingFlush.then(release, release)
      else release()
    }
    if (active) { visibleId = null; await activate(store.activeTabId) }
    render()
    tablist.querySelector('[aria-selected="true"]')?.focus()
  }
  tablist.addEventListener('keydown', event => {
    const item = event.target.closest('[data-tab-id]')
    if (!item) return
    const index = store.visibleTabs.findIndex(tab => tab.id === item.dataset.tabId)
    let next
    if (event.key === 'ArrowRight') next = (index + 1) % store.visibleTabs.length
    if (event.key === 'ArrowLeft') next = (index + store.visibleTabs.length - 1) % store.visibleTabs.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = store.visibleTabs.length - 1
    if (event.key === 'Delete') { event.preventDefault(); enqueue(() => closeTab(item.dataset.tabId)); return }
    if (next !== undefined) {
      event.preventDefault()
      if (event.altKey) {
        if (event.key === 'ArrowLeft' && index === 0 || event.key === 'ArrowRight' && index === store.visibleTabs.length - 1) return
        const destination = event.key === 'ArrowRight' ? index + 2 : next
        store.reorderTabs(item.dataset.tabId, store.visibleTabs[destination]?.id)
        tablist.querySelector(`[data-tab-id="${CSS.escape(item.dataset.tabId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      else enqueue(async () => { await activate(store.visibleTabs[next].id); tablist.querySelector('[aria-selected="true"]')?.focus() })
    }
  })
  function handleTabShortcut(event) {
    if (event.defaultPrevented || event.isComposing
      || event.ctrlKey === event.metaKey || event.altKey || shell.hidden || !store?.tabs.length) return
    const sourceDocument = event.target?.ownerDocument || document
    const modalSelector = '.modal-overlay:not(.hidden), dialog[open]'
    if (document.querySelector(modalSelector) || sourceDocument.querySelector(modalSelector)) return
    const key = event.key.toLowerCase()
    if (!event.shiftKey && key === 'w') {
      event.preventDefault()
      if (!event.repeat) enqueue(() => closeTab(store.activeTabId))
      return
    }
    if (!event.shiftKey && key === 'b') {
      event.preventDefault()
      if (!event.repeat && !isMinimalUi()) adapter.toggleSidebar()
      return
    }
    if (event.shiftKey && key === 'm') {
      event.preventDefault()
      if (!event.repeat) adapter.toggleMode()
      return
    }
    const cycling = event.key === 'Tab'
    const index = !event.shiftKey && /^[1-9]$/.test(event.key) ? Number(event.key) - 1 : -1
    if (!cycling && !store.visibleTabs[index]) return
    event.preventDefault()
    const direction = event.shiftKey ? -1 : 1
    enqueue(async () => {
      if (shell.hidden || !store?.tabs.length) return
      const current = store.visibleTabs.findIndex(tab => tab.id === store.activeTabId)
      const target = store.visibleTabs[cycling ? (current + direction + store.visibleTabs.length) % store.visibleTabs.length : index]
      if (!target) return
      if (target.id !== store.activeTabId) await activate(target.id)
      tablist.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true })
    })
  }
  document.addEventListener('keydown', handleTabShortcut)
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || shell.hidden) return
    const runtime = frames.get(visibleId)?.frame.contentWindow?.__easypaperDocument
    if (runtime?.ready) { event.preventDefault(); runtime.find?.() }
  })
  document.addEventListener('easypaper:locale-changed', () => store && render())
  const appearance = new MutationObserver(() => {
    for (const [, record] of allFrames()) record.frame.contentWindow?.__easypaperDocument?.syncAppearance?.(document.body.classList.contains('light-theme'), adapter.locale())
  })
  appearance.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] })
  document.addEventListener('easypaper:locale-changed', () => {
    for (const [, record] of allFrames()) record.frame.contentWindow?.__easypaperDocument?.syncAppearance?.(document.body.classList.contains('light-theme'), adapter.locale())
  })
  window.addEventListener('pagehide', () => {
    snapshotFrames()
    for (const [, record] of allFrames()) record.frame.contentWindow?.__easypaperDocument?.attention(false)
  })
  window.addEventListener('blur', () => {
    // Focusing an iframe also emits blur on the shell; it is still focused.
    if (!document.hasFocus()) frames.get(visibleId)?.frame.contentWindow?.__easypaperDocument?.attention(false)
  })
  window.addEventListener('focus', () => {
    frames.get(visibleId)?.frame.contentWindow?.__easypaperDocument?.attention(true)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) snapshotFrames()
    const runtime = frames.get(visibleId)?.frame.contentWindow?.__easypaperDocument
    runtime?.attention(!document.hidden)
    runtime?.setActive(!document.hidden)
  })
  // Only trusted child runtimes can publish status or request navigation.
  window.addEventListener('message', event => {
    if (event.origin !== location.origin || event.data?.channel !== 'easypaper-document') return
    const entry = allFrames().find(([, record]) => record.frame.contentWindow === event.source)
    if (!entry) return
    const [id, record] = entry
    const { type, payload } = event.data
    if (type === 'navigate') { api.route(payload, { push: true }); return }
    if (type === 'auth-expired') { adapter.authExpired(); return }
    if (type === 'refresh') {
      enqueue(async () => {
        if (record.closed || record.store !== store || id !== visibleId) return
        const runtime = record.frame.contentWindow?.__easypaperDocument
        if (!runtime?.ready) return
        const context = await runtime.prepareRefresh()
        if (!context) return
        try {
          // Drafts and quotes stay in memory; only reading preferences are persisted.
          record.refreshContext = context
          record.store.update(id, { reading: context.reading })
          record.frame.contentWindow.location.reload()
        } catch (error) {
          record.loaded = true
        if (record.store === store && id === visibleId) loading.hidden = true
        delete record.refreshContext
          runtime.cancelRefresh()
          throw error
        }
      })
      return
    }
    if (type === 'title') {
      record.frame.title = String(payload || '')
      record.store.update(id, { title: record.frame.title })
    }
    if (type === 'gate-modal') {
      record.gateOpen = Boolean(payload?.open)
      if (record.store === store && id === visibleId) {
        loading.hidden = Boolean(record.loaded || record.loadFailed || record.gateOpen)
      }
    }
    if (type === 'load-progress') {
      const stages = ['preparing', 'metadata', 'loading', 'extracting', 'rendering', 'restoring']
      if (stages.includes(payload?.stage) && Number.isFinite(payload.percent)) {
        record.progress = {
          stage: payload.stage,
          percent: Math.max(record.progress?.percent || 0, Math.min(99, Math.round(payload.percent))),
          current: payload.current,
          total: payload.total,
          detail: payload.detail,
        }
        if (record.store === store && id === visibleId) {
          renderLoading(record)
          loading.hidden = Boolean(record.loaded || record.loadFailed || record.gateOpen)
        }
      }
    }
    if (type === 'ready') {
      record.progress = { stage: 'restoring', percent: 95 }
      if (record.store === store && id === visibleId) renderLoading(record)
      const runtime = record.frame.contentWindow.__easypaperDocument
      runtime.syncScale(Number(document.documentElement.style.zoom) || 1)
      const tab = record.store.visibleTabs.find(tab => tab.id === id)
      const refreshContext = record.refreshContext
      runtime.restore(refreshContext?.reading || tab?.reading).then(async () => {
        if (refreshContext) runtime.restoreDraft(refreshContext.draft)
        else await runtime.navigate(tab?.route || '')
        record.loaded = true
        if (record.store === store && id === visibleId) loading.hidden = true
        delete record.refreshContext
        await runtime.setActive(record.store === store && id === visibleId && !document.hidden)
        await runtime.syncAppearance?.(document.body.classList.contains('light-theme'), adapter.locale())
        if (refreshContext && record.store === store && id === visibleId && !document.hidden) {
          record.frame.contentDocument?.getElementById('viewer-refresh-btn')?.focus({ preventScroll: true })
        }
      }).catch(report)
      if (tab) record.store.update(id, { title: runtime.title() })
    }
    if (type === 'snapshot') record.store.update(id, { reading: payload })
    if (type === 'status') {
      if (payload.error) {
        record.loadFailed = true
        if (record.store === store && id === visibleId) loading.hidden = true
      }
      const finished = record.busy && !payload.busy
      record.busy = payload.busy
      const unviewed = record.store !== store || id !== visibleId
      const status = payload.error ? 'error' : payload.busy ? 'busy' : unviewed && (finished || record.status === 'complete') ? 'complete' : undefined
      if (record.status !== status) { record.status = status; record.store.update(id, { status }) }
      if (record.closed && !record.pendingFlush && !payload.busy) { record.frame.remove(); record.ownerFrames.delete(id) }
    }
    if (type === 'unavailable') enqueue(async () => {
      adapter.toast(t('navigation:tabs.unavailable'), 'warning')
      if (record.store === store) await closeTab(id, { remember: false })
      else { record.store.closeTab(id, { remember: false }); record.frame.remove(); record.ownerFrames.delete(id) }
    })
  })
  const api = {
    applyMinimal() {
      return enqueue(async () => {
        ++generation
        for (const value of scopes.values()) {
          value.store.setMinimal(isMinimalUi())
          value.initializedPages.clear()
        }
        if (!store) return
        adapter.hideChatDrawer()
        await activate(store.activeTabId, { push: false })
        const tab = store.active
        history.replaceState({ screen: tab.kind === 'document' ? 'viewer' : 'library' }, '', tab.route || (tab.kind === 'document' ? `#viewer?id=${encodeURIComponent(tab.target)}` : `#${tab.target}`))
      })
    },
    async start(user, mode) {
      const nextScope = workspaceStorageKey(location.origin, user, mode)
      if (scope !== nextScope) {
        endDrag()
        if (store) { await leaveCurrent(); snapshotFrames() }
        for (const record of frames.values()) record.frame.hidden = true
        scope = nextScope
        visibleId = null
        const previous = scopes.get(scope)
        if (previous) {
          ;({ store, frames, initializedPages, pageScroll } = previous)
        } else {
          frames = new Map()
          initializedPages = new Set()
          pageScroll = new Map()
          store = createTabsStore({ storage: localStorage, key: scope, mode, minimal: isMinimalUi(), onStorageError: () => {
            if (!saveWarningShown) { saveWarningShown = true; adapter.toast(t('navigation:tabs.storageError'), 'warning') }
          } })
          store.restoreWorkspace()
          store.subscribe(change => { if (change !== 'reading') render() })
          scopes.set(scope, { store, frames, initializedPages, pageScroll })
        }
      }
      store.setMinimal(isMinimalUi())
      shell.hidden = false
      render()
      const hash = location.hash
      if (hash && hash !== '#') await api.route(hash, { push: false })
      else await enqueue(() => activate(store.activeTabId, { push: true }))
    },
    openPage(page, { pushState = true } = {}) {
      return enqueue(async () => {
        if (isMinimalUi() && page !== 'library') page = 'library'
        if (!WORKSPACE_PAGES.includes(page) || (adapter.mode() === 'general' && (page === 'graph' || page === 'whiteboard'))) page = 'dashboard'
        await leaveCurrent()
        const tab = store.openTab('page', page, adapter.pageLabel(page))
        // Explicit sidebar navigation returns to the page root.
        store.update(tab.id, { route: `#${page}` })
        visibleId = null
        await activate(tab.id, { push: pushState })
      })
    },
    openDocument(doc, push = true, route) {
      return enqueue(async () => {
        // Re-routing the active document does not end its reading session.
        if (visibleId !== tabKey('document', doc.id)) await leaveCurrent()
        const tab = store.openTab('document', doc.id, doc.metadata?.title || doc.filename || doc.id)
        if (route) store.update(tab.id, { route })
        visibleId = null
        await activate(tab.id, { push, route })
      })
    },
    route(hash, { push = false } = {}) {
      if (typeof hash !== 'string' || !hash.startsWith('#')) return Promise.resolve()
      const [path, query] = hash.slice(1).split('?')
      const params = new URLSearchParams(query)
      if (isMinimalUi() && !(path === 'library' || (path === 'viewer' && params.get('id')))) {
        history.replaceState({ screen: 'library', page: 'library' }, '', '#library')
        return api.openPage('library', { pushState: false })
      }
      if (path === 'viewer' && params.get('id')) {
        const id = params.get('id')
        return api.openDocument({ id, filename: store.visibleTabs.find(tab => tab.id === tabKey('document', id))?.title || t('navigation:tabs.loading') }, push, hash)
      }
      if (path === 'chat' || path === 'compare') {
        return enqueue(async () => {
          await leaveCurrent()
          const tab = store.openTab('page', 'chats', adapter.pageLabel('chats'))
          store.update(tab.id, { route: hash })
          visibleId = null
          await activate(tab.id, { push })
        })
      }
      const subview = params.get('subview') || params.get('view') || (path === 'heatmap' ? 'heatmap' : null)
      if (subview) { sessionStorage.setItem('easypaper_graph_subview', subview); initializedPages.delete('page:graph') }
      return api.openPage(path === 'heatmap' ? 'graph' : path, { pushState: push })
    },
    hide() {
      endDrag()
      ++generation
      snapshotFrames()
      for (const [, record] of allFrames()) {
        const runtime = record.frame.contentWindow?.__easypaperDocument
        runtime?.attention(false)
        if (runtime?.ready) {
          // Keep saves alive even when the workspace is being hidden.
          flushFrame(record, runtime, true).then(() => record.frame.remove(), () => record.frame.remove())
          record.frame.hidden = true
        } else record.frame.remove()
      }
      scopes.clear()
      frames.clear()
      shell.hidden = true
      visibleId = null
      scope = null
    },
    invalidate() { initializedPages.clear() },
    get active() { return store?.active },
  }
  return api
}
