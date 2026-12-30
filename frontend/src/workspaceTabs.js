import { installCommandSearch } from './commandSearch.js'
import { isMinimalUi, isMinimalTabAllowed } from './minimalUi.js'
import {
  createTabsStore,
  resolveTabSwitchDirection,
  sanitizeSplitRatio,
  SPLIT_RATIO_DEFAULT,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  tabKey,
  WORKSPACE_PAGES,
  workspaceStorageKey,
} from './workspaceTabsStore.js'
import { t } from './i18n.js'
import { icon } from './icons.js'
import './styles/workspace-tabs.css'
import { attachDesktopWindow } from './desktopWindow.js'
import { handlePaper2CodeRoute } from './paper2code/paper2codeNav.js'
import { initUiStyleSync, syncDocumentUiStyle } from './themes/uiStyleEngine.js'
import { initUiLayoutSync, syncDocumentUiLayout } from './themes/workspaceLayoutEngine.js'
import { installWorkspaceLayoutChrome } from './workspaceLayoutChrome.js'
import { animateDirectionalReveal, bindSlidingIndicator, flipChildrenMove } from './interactiveUi.js'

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
  const primaryPageOutlet = $('page-outlet')
  const outlet = document.createElement('div')
  outlet.id = 'workspace-tab-panel'
  outlet.setAttribute('role', 'tabpanel')
  outlet.tabIndex = -1

  // Secondary page host enables Page + Page split views without cloning page state.
  const secondaryPageHost = document.createElement('div')
  secondaryPageHost.className = 'workspace-split-page-host'
  secondaryPageHost.hidden = true
  const secondaryLibContainer = document.createElement('div')
  secondaryLibContainer.className = 'library-container'
  const secondaryMain = document.createElement('div')
  secondaryMain.className = 'workspace-main'
  const secondaryPageOutlet = document.createElement('div')
  secondaryPageOutlet.className = 'page-outlet workspace-secondary-page-outlet'
  secondaryMain.append(secondaryPageOutlet)
  secondaryLibContainer.append(secondaryMain)
  secondaryPageHost.append(secondaryLibContainer)
  let movedPageSection = null
  function restoreMovedPage() {
    if (!movedPageSection) return
    movedPageSection.classList.remove('active')
    primaryPageOutlet?.append(movedPageSection)
    movedPageSection = null
  }

  function createLoadingOverlay() {
    const root = document.createElement('div')
    root.className = 'workspace-document-loading'
    root.setAttribute('role', 'status')
    root.hidden = true
    const card = document.createElement('div')
    card.className = 'workspace-loading-card'
    const heading = document.createElement('strong')
    const filename = document.createElement('div')
    filename.className = 'workspace-loading-filename'
    const info = document.createElement('div')
    info.className = 'workspace-loading-info'
    const loadingText = document.createElement('span')
    const percentage = document.createElement('span')
    const bar = document.createElement('progress')
    bar.max = 100
    const hint = document.createElement('small')
    info.append(loadingText, percentage)
    card.append(heading, filename, info, bar, hint)
    root.append(card)
    function render(record) {
      const progress = record.progress || { stage: 'preparing', percent: 0 }
      heading.textContent = t('navigation:loadProgress.title')
      bar.setAttribute('aria-label', t('navigation:loadProgress.title'))
      hint.textContent = t('navigation:loadProgress.hint')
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
    return { root, render }
  }
  const loadingPrimary = createLoadingOverlay()
  const loadingRight = createLoadingOverlay()

  // Split tab bar groups inside the existing 48px topbar (Obsidian / VS Code style).
  $('workspace-page-title').hidden = true
  const controls = document.createElement('div')
  controls.className = 'workspace-tab-controls'
  const tabGroupsEl = document.createElement('div')
  tabGroupsEl.className = 'workspace-tab-groups'

  function createTabGroup(side) {
    const group = document.createElement('div')
    group.className = 'workspace-tab-group'
    group.dataset.splitGroup = side
    if (side === 'right') group.hidden = true
    const list = document.createElement('div')
    list.className = side === 'left' ? 'workspace-tab-list workspace-tab-strip' : 'workspace-tab-strip'
    list.dataset.splitGroup = side
    list.setAttribute('role', 'tablist')
    list.setAttribute('aria-label', side === 'left' ? t('navigation:tabs.label') : t('navigation:tabs.splitRightBadge'))
    const indicatorTrack = document.createElement('span')
    indicatorTrack.className = 'workspace-tab-indicator-track'
    indicatorTrack.setAttribute('aria-hidden', 'true')
    const actions = document.createElement('div')
    actions.className = 'workspace-tab-group-actions'
    actions.hidden = true
    const makeBtn = (action, glyph) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'workspace-split-pane-btn'
      btn.dataset.splitAction = action
      btn.innerHTML = icon(glyph, 13, 'aria-hidden="true"')
      return btn
    }
    const swapBtn = makeBtn('swap', 'arrowLeftRight')
    const expandBtn = makeBtn('expand', 'expand')
    actions.append(swapBtn, expandBtn)
    group.append(list, indicatorTrack, actions)
    const focusGroup = event => {
      if (!store?.split || event.target.closest('.workspace-split-pane-btn, .workspace-tab-close')) return
      if (!event.target.closest('.workspace-tab')) focusSplitPane(side)
    }
    group.addEventListener('pointerdown', focusGroup)
    group.addEventListener('mousedown', focusGroup)
    swapBtn.addEventListener('click', () => enqueue(() => swapSplitPanes()))
    expandBtn.addEventListener('click', () => enqueue(() => exitSplit(side)))
    return { group, list, indicatorTrack, actions, swapBtn, expandBtn }
  }

  const leftGroup = createTabGroup('left')
  const rightGroup = createTabGroup('right')
  const tablist = leftGroup.list
  const tabSplitDivider = document.createElement('div')
  tabSplitDivider.className = 'workspace-tab-split-divider'
  tabSplitDivider.hidden = true
  tabSplitDivider.setAttribute('aria-hidden', 'true')

  tabGroupsEl.append(leftGroup.group, tabSplitDivider, rightGroup.group)
  controls.append(tabGroupsEl)
  const mobileNavBtn = document.createElement('button')
  mobileNavBtn.type = 'button'
  mobileNavBtn.id = 'mobile-sidebar-toggle'
  mobileNavBtn.className = 'mobile-sidebar-toggle'
  mobileNavBtn.setAttribute('aria-label', sidebar.querySelector('#sidebar-toggle-btn')?.getAttribute('title') || t('navigation:tabs.label'))
  mobileNavBtn.innerHTML = icon('panelLeft', 16, 'aria-hidden="true"')
  mobileNavBtn.addEventListener('click', () => document.body.classList.toggle('mobile-nav-open'))
  sidebar.addEventListener('click', event => {
    if (event.target.closest('.sidebar-nav-item, #sidebar-toggle-btn')) document.body.classList.remove('mobile-nav-open')
  })
  topnav.prepend(mobileNavBtn, controls)

  // Draggable & keyboard-accessible vertical resizer between split panes.
  const resizer = document.createElement('div')
  resizer.className = 'workspace-split-resizer'
  resizer.setAttribute('role', 'separator')
  resizer.setAttribute('aria-orientation', 'vertical')
  resizer.setAttribute('aria-valuemin', String(Math.round(SPLIT_RATIO_MIN * 100)))
  resizer.setAttribute('aria-valuemax', String(Math.round(SPLIT_RATIO_MAX * 100)))
  resizer.setAttribute('aria-valuenow', String(Math.round(SPLIT_RATIO_DEFAULT * 100)))
  resizer.tabIndex = 0
  resizer.hidden = true
  const resizerHandle = document.createElement('span')
  resizerHandle.className = 'workspace-split-resizer-handle'
  resizerHandle.setAttribute('aria-hidden', 'true')
  resizer.append(resizerHandle)

  function applySplitRatioVisual(ratio) {
    const clamped = sanitizeSplitRatio(ratio)
    shell.style.setProperty('--split-ratio', String(clamped))
    resizer.setAttribute('aria-valuenow', String(Math.round(clamped * 100)))
    return clamped
  }
  let resizing = false
  let activeResizePointer = null
  let activeResizeEl = null
  let pendingRatio = SPLIT_RATIO_DEFAULT
  function startSplitResize(sourceEl, pointerId = null) {
    if (resizing || !store?.split) return
    resizing = true
    activeResizePointer = pointerId
    activeResizeEl = sourceEl
    pendingRatio = store.split.ratio
    if (pointerId !== null) sourceEl.setPointerCapture?.(pointerId)
    resizer.classList.add('dragging')
    tabSplitDivider.classList.add('dragging')
    outlet.classList.add('is-resizing-split')
  }
  function moveSplitResize(clientX) {
    if (!resizing || !store?.split) return
    const rect = outlet.getBoundingClientRect()
    if (!rect.width) return
    pendingRatio = applySplitRatioVisual((clientX - rect.left) / rect.width)
  }
  function finishSplitResize() {
    if (!resizing) return
    const pid = activeResizePointer
    const sourceEl = activeResizeEl
    resizing = false
    activeResizePointer = null
    activeResizeEl = null
    if (pid !== null && sourceEl?.hasPointerCapture?.(pid)) sourceEl.releasePointerCapture(pid)
    resizer.classList.remove('dragging')
    tabSplitDivider.classList.remove('dragging')
    outlet.classList.remove('is-resizing-split')
    store?.setSplitRatio(pendingRatio)
  }
  for (const dividerEl of [resizer, tabSplitDivider]) {
    dividerEl.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !store?.split) return
      event.preventDefault()
      startSplitResize(dividerEl, event.pointerId)
    })
    dividerEl.addEventListener('mousedown', event => {
      if (event.button !== 0 || !store?.split || resizing) return
      event.preventDefault()
      startSplitResize(dividerEl, null)
    })
    dividerEl.addEventListener('dblclick', () => {
      if (!store?.split) return
      const next = applySplitRatioVisual(SPLIT_RATIO_DEFAULT)
      store.setSplitRatio(next)
    })
  }
  window.addEventListener('pointermove', event => {
    if (resizing && activeResizePointer === event.pointerId) moveSplitResize(event.clientX)
  })
  window.addEventListener('mousemove', event => {
    if (resizing && activeResizePointer === null) moveSplitResize(event.clientX)
  })
  window.addEventListener('pointerup', event => {
    if (resizing && activeResizePointer === event.pointerId) finishSplitResize()
  })
  window.addEventListener('pointercancel', event => {
    if (resizing && activeResizePointer === event.pointerId) finishSplitResize()
  })
  window.addEventListener('mouseup', () => {
    if (resizing && activeResizePointer === null) finishSplitResize()
  })
  window.addEventListener('blur', finishSplitResize)
  resizer.addEventListener('keydown', event => {
    if (!store?.split) return
    let next = null
    if (event.key === 'ArrowLeft') next = store.split.ratio - 0.05
    else if (event.key === 'ArrowRight') next = store.split.ratio + 0.05
    else if (event.key === 'Home') next = SPLIT_RATIO_MIN
    else if (event.key === 'End') next = SPLIT_RATIO_MAX
    else if (event.key === 'Enter' || event.key === '0') next = SPLIT_RATIO_DEFAULT
    if (next === null) return
    event.preventDefault()
    const applied = applySplitRatioVisual(next)
    store.setSplitRatio(applied)
  })

  // Drag-to-split overlay covering the workspace content area while dragging a tab.
  const dropOverlay = document.createElement('div')
  dropOverlay.className = 'workspace-split-drop-overlay'
  dropOverlay.hidden = true
  dropOverlay.setAttribute('aria-hidden', 'true')
  const dropZones = {}
  for (const side of ['left', 'right']) {
    const zone = document.createElement('div')
    zone.className = 'workspace-split-drop-zone'
    zone.dataset.dropSide = side
    const zoneCard = document.createElement('div')
    zoneCard.className = 'workspace-split-drop-card'
    const zoneIcon = document.createElement('span')
    zoneIcon.className = 'workspace-split-drop-icon'
    zoneIcon.setAttribute('aria-hidden', 'true')
    const zoneLabel = document.createElement('span')
    zoneLabel.className = 'workspace-split-drop-label'
    const zoneTab = document.createElement('span')
    zoneTab.className = 'workspace-split-drop-tab'
    zoneCard.append(zoneIcon, zoneLabel, zoneTab)
    zone.append(zoneCard)
    dropOverlay.append(zone)
    dropZones[side] = { zone, iconEl: zoneIcon, labelEl: zoneLabel, tabEl: zoneTab }
  }

  shell.append(sidebar, main)
  main.append(topnav, outlet)
  document.body.append(shell)
  outlet.append(
    library,
    secondaryPageHost,
    loadingPrimary.root,
    loadingRight.root,
    resizer,
    dropOverlay,
  )
  const bindPagePaneFocus = element => {
    const onInteract = () => {
      const side = element.dataset.splitPane
      if (side === 'left' || side === 'right') focusSplitPane(side)
    }
    element.addEventListener('pointerdown', onInteract, true)
    element.addEventListener('mousedown', onInteract, true)
    element.addEventListener('focusin', onInteract, true)
  }
  bindPagePaneFocus(library)
  bindPagePaneFocus(secondaryPageHost)

  const tabResize = new ResizeObserver(() => {
    if (!shell.hidden && !dragId) tabGroupsEl.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
  tabResize.observe(leftGroup.list)
  tabResize.observe(rightGroup.list)
  shell.hidden = true
  initUiStyleSync(document)
  bindSlidingIndicator(document.getElementById('workspace-mode-switch'))
  bindSlidingIndicator(document.getElementById('workspace-mode-switch-compact'))
  const createTabIndicatorOptions = group => ({
    itemSelector: '.workspace-tab',
    variant: 'tab',
    indicatorHost: group.indicatorTrack,
    activePredicate: el => el.classList.contains('active') || el.classList.contains('pane-active'),
  })
  const leftTabIndicator = bindSlidingIndicator(leftGroup.list, createTabIndicatorOptions(leftGroup))
  const rightTabIndicator = bindSlidingIndicator(rightGroup.list, createTabIndicatorOptions(rightGroup))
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
  let visibleIds = new Set()
  let focusedId = null
  let lastPaneTabs = { single: null, left: null, right: null }
  let lastTabOrders = { single: [], left: [], right: [] }
  let firstScopeRender = true

  const commandSearch = installCommandSearch({
    shell, mode: adapter.mode,
    runtime: () => frames.get(focusedId)?.frame.contentWindow?.__easypaperDocument,
    navigate: hash => { location.hash = hash }, toast: adapter.toast,
    actions: {
      upload: adapter.uploadFile, importUrl: adapter.importUrl, theme: adapter.theme,
      sidebar: adapter.toggleSidebar,
      fullscreen: () => document.fullscreenElement ? document.exitFullscreen() : shell.requestFullscreen(),
      canClose: () => Boolean(store?.active) && !(isMinimalUi() && store.activeTabId === 'page:library'),
      closeTab: () => enqueue(() => closeTab(store.activeTabId)),
      canReopen: () => Boolean(store?.canReopen),
      reopenTab: () => enqueue(async () => {
        const tab = store.reopenTab()
        if (tab) {
          await syncView({
            push: true,
            routeTabId: tab.id,
            route: tab.route,
            refreshPageIds: tab.kind === 'page' ? new Set([tab.id]) : null,
          })
        }
      }),
    },
  })
  function syncScale() {
    const scale = Number(document.documentElement.style.zoom) || 1
    shell.style.setProperty('--workspace-ui-scale', scale)
    syncDocumentUiStyle(undefined, document)
    syncDocumentUiLayout(undefined, document)
    leftTabIndicator?.sync(false)
    rightTabIndicator?.sync(false)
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
  initUiLayoutSync(document)
  const uiStyleObserver = new MutationObserver(() => {
    leftTabIndicator?.sync(false)
    rightTabIndicator?.sync(false)
  })
  uiStyleObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ui-style'] })
  syncScale()

  const layoutChrome = installWorkspaceLayoutChrome({
    shell,
    topnav,
    sidebar,
    controls,
    mode: adapter.mode,
    pageLabel: adapter.pageLabel,
    openPage: page => api.openPage(page),
    activateTab: id => enqueue(() => activate(id)),
    closeTab: id => enqueue(() => closeTab(id)),
    openCommandSearch: () => commandSearch.open(),
  })

  const icons = { dashboard: 'home', library: 'bookOpen', chats: 'messageCircle', notes: 'fileText', history: 'clock', graph: 'network', whiteboard: 'whiteboard', paper2code: 'code2', writing: 'edit3' }
  function tabIconName(tab) { return tab.kind === 'document' ? 'fileText' : icons[tab.target] }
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
  function loaderForTab(id) {
    return store?.getPaneOf(id) === 'right' ? loadingRight : loadingPrimary
  }
  function syncLoadingFor(id, record) {
    if (record.store !== store || !visibleIds.has(id)) return
    const loader = loaderForTab(id)
    const side = store.getPaneOf(id)
    if (side) loader.root.dataset.splitPane = side
    else delete loader.root.dataset.splitPane
    loader.render(record)
    loader.root.hidden = Boolean(record.loaded || record.loadFailed || record.gateOpen)
  }

  let readingRefreshTimer
  function refreshReadingPages() {
    adapter.invalidateReadData?.()
    clearTimeout(readingRefreshTimer)
    readingRefreshTimer = setTimeout(() => {
      if (shell.hidden) return
      const refreshIds = new Set(['page:history', 'page:dashboard', 'page:library'].filter(id => visibleIds.has(id)))
      if (!refreshIds.size) return
      // Reuse navigation's generation guard; a late save must not reopen a page.
      const snapshotVisible = new Set(visibleIds)
      enqueue(() => {
        if (shell.hidden) return
        const stillVisible = new Set([...refreshIds].filter(id => visibleIds.has(id) && snapshotVisible.has(id)))
        if (stillVisible.size) return syncView({ push: false, refreshPageIds: stillVisible })
      })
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
  async function leaveTab(id) {
    if (!id) return
    const record = frames.get(id)
    if (record) {
      const runtime = record.frame.contentWindow?.__easypaperDocument
      if (runtime?.ready) {
        // Leaving a document tab ends this visit; returning starts a new session.
        flushFrame(record, runtime, true)
        store.update(id, { reading: runtime.snapshot(), title: runtime.title() })
        runtime.attention(false)
        await runtime.setActive(false)
      }
      record.frame.hidden = true
      record.slot.hidden = true
      delete record.slot.dataset.splitPane
      record.slot.classList.remove('focused')
      delete record.frame.dataset.focusedPane
    } else if (id.startsWith('page:')) {
      const page = document.getElementById(`page-${id.slice(5)}`)
      if (page) pageScroll.set(id, page.scrollTop)
      Promise.resolve(adapter.flushPage()).catch(report)
    }
  }

  function applyFocusMarkers() {
    const currentSplit = store?.split
    for (const id of visibleIds) {
      const record = frames.get(id)
      const isFocused = id === focusedId
      if (record) {
        record.slot.classList.toggle('focused', Boolean(currentSplit) && isFocused)
        record.frame.dataset.focusedPane = String(isFocused)
        record.frame.contentWindow?.__easypaperDocument?.attention?.(isFocused && !document.hidden)
      }
    }
    const updateHostFocus = host => {
      const side = host.dataset.splitPane
      if (!currentSplit || !side) { host.classList.remove('focused'); return }
      host.classList.toggle('focused', currentSplit.focused === side)
    }
    updateHostFocus(library)
    updateHostFocus(secondaryPageHost)
    leftGroup.group.classList.toggle('focused', Boolean(currentSplit) && currentSplit.focused === 'left')
    rightGroup.group.classList.toggle('focused', Boolean(currentSplit) && currentSplit.focused === 'right')
  }

  function focusSplitPane(side) {
    if (!store?.split || (side !== 'left' && side !== 'right')) return
    if (store.split.focused === side && focusedId === store.activeTabId) return
    const tab = store.focusPane(side)
    if (!tab) return
    focusedId = tab.id
    adapter.focusChanged?.(tab)
    applyFocusMarkers()
    if (tab.kind === 'page') adapter.focusPage?.(tab.target)
    writeHistory(tab, false)
    render()
  }

  let dragId = null
  let dragX = 0
  let dragScrollFrame = null
  let dragScrollTime = 0
  let dragScrollList = null
  let dropBeforeId
  let dropTarget = null
  let dropGroupEl = null
  let splitDropSide = null
  // WebKit transfers mousemoves into an iframe below the 48px tab bar before
  // dragstart reaches its threshold unless iframes ignore pointer events on press.
  function armTabPointerDown() {
    outlet.classList.add('is-tab-pointer-down')
  }
  function disarmTabPointerDown() {
    outlet.classList.remove('is-tab-pointer-down')
  }
  window.addEventListener('pointerup', disarmTabPointerDown, true)
  window.addEventListener('pointercancel', disarmTabPointerDown, true)
  window.addEventListener('mouseup', disarmTabPointerDown, true)
  window.addEventListener('blur', disarmTabPointerDown)
  function clearDropTarget() {
    dropTarget?.classList.remove('drop-before', 'drop-after')
    dropTarget = null
    dropGroupEl?.classList.remove('drop-group-target')
    dropGroupEl = null
  }
  function setSplitDropSide(side) {
    if (splitDropSide === side) return
    splitDropSide = side
    if (side) dropOverlay.dataset.activeSide = side
    else delete dropOverlay.dataset.activeSide
    dropZones.left.zone.classList.toggle('active', side === 'left')
    dropZones.right.zone.classList.toggle('active', side === 'right')
  }
  function updateSplitDropContent(tabId) {
    const draggedTab = store?.visibleTabs.find(tab => tab.id === tabId)
    const tabName = draggedTab ? title(draggedTab) : ''
    const currentSplit = store?.split
    const sourceGroup = currentSplit ? store.getGroupOf(tabId) : null
    const sourceCount = sourceGroup ? store.getGroupTabs(sourceGroup).length : 0
    for (const side of ['left', 'right']) {
      const isSwap = Boolean(currentSplit && sourceGroup && sourceGroup !== side && sourceCount <= 1)
      const glyph = isSwap ? 'arrowLeftRight' : side === 'left' ? 'splitLeft' : 'splitRight'
      const labelText = isSwap
        ? t('navigation:tabs.splitSwap')
        : side === 'left'
          ? t('navigation:tabs.splitLeft')
          : t('navigation:tabs.splitRight')
      dropZones[side].iconEl.innerHTML = icon(glyph, 20, 'aria-hidden="true"')
      dropZones[side].labelEl.textContent = labelText
      dropZones[side].tabEl.textContent = tabName
    }
  }
  function beginTabDrag(tabId, event, tabItem) {
    dragId = tabId
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/x-easypaper-tab', tabId)
    tabItem?.classList.add('dragging')
    if (store && store.visibleTabs.length >= 2) {
      updateSplitDropContent(tabId)
      outlet.classList.add('is-tab-dragging')
      dropOverlay.hidden = false
    }
  }
  function updateDropTarget(list, groupEl) {
    clearDropTarget()
    const items = [...list.children].filter(item => item.matches?.('.workspace-tab') && item.dataset.tabId !== dragId)
    const next = items.find(item => {
      const rect = item.getBoundingClientRect()
      return dragX < rect.left + rect.width / 2
    })
    dropBeforeId = next?.dataset.tabId
    dropTarget = next || items.at(-1)
    dropTarget?.classList.add(next ? 'drop-before' : 'drop-after')
    if (store?.split && groupEl && store.getGroupOf(dragId) !== groupEl.dataset.splitGroup) {
      dropGroupEl = groupEl
      dropGroupEl.classList.add('drop-group-target')
    }
  }
  function scrollWhileDragging(time) {
    // Native drags can throttle frames; keep the speed independent of refresh rate.
    const elapsed = Math.min(time - (dragScrollTime || time - 16), 64)
    dragScrollTime = time
    const list = dragScrollList
    if (!list) { dragScrollFrame = null; return }
    const rect = list.getBoundingClientRect()
    const edge = Math.min(40, rect.width / 4)
    const speed = dragX < rect.left + edge ? -8 : dragX > rect.right - edge ? 8 : 0
    if (speed) {
      list.scrollLeft += speed * elapsed / 16
      updateDropTarget(list, list.closest('.workspace-tab-group'))
    }
    dragScrollFrame = requestAnimationFrame(scrollWhileDragging)
  }
  function endDrag() {
    cancelAnimationFrame(dragScrollFrame)
    dragScrollFrame = null
    dragScrollList = null
    clearDropTarget()
    setSplitDropSide(null)
    disarmTabPointerDown()
    outlet.classList.remove('is-tab-dragging')
    dropOverlay.hidden = true
    tabGroupsEl.querySelector('.dragging')?.classList.remove('dragging')
    dragId = null
  }
  function bindTabStripDrag(groupObj, side) {
    const { group, list } = groupObj
    group.addEventListener('dragenter', event => {
      if (!dragId) return
      event.preventDefault()
    })
    group.addEventListener('dragover', event => {
      if (!dragId) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setSplitDropSide(null)
      dragX = event.clientX
      dragScrollList = list
      updateDropTarget(list, group)
      if (dragScrollFrame === null) {
        dragScrollTime = 0
        dragScrollFrame = requestAnimationFrame(scrollWhileDragging)
      }
    })
    group.addEventListener('dragleave', event => {
      if (group.contains(event.relatedTarget)) return
      if (dragScrollList === list) {
        cancelAnimationFrame(dragScrollFrame)
        dragScrollFrame = null
        dragScrollList = null
      }
      clearDropTarget()
    })
    group.addEventListener('drop', event => {
      if (!dragId) return
      event.preventDefault()
      dragX = event.clientX
      updateDropTarget(list, group)
      const id = dragId
      const beforeId = dropBeforeId
      const wasSplit = Boolean(store.split)
      const sourceSide = wasSplit ? store.getGroupOf(id) : 'left'
      endDrag()
      if (wasSplit) {
        store.moveTabToGroup(id, side, beforeId)
        if (sourceSide !== side) enqueue(() => syncView({ push: true }))
      } else {
        store.reorderTabs(id, beforeId)
      }
    })
  }
  bindTabStripDrag(leftGroup, 'left')
  bindTabStripDrag(rightGroup, 'right')

  function splitDropBoundary(rect) {
    const ratio = store?.split ? store.split.ratio : 0.5
    return rect.left + rect.width * ratio
  }
  outlet.addEventListener('dragenter', event => {
    if (!dragId || !store || store.visibleTabs.length < 2) return
    event.preventDefault()
  })
  outlet.addEventListener('dragover', event => {
    if (!dragId || !store || store.visibleTabs.length < 2) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    cancelAnimationFrame(dragScrollFrame)
    dragScrollFrame = null
    dragScrollList = null
    clearDropTarget()
    const rect = outlet.getBoundingClientRect()
    const side = event.clientX < splitDropBoundary(rect) ? 'left' : 'right'
    setSplitDropSide(side)
  })
  outlet.addEventListener('dragleave', event => {
    if (!dragId || outlet.contains(event.relatedTarget)) return
    setSplitDropSide(null)
  })
  outlet.addEventListener('drop', event => {
    if (!dragId || !store || store.visibleTabs.length < 2) return
    event.preventDefault()
    const rect = outlet.getBoundingClientRect()
    const side = event.clientX < splitDropBoundary(rect) ? 'left' : 'right'
    const id = dragId
    endDrag()
    enqueue(() => splitTab(id, side))
  })

  function renderSplitChrome() {
    const currentSplit = store?.split
    const isSplit = Boolean(currentSplit)
    shell.classList.toggle('is-split', isSplit)
    tabGroupsEl.classList.toggle('is-split', isSplit)
    tabSplitDivider.hidden = !isSplit
    resizer.hidden = !isSplit
    resizer.setAttribute('aria-label', t('navigation:tabs.splitResizer'))
    rightGroup.group.hidden = !isSplit
    rightGroup.list.classList.toggle('workspace-tab-list', isSplit)
    leftGroup.actions.hidden = !isSplit
    rightGroup.actions.hidden = !isSplit
    leftGroup.list.setAttribute('aria-label', isSplit ? t('navigation:tabs.splitLeftBadge') : t('navigation:tabs.label'))
    rightGroup.list.setAttribute('aria-label', t('navigation:tabs.splitRightBadge'))
    leftGroup.group.classList.toggle('focused', isSplit && currentSplit.focused === 'left')
    rightGroup.group.classList.toggle('focused', isSplit && currentSplit.focused === 'right')
    if (!isSplit) {
      shell.style.removeProperty('--split-ratio')
      return
    }
    applySplitRatioVisual(currentSplit.ratio)
    const swapLabel = t('navigation:tabs.splitSwap')
    const expandLabel = t('navigation:tabs.splitExpand')
    for (const groupObj of [leftGroup, rightGroup]) {
      groupObj.swapBtn.title = swapLabel
      groupObj.swapBtn.setAttribute('aria-label', swapLabel)
      groupObj.expandBtn.title = expandLabel
      groupObj.expandBtn.setAttribute('aria-label', expandLabel)
    }
  }

  function createTabItem(tab, globalIndex, currentSplit) {
    const groupSide = currentSplit ? store.getGroupOf(tab.id) : null
    const paneSide = currentSplit ? store.getPaneOf(tab.id) : null
    const isActive = tab.id === store.activeTabId
    const isPaneActive = Boolean(paneSide)
    const item = document.createElement('div')
    item.className = 'workspace-tab'
      + (isActive ? ' active' : '')
      + (isPaneActive ? ' pane-active' : '')
      + (isPaneActive && !isActive ? ' split-companion' : '')
    item.dataset.tabId = tab.id
    if (groupSide) item.dataset.splitGroup = groupSide
    if (paneSide) item.dataset.splitSide = paneSide
    item.draggable = true
    const button = document.createElement('button')
    button.type = 'button'
    button.id = `workspace-tab-${encodeURIComponent(tab.id)}`
    button.setAttribute('role', 'tab')
    if (globalIndex < 9) button.setAttribute('aria-keyshortcuts', `Control+${globalIndex + 1} Meta+${globalIndex + 1}`)
    button.setAttribute('aria-selected', String(isActive))
    button.setAttribute('aria-controls', outlet.id)
    button.tabIndex = isActive ? 0 : -1
    button.title = title(tab)
    button.innerHTML = icon(tabIconName(tab), 16)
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
    if (isActive) close.setAttribute('aria-keyshortcuts', 'Control+W Meta+W')
    close.addEventListener('click', () => enqueue(() => closeTab(tab.id)))
    item.append(button)
    if (!isMinimalUi() || tab.id !== 'page:library') item.append(close)
    const armItemDrag = event => {
      if (event.button !== 0 || event.target.closest('.workspace-tab-close')) return
      if (store && store.visibleTabs.length >= 2) armTabPointerDown()
    }
    item.addEventListener('pointerdown', armItemDrag)
    item.addEventListener('mousedown', armItemDrag)
    item.addEventListener('dragstart', event => {
      if (event.target.closest('.workspace-tab-close')) { event.preventDefault(); disarmTabPointerDown(); return }
      beginTabDrag(tab.id, event, item)
    })
    item.addEventListener('dragend', () => { if (dragId) { endDrag(); render() } else disarmTabPointerDown() })
    return item
  }

  let revealedTabId = null
  let suppressNextTabFlip = false
  function render() {
    const skipFlip = suppressNextTabFlip
    suppressNextTabFlip = false
    // Tab titles arrive after loading; let the AI panel relabel its target.
    if (store) adapter.focusChanged?.(store.tabs.find(tab => tab.id === focusedId) || null)
    // Preserve the native drag source when background document status changes.
    if (dragId) {
      if (store.visibleTabs.some(tab => tab.id === dragId)) return
      // A deleted or newly hidden document can no longer be a drag source.
      endDrag()
    }
    const focusedTabElId = tabGroupsEl.contains(document.activeElement) ? document.activeElement.closest('[data-tab-id]')?.dataset.tabId : null
    const currentSplit = store.split
    // Emptying the lists can reset their scroll offset (WebKit does so after a drop).
    // Restore scrollLeft inside each FLIP callback so First and Last rects share one offset.
    const leftScroll = leftGroup.list.scrollLeft
    const rightScroll = rightGroup.list.scrollLeft
    const enterNew = !firstScopeRender
    if (!enterNew) {
      leftGroup.list.replaceChildren()
      rightGroup.list.replaceChildren()
    }
    firstScopeRender = false
    const tabFlipOptions = {
      itemSelector: '.workspace-tab',
      keyAttr: 'data-tab-id',
      enterNew,
      duration: 220,
    }
    const runTabRebuild = (list, rebuildFn) => (
      skipFlip ? rebuildFn() : flipChildrenMove(list, rebuildFn, tabFlipOptions)
    )
    const canPatchTabsInPlace = (list, tabs, indexOffset) => {
      if (list.children.length !== tabs.length) return false
      for (let i = 0; i < tabs.length; i += 1) {
        const el = list.children[i]
        const tab = tabs[i]
        if (!el?.matches?.('.workspace-tab') || el.dataset.tabId !== tab.id) return false
        const expectedClose = !isMinimalUi() || tab.id !== 'page:library'
        if (Boolean(el.querySelector('.workspace-tab-close')) !== expectedClose) return false
        const statusEl = el.querySelector('.workspace-tab-status')
        if (statusEl ? !(tab.status && statusEl.classList.contains(tab.status)) : Boolean(tab.status)) return false
        const titleEl = el.querySelector('.workspace-tab-title')
        if (titleEl && titleEl.textContent !== title(tab)) return false
        const expectedShortcut = (indexOffset + i) < 9 ? `Control+${indexOffset + i + 1} Meta+${indexOffset + i + 1}` : null
        const btn = el.querySelector('[role="tab"]')
        if (!btn || (btn.getAttribute('aria-keyshortcuts') || null) !== expectedShortcut) return false
      }
      return true
    }
    const patchTabsInPlace = (list, tabs, currentSplitState) => {
      for (let i = 0; i < tabs.length; i += 1) {
        const el = list.children[i]
        const tab = tabs[i]
        const groupSide = currentSplitState ? store.getGroupOf(tab.id) : null
        const paneSide = currentSplitState ? store.getPaneOf(tab.id) : null
        const isActive = tab.id === store.activeTabId
        const isPaneActive = Boolean(paneSide)
        el.classList.toggle('active', isActive)
        el.classList.toggle('pane-active', isPaneActive)
        el.classList.toggle('split-companion', isPaneActive && !isActive)
        if (groupSide) el.dataset.splitGroup = groupSide
        else delete el.dataset.splitGroup
        if (paneSide) el.dataset.splitSide = paneSide
        else delete el.dataset.splitSide
        const btn = el.querySelector('[role="tab"]')
        if (btn) {
          btn.setAttribute('aria-selected', String(isActive))
          btn.tabIndex = isActive ? 0 : -1
        }
        const statusEl = el.querySelector('.workspace-tab-status')
        if (statusEl && tab.status) {
          statusEl.setAttribute('aria-label', { busy: t('navigation:tabs.busy'), complete: t('navigation:tabs.complete'), error: t('navigation:tabs.error') }[tab.status])
        }
        const closeBtn = el.querySelector('.workspace-tab-close')
        if (closeBtn) {
          closeBtn.setAttribute('aria-label', t('navigation:tabs.close', { title: title(tab) }))
          if (isActive) closeBtn.setAttribute('aria-keyshortcuts', 'Control+W Meta+W')
          else closeBtn.removeAttribute('aria-keyshortcuts')
        }
      }
    }
    if (currentSplit) {
      const leftTabs = store.getGroupTabs('left')
      const rightTabs = store.getGroupTabs('right')
      if (enterNew && canPatchTabsInPlace(leftGroup.list, leftTabs, 0)) {
        patchTabsInPlace(leftGroup.list, leftTabs, currentSplit)
      } else {
        runTabRebuild(leftGroup.list, () => {
          leftGroup.list.replaceChildren()
          leftTabs.forEach((tab, index) => leftGroup.list.append(createTabItem(tab, index, currentSplit)))
          if (leftGroup.list.scrollLeft !== leftScroll) leftGroup.list.scrollLeft = leftScroll
        })
      }
      if (enterNew && canPatchTabsInPlace(rightGroup.list, rightTabs, leftTabs.length)) {
        patchTabsInPlace(rightGroup.list, rightTabs, currentSplit)
      } else {
        runTabRebuild(rightGroup.list, () => {
          rightGroup.list.replaceChildren()
          rightTabs.forEach((tab, index) => rightGroup.list.append(createTabItem(tab, leftTabs.length + index, currentSplit)))
          if (rightGroup.list.scrollLeft !== rightScroll) rightGroup.list.scrollLeft = rightScroll
        })
      }
    } else {
      if (enterNew && canPatchTabsInPlace(leftGroup.list, store.visibleTabs, 0)) {
        patchTabsInPlace(leftGroup.list, store.visibleTabs, null)
      } else {
        runTabRebuild(leftGroup.list, () => {
          leftGroup.list.replaceChildren()
          for (const [index, tab] of store.visibleTabs.entries()) {
            leftGroup.list.append(createTabItem(tab, index, null))
          }
          if (leftGroup.list.scrollLeft !== leftScroll) leftGroup.list.scrollLeft = leftScroll
        })
      }
      rightGroup.list.replaceChildren()
      if (rightGroup.list.scrollLeft !== rightScroll) rightGroup.list.scrollLeft = rightScroll
    }
    renderSplitChrome()
    leftTabIndicator?.sync(enterNew && !skipFlip)
    rightTabIndicator?.sync(enterNew && !skipFlip)
    if (store.active) outlet.setAttribute('aria-labelledby', `workspace-tab-${encodeURIComponent(store.activeTabId)}`)
    const active = tabGroupsEl.querySelector('[aria-selected="true"]')
    if (focusedTabElId) tabGroupsEl.querySelector(`[data-tab-id="${CSS.escape(focusedTabElId)}"] [role="tab"]`)?.focus({ preventScroll: true })
    if (revealedTabId !== store.activeTabId) active?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    revealedTabId = store.activeTabId
    const activePage = store.active?.kind === 'document' ? null : store.active?.target
    sidebar.querySelectorAll('[data-page]').forEach(button => {
      button.classList.toggle('active', button.dataset.page === activePage)
    })
    layoutChrome.syncTabs({ tabs: store.visibleTabs, activeTabId: store.activeTabId, split: store.split })
  }
  function writeHistory(tab, push) {
    if (!tab) return
    const hash = tab.route || (tab.kind === 'document' ? `#viewer?id=${encodeURIComponent(tab.target)}` : `#${tab.target}`)
    if (push && location.hash !== hash) history.pushState({ screen: tab.kind === 'document' ? 'viewer' : 'library', page: tab.target, docId: tab.kind === 'document' ? tab.target : undefined }, '', hash)
  }
  // A page link applies once. Kept in the saved tab, it would win over the
  // reading position the next time the app opens.
  async function followRoute(ownerStore, id, runtime, route) {
    await runtime.navigate(route)
    const tab = ownerStore.tabs.find(item => item.id === id)
    if (tab?.route === route && route) ownerStore.update(id, { route: undefined })
  }
  function makeFrame(tab) {
    const existing = frames.get(tab.id)
    if (existing) return existing
    const slot = document.createElement('div')
    slot.className = 'workspace-frame-slot'
    slot.hidden = true
    const frame = document.createElement('iframe')
    frame.className = 'workspace-document-frame'
    frame.dataset.documentId = tab.target
    frame.title = title(tab)
    frame.hidden = true
    slot.append(frame)
    const record = { slot, frame, busy: false, closed: false, status: null, store, ownerFrames: frames }
    frames.set(tab.id, record)
    const url = new URL(location.href)
    url.searchParams.set('documentRuntime', '1')
    url.searchParams.set('workspaceMode', adapter.mode())
    url.hash = tab.route || `#viewer?id=${encodeURIComponent(tab.target)}`
    // Keyboard and focus events inside a document iframe do not bubble to the host.
    frame.addEventListener('load', () => {
      const focusThisPane = () => {
        if (record.closed || record.store !== store || !store.split) return
        const side = store.getPaneOf(tab.id)
        if (side) focusSplitPane(side)
      }
      frame.contentDocument?.addEventListener('pointerdown', focusThisPane, true)
      frame.contentDocument?.addEventListener('mousedown', focusThisPane, true)
      frame.contentDocument?.addEventListener('focusin', focusThisPane, true)
      frame.contentDocument?.addEventListener('keydown', event => {
        if (record.closed || record.store !== store || !visibleIds.has(tab.id)) return
        focusThisPane()
        if (adapter.panelShortcut?.(event)) return
        commandSearch.handleShortcut(event)
        handleTabShortcut(event)
      })
    })
    frame.src = url.href
    outlet.insertBefore(slot, loadingPrimary.root)
    return record
  }

  async function syncView({ push = true, routeTabId = null, route = null, refreshPageIds = null } = {}) {
    if (!store) return
    const currentSplit = store.split
    const desiredPanes = currentSplit
      ? [{ side: 'left', id: currentSplit.leftId }, { side: 'right', id: currentSplit.rightId }]
      : store.activeTabId ? [{ side: 'single', id: store.activeTabId }] : []
    const nextVisible = new Set(desiredPanes.map(pane => pane.id))
    const nextFocusedId = store.activeTabId

    const leaving = [...visibleIds].filter(id => !nextVisible.has(id))
    for (const id of leaving) await leaveTab(id)

    const token = ++generation
    const prevVisible = new Set(visibleIds)
    visibleIds = nextVisible
    focusedId = nextFocusedId
    adapter.focusChanged?.(store.active || null)

    outlet.classList.toggle('is-split', Boolean(currentSplit))
    if (currentSplit) applySplitRatioVisual(currentSplit.ratio)
    else shell.style.removeProperty('--split-ratio')

    loadingPrimary.root.hidden = true
    loadingRight.root.hidden = true
    for (const [id, record] of frames) {
      if (!nextVisible.has(id)) {
        record.frame.hidden = true
        record.slot.hidden = true
        delete record.slot.dataset.splitPane
        record.slot.classList.remove('focused')
        delete record.frame.dataset.focusedPane
      }
    }

    const resolvedPanes = desiredPanes
      .map(pane => ({ ...pane, tab: store.visibleTabs.find(item => item.id === pane.id) }))
      .filter(pane => pane.tab)
    const pagePanes = resolvedPanes.filter(pane => pane.tab.kind === 'page')
    let primaryPagePane = null
    let secondaryPagePane = null
    if (pagePanes.length === 1) {
      primaryPagePane = pagePanes[0]
    } else if (pagePanes.length === 2) {
      primaryPagePane = pagePanes.find(pane => pane.id === 'page:library') || pagePanes[0]
      secondaryPagePane = pagePanes.find(pane => pane !== primaryPagePane)
    }

    const nextSecondarySection = secondaryPagePane ? document.getElementById(`page-${secondaryPagePane.tab.target}`) : null
    if (movedPageSection && movedPageSection !== nextSecondarySection) restoreMovedPage()

    if (!primaryPagePane) {
      library.classList.remove('active')
      delete library.dataset.splitPane
      library.classList.remove('focused')
    } else {
      library.classList.add('active')
    }
    if (!secondaryPagePane) {
      secondaryPageHost.hidden = true
      delete secondaryPageHost.dataset.splitPane
      secondaryPageHost.classList.remove('focused')
    } else {
      secondaryPageHost.hidden = false
      if (nextSecondarySection && nextSecondarySection.parentElement !== secondaryPageOutlet) {
        secondaryPageOutlet.scrollTop = 0
        secondaryPageOutlet.append(nextSecondarySection)
        movedPageSection = nextSecondarySection
      }
    }

    const activePages = new Set(pagePanes.map(pane => pane.tab.target))
    if (pagePanes.length > 0) {
      document.querySelectorAll('.workspace-page').forEach(section => {
        const pageTarget = section.id.replace(/^page-/, '')
        section.classList.toggle('active', activePages.has(pageTarget))
      })
    }
    const ownerStore = store
    const ownerPages = initializedPages
    const mode = adapter.mode()
    const currentOrders = currentSplit
      ? {
          single: [],
          left: store.getGroupTabs('left').map(tab => tab.id),
          right: store.getGroupTabs('right').map(tab => tab.id),
        }
      : {
          single: store.visibleTabs.map(tab => tab.id),
          left: [],
          right: [],
        }

    for (const pane of resolvedPanes) {
      const { tab, side } = pane
      const isFocused = tab.id === focusedId
      const paneKey = currentSplit ? side : 'single'
      const prevId = lastPaneTabs[paneKey]
      const nextId = tab.id
      if (tab.kind === 'document') {
        const record = makeFrame(tab)
        record.closed = false
        record.slot.hidden = false
        record.frame.hidden = false
        if (currentSplit) record.slot.dataset.splitPane = side
        else delete record.slot.dataset.splitPane
        record.slot.classList.toggle('focused', Boolean(currentSplit) && isFocused)
        record.frame.dataset.focusedPane = String(isFocused)
        syncLoadingFor(tab.id, record)
        const runtime = record.frame.contentWindow?.__easypaperDocument
        if (runtime?.ready) {
          runtime.attention(isFocused && !document.hidden)
          // PDF resumption belongs to this document, not the navigation queue.
          runtime.setActive(true).then(async () => {
            if (token !== generation || record.closed || !visibleIds.has(tab.id)) return
            if (routeTabId === tab.id && route) await followRoute(ownerStore, tab.id, runtime, route)
          }).catch(report)
        }
      } else {
        const isSecondary = pane === secondaryPagePane
        const host = isSecondary ? secondaryPageHost : library
        if (currentSplit) host.dataset.splitPane = side
        else delete host.dataset.splitPane
        host.classList.toggle('focused', Boolean(currentSplit) && isFocused)
        const section = document.getElementById(`page-${tab.target}`)
        const alreadyRendered = prevVisible.has(tab.id)
          && ownerPages.has(tab.id)
          && section?.dataset.renderedMode === mode
          && !refreshPageIds?.has(tab.id)
          && !(routeTabId === tab.id && route)
        if (!alreadyRendered) {
          const restored = ownerPages.has(tab.id) && section?.dataset.renderedMode === mode
          const isCurrent = () => token === generation && ownerStore === store && !shell.hidden && visibleIds.has(tab.id)
          // Loading must never occupy the navigation queue. Only visible
          // activations may restore scroll or open a route-specific overlay.
          Promise.resolve(adapter.showPage(tab.target, restored, isCurrent, { activePages, isFocused, route: tab.route })).then(async () => {
            if (!isCurrent()) return
            ownerPages.add(tab.id)
            const page = document.getElementById(`page-${tab.target}`)
            if (page) {
              page.dataset.renderedMode = mode
              page.scrollTop = pageScroll.get(tab.id) || 0
            }
            if (isCurrent() && store.active?.kind === 'page') adapter.focusPage?.(store.active.target)
          }).catch(error => { if (isCurrent()) report(error) })
        }
      }
      if (Boolean(prevId) && prevId !== nextId) {
        const direction = resolveTabSwitchDirection(lastTabOrders[paneKey], currentOrders[paneKey], prevId, nextId)
        const targetEl = tab.kind === 'document'
          ? frames.get(nextId)?.slot
          : document.getElementById(`page-${tab.target}`)
        const layout = document.body?.dataset?.uiLayout
        const revealOpts = layout === 'arc'
          ? { distance: 12, duration: 200 }
          : layout === 'classic'
            ? { distance: 14, duration: 220 }
            : { distance: 16, duration: 240 }
        animateDirectionalReveal(targetEl, { direction, axis: 'x', ...revealOpts })
      }
    }

    lastPaneTabs = { single: null, left: null, right: null }
    for (const pane of resolvedPanes) {
      lastPaneTabs[currentSplit ? pane.side : 'single'] = pane.tab.id
    }
    lastTabOrders = currentOrders
    if (store.active?.kind === 'page') adapter.focusPage?.(store.active.target)
    writeHistory(store.active, push)
    render()
    if (!dragId) tabGroupsEl.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  async function activate(id, { push = true, route } = {}) {
    const tab = store.visibleTabs.find(item => item.id === id)
    if (!tab || (isMinimalUi() && !isMinimalTabAllowed(tab))) return
    store.activateTab(id)
    if (isMinimalUi() && tab.kind === 'page') store.update(id, { route: '#library' })
    else if (route) store.update(id, { route })
    await syncView({ push, routeTabId: tab.id, route })
  }
  async function splitTab(id, side) {
    const next = store.splitTab(id, side)
    if (!next) return
    await syncView({ push: true })
  }
  async function swapSplitPanes() {
    if (!store.swapSplit()) return
    await syncView({ push: false })
  }
  async function exitSplit(keepSide) {
    if (!store.split) return
    store.closeSplit(keepSide)
    await syncView({ push: true })
  }
  async function closeTab(id, { remember = true } = {}) {
    if (isMinimalUi() && id === 'page:library') return
    const wasVisible = visibleIds.has(id)
    const wasSplit = Boolean(store.split)
    const record = frames.get(id)
    const runtime = record?.frame.contentWindow?.__easypaperDocument
    if (wasVisible) {
      await leaveTab(id)
      visibleIds.delete(id)
    } else if (runtime?.ready) {
      flushFrame(record, runtime, true)
    }
    store.closeTab(id, { remember })
    if (record) {
      record.closed = true
      record.frame.hidden = true
      record.slot.hidden = true
      const release = () => {
        if (record.closed && !record.pendingFlush && !runtime?.busy()) {
          record.slot.remove()
          record.ownerFrames.delete(id)
        }
      }
      if (record.pendingFlush) record.pendingFlush.then(release, release)
      else release()
    }
    if (wasVisible || wasSplit !== Boolean(store.split)) await syncView({ push: true })
    else render()
    tabGroupsEl.querySelector('[aria-selected="true"]')?.focus()
  }

  tabGroupsEl.addEventListener('keydown', event => {
    const item = event.target.closest('[data-tab-id]')
    if (!item) return
    const visible = store.visibleTabs
    const index = visible.findIndex(tab => tab.id === item.dataset.tabId)
    let next
    if (event.key === 'ArrowRight') next = (index + 1) % visible.length
    if (event.key === 'ArrowLeft') next = (index + visible.length - 1) % visible.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = visible.length - 1
    if (event.key === 'Delete') { event.preventDefault(); enqueue(() => closeTab(item.dataset.tabId)); return }
    if (next !== undefined) {
      event.preventDefault()
      if (event.altKey && event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        enqueue(() => splitTab(item.dataset.tabId, event.key === 'ArrowLeft' ? 'left' : 'right'))
        return
      }
      if (event.altKey) {
        if (event.key === 'ArrowLeft' && index === 0 || event.key === 'ArrowRight' && index === visible.length - 1) return
        const destination = event.key === 'ArrowRight' ? index + 2 : next
        const prevSplit = store.split
        const prevGroup = prevSplit ? store.getGroupOf(item.dataset.tabId) : null
        suppressNextTabFlip = true
        try {
          store.reorderTabs(item.dataset.tabId, visible[destination]?.id)
        } finally {
          suppressNextTabFlip = false
        }
        if (prevSplit && (!store.split || store.getGroupOf(item.dataset.tabId) !== prevGroup)) {
          enqueue(() => syncView({ push: true }))
        }
        tabGroupsEl.querySelector(`[data-tab-id="${CSS.escape(item.dataset.tabId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      else enqueue(async () => { await activate(visible[next].id); tabGroupsEl.querySelector('[aria-selected="true"]')?.focus() })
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
      tabGroupsEl.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true })
    })
  }
  document.addEventListener('keydown', handleTabShortcut)
  document.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || shell.hidden) return
    const runtime = frames.get(focusedId)?.frame.contentWindow?.__easypaperDocument
    if (runtime?.ready) { event.preventDefault(); runtime.find?.() }
  })
  document.addEventListener('easypaper:locale-changed', () => {
    if (store) render()
  })
  const appearance = new MutationObserver(() => {
    for (const [, record] of allFrames()) record.frame.contentWindow?.__easypaperDocument?.syncAppearance?.(document.body.classList.contains('light-theme'), adapter.locale())
  })
  appearance.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-ui-layout', 'data-ui-style'] })
  document.addEventListener('easypaper:locale-changed', () => {
    for (const [, record] of allFrames()) record.frame.contentWindow?.__easypaperDocument?.syncAppearance?.(document.body.classList.contains('light-theme'), adapter.locale())
  })
  window.addEventListener('pagehide', () => {
    snapshotFrames()
    for (const [, record] of allFrames()) record.frame.contentWindow?.__easypaperDocument?.attention(false)
  })
  window.addEventListener('blur', () => {
    // Focusing an iframe also emits blur on the shell; detect split pane switch or true blur.
    if (document.hasFocus()) {
      const activeEl = document.activeElement
      if (activeEl?.matches?.('.workspace-document-frame') && store?.split) {
        for (const [id, record] of frames) {
          if (record.frame === activeEl) {
            const side = store.getPaneOf(id)
            if (side) focusSplitPane(side)
            break
          }
        }
      }
      return
    }
    for (const id of visibleIds) frames.get(id)?.frame.contentWindow?.__easypaperDocument?.attention(false)
  })
  window.addEventListener('focus', () => {
    frames.get(focusedId)?.frame.contentWindow?.__easypaperDocument?.attention(true)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) snapshotFrames()
    for (const id of visibleIds) {
      const runtime = frames.get(id)?.frame.contentWindow?.__easypaperDocument
      runtime?.attention(!document.hidden && id === focusedId)
      runtime?.setActive(!document.hidden)
    }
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
        if (record.closed || record.store !== store || !visibleIds.has(id)) return
        const runtime = record.frame.contentWindow?.__easypaperDocument
        if (!runtime?.ready) return
        const context = await runtime.prepareRefresh()
        if (!context) return
        try {
          record.refreshContext = context
          record.store.update(id, { reading: context.reading })
          record.frame.contentWindow.location.reload()
        } catch (error) {
          record.loaded = true
          syncLoadingFor(id, record)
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
      syncLoadingFor(id, record)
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
        syncLoadingFor(id, record)
      }
    }
    if (type === 'ready') {
      record.progress = { stage: 'restoring', percent: 95 }
      syncLoadingFor(id, record)
      const runtime = record.frame.contentWindow.__easypaperDocument
      runtime.syncScale(Number(document.documentElement.style.zoom) || 1)
      const tab = record.store.visibleTabs.find(tab => tab.id === id)
      const refreshContext = record.refreshContext
      runtime.restore(refreshContext?.reading || tab?.reading).then(async () => {
        if (!refreshContext) await followRoute(record.store, id, runtime, tab?.route || '')
        record.loaded = true
        syncLoadingFor(id, record)
        delete record.refreshContext
        const isVis = record.store === store && visibleIds.has(id) && !document.hidden
        await runtime.setActive(isVis)
        runtime.attention(isVis && id === focusedId)
        await runtime.syncAppearance?.(document.body.classList.contains('light-theme'), adapter.locale())
        if (refreshContext && record.store === store && id === focusedId && !document.hidden) {
          record.frame.contentDocument?.getElementById('viewer-refresh-btn')?.focus({ preventScroll: true })
        }
      }).catch(report)
      if (tab) record.store.update(id, { title: runtime.title() })
    }
    if (type === 'snapshot') record.store.update(id, { reading: payload })
    if (type === 'status') {
      if (payload.error) {
        record.loadFailed = true
        syncLoadingFor(id, record)
      }
      const finished = record.busy && !payload.busy
      record.busy = payload.busy
      const unviewed = record.store !== store || !visibleIds.has(id)
      const status = payload.error ? 'error' : payload.busy ? 'busy' : unviewed && (finished || record.status === 'complete') ? 'complete' : undefined
      if (record.status !== status) { record.status = status; record.store.update(id, { status }) }
      if (record.closed && !record.pendingFlush && !payload.busy) { record.slot.remove(); record.ownerFrames.delete(id) }
    }
    if (type === 'unavailable') enqueue(async () => {
      adapter.toast(t('navigation:tabs.unavailable'), 'warning')
      if (record.store === store) await closeTab(id, { remember: false })
      else { record.store.closeTab(id, { remember: false }); record.slot.remove(); record.ownerFrames.delete(id) }
    })
  })
  const api = {
    focusedTab() { return store?.tabs.find(tab => tab.id === focusedId) || null },
    visibleTabs() { return [...visibleIds].map(id => store?.tabs.find(tab => tab.id === id)).filter(Boolean) },
    focusedRuntime() { return frames.get(focusedId)?.frame.contentWindow?.__easypaperDocument || null },
    /** Runtime of a visible-or-not document tab in the current scope, by document id. */
    documentRuntime(docId) {
      const tab = store?.tabs.find(item => item.kind === 'document' && item.target === docId)
      return tab ? frames.get(tab.id)?.frame.contentWindow?.__easypaperDocument || null : null
    },
    applyMinimal() {
      return enqueue(async () => {
        ++generation
        for (const value of scopes.values()) {
          value.store.setMinimal(isMinimalUi())
          value.initializedPages.clear()
        }
        if (!store) return
        await syncView({ push: false, refreshPageIds: new Set(['page:library']) })
        const tab = store.active
        history.replaceState({ screen: tab.kind === 'document' ? 'viewer' : 'library' }, '', tab.route || (tab.kind === 'document' ? `#viewer?id=${encodeURIComponent(tab.target)}` : `#${tab.target}`))
      })
    },
    async start(user, mode) {
      const nextScope = workspaceStorageKey(location.origin, user, mode)
      if (scope !== nextScope) {
        endDrag()
        if (store) {
          for (const id of [...visibleIds]) await leaveTab(id)
          snapshotFrames()
        }
        restoreMovedPage()
        for (const record of frames.values()) { record.frame.hidden = true; record.slot.hidden = true }
        scope = nextScope
        visibleIds = new Set()
        focusedId = null
        lastPaneTabs = { single: null, left: null, right: null }
        lastTabOrders = { single: [], left: [], right: [] }
        firstScopeRender = true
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
          store.subscribe(change => { if (change !== 'reading' && change !== 'split-ratio') render() })
          scopes.set(scope, { store, frames, initializedPages, pageScroll })
        }
      }
      store.setMinimal(isMinimalUi())
      shell.hidden = false
      render()
      const hash = location.hash
      if (hash && hash !== '#') await api.route(hash, { push: false })
      else await enqueue(() => syncView({ push: true }))
    },
    // `route` keeps a page's own place (`#whiteboard?board=…`); without one the page opens at its home.
    openPage(page, { pushState = true, route } = {}) {
      return enqueue(async () => {
        if (isMinimalUi() && page !== 'library') page = 'library'
        if (!WORKSPACE_PAGES.includes(page) || (adapter.mode() === 'general' && (page === 'graph' || page === 'whiteboard' || page === 'paper2code' || page === 'writing'))) page = 'dashboard'
        const tab = store.openTab('page', page, adapter.pageLabel(page))
        // Explicit sidebar navigation returns to the page root.
        store.update(tab.id, { route: route?.startsWith(`#${page}?`) ? route : `#${page}` })
        await syncView({ push: pushState, refreshPageIds: new Set([tab.id]) })
      })
    },
    openDocument(doc, push = true, route) {
      return enqueue(async () => {
        const id = tabKey('document', doc.id)
        let pane
        if (store.split && !store.getGroupOf(id) && store.active?.kind === 'page') {
          pane = store.split.focused === 'left' ? 'right' : 'left'
        }
        const tab = store.openTab('document', doc.id, doc.metadata?.title || doc.filename || doc.id, { pane })
        if (route) store.update(tab.id, { route })
        await syncView({ push, routeTabId: tab.id, route })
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
      if (path === 'chat') {
        // A paper's chat opens in the AI panel over the AI Chats page.
        void adapter.openChat(params.get('id'))
        return api.openPage('chats', { pushState: false })
      }
      if (path === 'compare') {
        // A compare chat opens in the AI panel over the library.
        void adapter.openCompare(params.get('ids')?.split(',') || [])
        history.replaceState({ screen: 'library', page: 'library' }, '', '#library')
        return api.openPage('library', { pushState: false })
      }
      const handledPaper2Code = handlePaper2CodeRoute(hash, {
        sessionStorage,
        initializedPages,
        openPage: (page, opts) => api.openPage(page, opts),
        push,
      })
      if (handledPaper2Code) return handledPaper2Code
      const subview = params.get('subview') || params.get('view') || (path === 'heatmap' ? 'heatmap' : null)
      if (subview) { sessionStorage.setItem('easypaper_graph_subview', subview); initializedPages.delete('page:graph') }
      if (path === 'whiteboard' && params.get('seed')) { sessionStorage.setItem('easypaper_whiteboard_seed', params.get('seed')); initializedPages.delete('page:whiteboard') }
      return api.openPage(path === 'heatmap' ? 'graph' : path, { pushState: push, route: path === 'whiteboard' && params.get('board') ? hash : undefined })
    },
    hide() {
      endDrag()
      ++generation
      snapshotFrames()
      restoreMovedPage()
      for (const [, record] of allFrames()) {
        const runtime = record.frame.contentWindow?.__easypaperDocument
        runtime?.attention(false)
        if (runtime?.ready) {
          // Keep saves alive even when the workspace is being hidden.
          flushFrame(record, runtime, true).then(() => record.slot.remove(), () => record.slot.remove())
          record.frame.hidden = true
          record.slot.hidden = true
        } else record.slot.remove()
      }
      scopes.clear()
      frames.clear()
      shell.classList.remove('is-split', 'dock-has-doc-tabs')
      document.body.classList.remove('dock-has-doc-tabs')
      shell.style.removeProperty('--split-ratio')
      tabGroupsEl.classList.remove('is-split')
      tabSplitDivider.hidden = true
      rightGroup.group.hidden = true
      rightGroup.list.classList.remove('workspace-tab-list')
      leftGroup.actions.hidden = true
      rightGroup.actions.hidden = true
      outlet.classList.remove('is-split', 'is-resizing-split', 'is-tab-dragging', 'is-tab-pointer-down')
      resizer.hidden = true
      secondaryPageHost.hidden = true
      loadingPrimary.root.hidden = true
      loadingRight.root.hidden = true
      shell.hidden = true
      visibleIds = new Set()
      focusedId = null
      lastPaneTabs = { single: null, left: null, right: null }
      lastTabOrders = { single: [], left: [], right: [] }
      firstScopeRender = true
      scope = null
    },
    invalidate() { initializedPages.clear() },
    get active() { return store?.active },
  }
  return api
}
