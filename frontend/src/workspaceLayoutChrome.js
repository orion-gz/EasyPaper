import { icon } from './icons.js'
import { t } from './i18n.js'
import { bindSlidingIndicator, flipChildrenMove } from './interactiveUi.js'
import { buildVisualTabEntries, classifyVerticalTabDrop } from './workspaceSplitDrop.js'

const BRAND_MARK_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M12 9 Q12 13 16 13 Q12 13 12 17 Q12 13 8 13 Q12 13 12 9 Z" fill="currentColor" stroke="none"/></svg>'

const STUDIO_PAGES = ['chats', 'history', 'whiteboard', 'paper2code', 'writing']
const LAST_STUDIO_STORAGE_KEY = 'easypaper_dock_last_studio_page_v1'
const STUDIO_MENU_GAP_PX = 16
const STUDIO_MENU_MARGIN_PX = 12

export function computeDockStudioMenuPosition({
  triggerRect,
  clusterRect,
  menuWidth,
  viewportWidth,
  origin = { left: 0, top: 0 },
  ratio = 1,
  gapPx = STUDIO_MENU_GAP_PX,
  marginPx = STUDIO_MENU_MARGIN_PX,
}) {
  const safeRatio = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  const margin = marginPx * safeRatio
  const gap = gapPx * safeRatio
  const triggerCenterX = triggerRect.left + triggerRect.width / 2
  const anchorBottom = Math.max(triggerRect.bottom, clusterRect?.bottom ?? triggerRect.bottom)
  const clampedLeft = Math.max(
    margin,
    Math.min(triggerCenterX - menuWidth / 2, viewportWidth - menuWidth - margin),
  )
  const viewportTop = anchorBottom + gap
  return {
    leftPx: (clampedLeft - (origin?.left ?? 0)) / safeRatio,
    topPx: (viewportTop - (origin?.top ?? 0)) / safeRatio,
    triggerCenterX,
  }
}

export function resolveDockStudioClickAction({
  lastStudioPage,
  activePage,
  activeIsDocument,
  hasDocTabs,
  clickedCaret,
  menuOpen,
}) {
  if (!lastStudioPage || !STUDIO_PAGES.includes(lastStudioPage)) {
    return 'toggle-menu'
  }
  if (menuOpen) {
    return 'toggle-menu'
  }
  if (!hasDocTabs && clickedCaret) {
    return 'toggle-menu'
  }
  if (!activeIsDocument && STUDIO_PAGES.includes(activePage)) {
    return 'toggle-menu'
  }
  return 'navigate-recent'
}

export function resolveDockBrandClickAction({
  hasDocTabs = false,
  currentMode = 'research',
  modePillHidden = false,
  generalModeAvailable = true,
} = {}) {
  if (!hasDocTabs && !modePillHidden) {
    return { action: 'open-dashboard', targetMode: null }
  }
  const targetMode = currentMode === 'general' ? 'research' : 'general'
  if (targetMode === 'general' && !generalModeAvailable) {
    return { action: 'open-dashboard', targetMode: null }
  }
  return { action: 'switch-mode', targetMode }
}

export function computeModeMergeDelta({ pillBox, logoBox } = {}) {
  if (!pillBox || !logoBox) return null
  if (!(pillBox.width > 0 && pillBox.height > 0 && logoBox.width > 0 && logoBox.height > 0)) {
    return null
  }
  const pillCenterX = pillBox.left + pillBox.width / 2
  const pillCenterY = pillBox.top + pillBox.height / 2
  const logoCenterX = logoBox.left + logoBox.width / 2
  const logoCenterY = logoBox.top + logoBox.height / 2
  return {
    dx: Math.round(logoCenterX - pillCenterX),
    dy: Math.round(logoCenterY - pillCenterY),
  }
}

function loadLastStudioPage() {
  try {
    const saved = localStorage.getItem(LAST_STUDIO_STORAGE_KEY)
    return STUDIO_PAGES.includes(saved) ? saved : null
  } catch {
    return null
  }
}

function saveLastStudioPage(page) {
  if (!STUDIO_PAGES.includes(page)) return
  try {
    localStorage.setItem(LAST_STUDIO_STORAGE_KEY, page)
  } catch {}
}

function pageIconName(page) {
  return {
    dashboard: 'home',
    library: 'bookOpen',
    chats: 'messageCircle',
    notes: 'fileText',
    history: 'clock',
    graph: 'network',
    whiteboard: 'whiteboard',
    paper2code: 'code2',
    writing: 'edit3',
  }[page] || 'fileText'
}

export function installWorkspaceLayoutChrome({
  shell,
  topnav,
  sidebar,
  controls,
  mode,
  pageLabel,
  openPage,
  activateTab,
  closeTab,
  closeSplitHalf,
  openCommandSearch,
  armPointerDown,
  beginExternalDrag,
  endExternalDrag,
  getDragSource,
  splitWithTarget,
  reorderOrUnbindTab,
  openContextMenu,
}) {
  const topnavActions = topnav.querySelector('.workspace-topnav-actions')

  // ── 1. Morphing Floating Dock Chrome (data-ui-layout="dock") ─
  const dockBrand = document.createElement('div')
  dockBrand.className = 'dock-brand-area'
  dockBrand.innerHTML = `
    <button type="button" class="dock-brand-btn" data-dock-home data-brand-action="home" data-target-mode="" aria-label="EasyPaper">
      <span class="dock-brand-logo" aria-hidden="true">
        <span class="dock-brand-mark">${BRAND_MARK_SVG}</span>
        <span class="dock-brand-swap-icon">${icon('arrowLeftRight', 15, 'aria-hidden="true"')}</span>
        <span class="dock-brand-mode-badge">${icon('arrowLeftRight', 9, 'aria-hidden="true"')}</span>
      </span>
      <span class="dock-brand-name">EasyPaper</span>
      <span class="dock-brand-tip" aria-hidden="true"></span>
    </button>
    <div class="dock-mode-pill" role="tablist">
      <button type="button" role="tab" data-dock-mode="research" aria-selected="true"></button>
      <button type="button" role="tab" data-dock-mode="general" aria-selected="false"></button>
    </div>
  `
  const dockBrandBtn = dockBrand.querySelector('[data-dock-home]')
  const dockBrandLogo = dockBrand.querySelector('.dock-brand-logo')
  const dockBrandTip = dockBrand.querySelector('.dock-brand-tip')

  const dockNavCluster = document.createElement('nav')
  dockNavCluster.id = 'dock-nav-cluster'
  dockNavCluster.className = 'dock-nav-cluster'

  const dockStudioMenu = document.createElement('div')
  dockStudioMenu.id = 'dock-studio-menu'
  dockStudioMenu.className = 'dock-studio-menu'
  dockStudioMenu.setAttribute('role', 'menu')
  dockStudioMenu.hidden = true
  document.body.append(dockStudioMenu)

  const dockRightUtils = document.createElement('div')
  dockRightUtils.className = 'dock-right-utils'
  dockRightUtils.innerHTML = `
    <button type="button" class="dock-util-btn dock-util-cmd" data-dock-cmd>
      ${icon('search', 13, 'aria-hidden="true"')}
      <span class="dock-util-kbd">⌘K</span>
    </button>
    <button type="button" class="dock-util-btn dock-util-icon" data-dock-theme>
      <span class="dock-theme-icon"></span>
    </button>
    <button type="button" class="dock-util-btn dock-util-icon" data-dock-settings>
      ${icon('settings', 15, 'aria-hidden="true"')}
    </button>
    <button type="button" class="dock-util-btn dock-util-icon" data-dock-logout>
      ${icon('logOut', 15, 'aria-hidden="true"')}
    </button>
  `

  // Wrap dockNavCluster + existing workspace-tab-controls inside a shared morph track
  const dockTrack = document.createElement('div')
  dockTrack.className = 'dock-morph-track'
  topnav.insertBefore(dockBrand, controls)
  topnav.insertBefore(dockTrack, controls)
  dockTrack.append(dockNavCluster, controls)
  if (topnavActions) topnav.insertBefore(dockRightUtils, topnavActions)
  else topnav.append(dockRightUtils)

  const dockNavIndicator = bindSlidingIndicator(dockNavCluster, {
    itemSelector: '.dock-nav-item',
    variant: 'pill',
    duration: 0.26,
  })
  const dockModePill = dockBrand.querySelector('.dock-mode-pill')
  const dockModeIndicator = bindSlidingIndicator(dockModePill, {
    itemSelector: '[data-dock-mode]',
    variant: 'pill',
    duration: 0.22,
  })
  dockNavCluster.addEventListener('transitionend', event => {
    if (event.target === dockNavCluster && (event.propertyName === 'left' || event.propertyName === 'padding-left')) {
      dockNavIndicator?.sync(false)
    }
  })
  dockModePill.addEventListener('transitionend', event => {
    if (event.target === dockModePill && (event.propertyName === 'max-width' || event.propertyName === 'transform')) {
      if (!document.body.classList.contains('dock-has-doc-tabs')) {
        dockModeIndicator?.sync(false)
      }
    }
  })

  let initializedTabSync = false
  let activeModeMergeGhost = null
  let activeModeMergeAnim = null
  let modeMergeTimer = null
  let modeSwitchPulseTimer = null
  let lastBrandMode = null

  function isGeneralModeAvailable() {
    const generalSwitchBtn = document.querySelector('#workspace-mode-switch [data-workspace-mode="general"]')
    if (!generalSwitchBtn) return true
    return !generalSwitchBtn.disabled && !generalSwitchBtn.hidden
  }

  function isModePillHiddenByViewport() {
    if (document.body.classList.contains('dock-has-doc-tabs')) return false
    if (document.body.dataset.uiLayout !== 'dock' || document.body.classList.contains('minimal-ui')) return false
    try {
      return window.getComputedStyle(dockModePill).display === 'none'
    } catch {
      return false
    }
  }

  function measureBoxInBrand(el) {
    if (!el) return null
    const width = el.offsetWidth
    const height = el.offsetHeight
    if (!(width > 0 && height > 0)) return null
    let left = 0
    let top = 0
    let node = el
    while (node && node !== dockBrand) {
      left += node.offsetLeft || 0
      top += node.offsetTop || 0
      node = node.offsetParent
    }
    return { left, top, width, height }
  }

  function cancelModeMergeAnimation() {
    if (modeMergeTimer) {
      clearTimeout(modeMergeTimer)
      modeMergeTimer = null
    }
    if (activeModeMergeAnim) {
      try { activeModeMergeAnim.cancel() } catch {}
      activeModeMergeAnim = null
    }
    if (activeModeMergeGhost) {
      activeModeMergeGhost.remove()
      activeModeMergeGhost = null
    }
    dockBrandBtn?.classList.remove('is-mode-merging')
  }

  function triggerModeSwitchPulse() {
    if (!dockBrandBtn) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    if (modeSwitchPulseTimer) {
      clearTimeout(modeSwitchPulseTimer)
      modeSwitchPulseTimer = null
    }
    dockBrandBtn.classList.remove('is-mode-switched')
    void dockBrandBtn.offsetWidth
    dockBrandBtn.classList.add('is-mode-switched')
    modeSwitchPulseTimer = window.setTimeout(() => {
      dockBrandBtn.classList.remove('is-mode-switched')
      modeSwitchPulseTimer = null
    }, 360)
  }

  function playModeMergeAnimation(pillBox, logoBox) {
    cancelModeMergeAnimation()
    if (document.body.dataset.uiLayout !== 'dock' || document.body.classList.contains('minimal-ui')) return
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return
    const delta = computeModeMergeDelta({ pillBox, logoBox })
    if (!delta) return

    const ghost = dockModePill.cloneNode(true)
    ghost.querySelectorAll('.ui-sliding-indicator').forEach(el => el.remove())
    ghost.className = 'dock-mode-merge-ghost'
    ghost.removeAttribute('role')
    ghost.removeAttribute('aria-label')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.querySelectorAll('button').forEach(btn => {
      btn.tabIndex = -1
      btn.removeAttribute('data-dock-mode')
    })
    ghost.style.left = `${pillBox.left}px`
    ghost.style.top = `${pillBox.top}px`
    ghost.style.width = `${pillBox.width}px`
    ghost.style.height = `${pillBox.height}px`
    dockBrand.append(ghost)
    activeModeMergeGhost = ghost

    const removeGhost = () => {
      if (activeModeMergeGhost === ghost) activeModeMergeGhost = null
      activeModeMergeAnim = null
      ghost.remove()
    }
    if (typeof ghost.animate === 'function') {
      const anim = ghost.animate(
        [
          { transform: 'translate3d(0, 0, 0) scale(1, 1)', opacity: 1, offset: 0 },
          {
            transform: `translate3d(${Math.round(delta.dx * 0.78)}px, ${Math.round(delta.dy * 0.78)}px, 0) scale(0.72, 0.88)`,
            opacity: 0.96,
            offset: 0.62,
          },
          {
            transform: `translate3d(${delta.dx}px, ${delta.dy}px, 0) scale(0.28, 0.72)`,
            opacity: 0,
            offset: 1,
          },
        ],
        { duration: 380, easing: 'cubic-bezier(0.32, 0, 0.2, 1)', fill: 'forwards' },
      )
      activeModeMergeAnim = anim
      anim.onfinish = removeGhost
      anim.oncancel = removeGhost
    } else {
      window.setTimeout(removeGhost, 380)
    }

    dockBrandBtn.classList.remove('is-mode-merging')
    void dockBrandBtn.offsetWidth
    dockBrandBtn.classList.add('is-mode-merging')
    modeMergeTimer = window.setTimeout(() => {
      dockBrandBtn.classList.remove('is-mode-merging')
      modeMergeTimer = null
    }, 1020)
  }

  function syncBrandModeButton() {
    if (!dockBrandBtn) return
    const currentMode = mode()
    const hasDocTabs = document.body.classList.contains('dock-has-doc-tabs')
    const decision = resolveDockBrandClickAction({
      hasDocTabs,
      currentMode,
      modePillHidden: isModePillHiddenByViewport(),
      generalModeAvailable: isGeneralModeAvailable(),
    })
    if (decision.action === 'switch-mode') {
      const label = decision.targetMode === 'general'
        ? t('navigation:dockSwitchToGeneral')
        : t('navigation:dockSwitchToResearch')
      dockBrandBtn.dataset.brandAction = 'switch-mode'
      dockBrandBtn.dataset.targetMode = decision.targetMode
      dockBrandBtn.setAttribute('aria-label', label)
      if (dockBrandTip) dockBrandTip.textContent = label
    } else {
      dockBrandBtn.dataset.brandAction = 'home'
      dockBrandBtn.dataset.targetMode = ''
      dockBrandBtn.setAttribute('aria-label', 'EasyPaper')
      if (dockBrandTip) dockBrandTip.textContent = ''
    }
  }

  let studioCloseTimer = null
  let studioDragging = false
  let lastStudioPage = loadLastStudioPage()

  function closeStudioMenu(immediate = false) {
    if (studioCloseTimer) {
      clearTimeout(studioCloseTimer)
      studioCloseTimer = null
    }
    const wasStudioDragging = studioDragging
    studioDragging = false
    dockStudioMenu.classList.remove('is-drag-hidden')
    const trigger = dockNavCluster.querySelector('[data-dock-studio]')
    trigger?.setAttribute('aria-expanded', 'false')
    if (dockStudioMenu.hidden) {
      if (wasStudioDragging) endExternalDrag?.()
      return
    }
    dockStudioMenu.classList.remove('is-open')
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    if (immediate || reduced) {
      dockStudioMenu.hidden = true
      if (wasStudioDragging) endExternalDrag?.()
      return
    }
    studioCloseTimer = window.setTimeout(() => {
      dockStudioMenu.hidden = true
      studioCloseTimer = null
    }, 200)
    if (wasStudioDragging) endExternalDrag?.()
  }

  function syncStudioButton() {
    const studioBtn = dockNavCluster.querySelector('[data-dock-studio]')
    if (!studioBtn) return
    const labelText = lastStudioPage ? pageLabel(lastStudioPage) : t('navigation:dockStudio')
    const iconName = lastStudioPage ? pageIconName(lastStudioPage) : 'layoutGrid'
    studioBtn.setAttribute('aria-label', labelText)
    studioBtn.dataset.recentStudio = lastStudioPage || ''
    studioBtn.draggable = Boolean(lastStudioPage)
    const iconSlot = studioBtn.querySelector('.dock-nav-icon')
    if (iconSlot) iconSlot.innerHTML = icon(iconName, 16)
    const textSlot = studioBtn.querySelector('.dock-studio-label-text')
    if (textSlot) textSlot.textContent = labelText
    const tipSlot = studioBtn.querySelector('.dock-nav-tip')
    if (tipSlot) tipSlot.textContent = labelText
    dockNavIndicator?.sync(false)
  }

  function renderStudioMenu(activePage) {
    const mid = (STUDIO_PAGES.length - 1) / 2
    dockStudioMenu.innerHTML = STUDIO_PAGES.map((page, index) => `
      <button type="button" class="dock-studio-item ${activePage === page ? 'active' : ''}" role="menuitem" draggable="true" data-dock-page="${page}" style="--stagger:${Math.abs(index - mid).toFixed(1)}">
        <span class="dock-studio-icon">${icon(pageIconName(page), 15, 'aria-hidden="true"')}</span>
        <span>${pageLabel(page)}</span>
      </button>
    `).join('')
  }

  function toggleStudioMenu(trigger) {
    if (!dockStudioMenu.hidden && dockStudioMenu.classList.contains('is-open')) {
      closeStudioMenu()
      return
    }
    if (studioCloseTimer) {
      clearTimeout(studioCloseTimer)
      studioCloseTimer = null
    }
    renderStudioMenu(lastActivePage)
    studioDragging = false
    dockStudioMenu.classList.remove('is-open', 'is-drag-hidden')
    dockStudioMenu.hidden = false
    trigger.setAttribute('aria-expanded', 'true')

    const rect = trigger.getBoundingClientRect()
    const clusterRect = dockNavCluster.getBoundingClientRect()

    // Measure CSS-px to viewport-px ratio so html zoom (UI scale) stays aligned.
    dockStudioMenu.style.left = '0px'
    dockStudioMenu.style.top = '0px'
    dockStudioMenu.style.maxWidth = ''
    const origin = dockStudioMenu.getBoundingClientRect()
    dockStudioMenu.style.left = '100px'
    const ratio = (dockStudioMenu.getBoundingClientRect().left - origin.left) / 100 || 1
    dockStudioMenu.style.left = '0px'

    const margin = STUDIO_MENU_MARGIN_PX * ratio
    const maxViewportWidth = Math.max(160 * ratio, window.innerWidth - margin * 2)
    dockStudioMenu.style.maxWidth = `${Math.floor(maxViewportWidth / ratio)}px`

    const menuWidth = dockStudioMenu.getBoundingClientRect().width
    const { leftPx, topPx, triggerCenterX } = computeDockStudioMenuPosition({
      triggerRect: rect,
      clusterRect,
      menuWidth,
      viewportWidth: window.innerWidth,
      origin,
      ratio,
    })
    dockStudioMenu.style.left = `${leftPx}px`
    dockStudioMenu.style.top = `${topPx}px`

    // Seed each floating pill's starting vector from the Studio button center so they fan out smoothly
    dockStudioMenu.querySelectorAll('.dock-studio-item').forEach(btn => {
      const btnRect = btn.getBoundingClientRect()
      const dx = (triggerCenterX - (btnRect.left + btnRect.width / 2)) / ratio
      btn.style.setProperty('--fan-from-x', `${Math.round(dx)}px`)
    })
    void dockStudioMenu.offsetWidth
    requestAnimationFrame(() => {
      if (!dockStudioMenu.hidden) dockStudioMenu.classList.add('is-open')
    })
  }

  let lastDockMode = null
  let lastActivePage = 'dashboard'
  let lastActiveIsDocument = false

  function getDockItems(currentMode) {
    if (currentMode === 'general') {
      return [
        { page: 'dashboard', icon: 'home', label: t('navigation:homeShort'), tip: pageLabel('dashboard') },
        { page: 'library', icon: 'bookOpen', label: t('navigation:library'), tip: pageLabel('library') },
        { page: 'chats', icon: 'messageCircle', label: t('navigation:generalChats'), tip: pageLabel('chats') },
        { page: 'notes', icon: 'fileText', label: t('navigation:notesShort'), tip: pageLabel('notes') },
        { page: 'history', icon: 'clock', label: t('navigation:history'), tip: pageLabel('history') },
      ]
    }
    const studioLabel = lastStudioPage ? pageLabel(lastStudioPage) : t('navigation:dockStudio')
    const studioIcon = lastStudioPage ? pageIconName(lastStudioPage) : 'layoutGrid'
    return [
      { page: 'dashboard', icon: 'home', label: t('navigation:homeShort'), tip: pageLabel('dashboard') },
      { page: 'library', icon: 'bookOpen', label: t('navigation:library'), tip: pageLabel('library') },
      { page: 'notes', icon: 'fileText', label: t('navigation:notesShort'), tip: pageLabel('notes') },
      { page: 'graph', icon: 'network', label: t('navigation:graphShort'), tip: pageLabel('graph') },
      { studio: true, icon: studioIcon, label: studioLabel, tip: studioLabel },
    ]
  }

  function buildDockNav(force = false) {
    const currentMode = mode()
    if (!force && lastDockMode === currentMode && dockNavCluster.childElementCount > 0) return
    lastDockMode = currentMode
    const items = getDockItems(currentMode)
    dockNavCluster.setAttribute('aria-label', t('navigation:tabs.label'))
    dockNavCluster.innerHTML = items.map(item => `
      <button type="button" class="dock-nav-item" ${item.studio ? `data-dock-studio data-recent-studio="${lastStudioPage || ''}" draggable="${Boolean(lastStudioPage)}" aria-haspopup="menu" aria-expanded="false"` : `data-dock-page="${item.page}" draggable="true"`} aria-label="${item.tip}">
        <span class="dock-nav-icon" aria-hidden="true">${icon(item.icon, 16)}</span>
        <span class="dock-nav-label">${item.studio ? `<span class="dock-studio-label-text">${item.label}</span><span class="dock-caret" data-dock-studio-caret aria-hidden="true">▾</span>` : item.label}</span>
        <span class="dock-nav-tip" aria-hidden="true">${item.tip}</span>
      </button>
    `).join('')
    dockNavIndicator?.sync(false)
  }

  function dockButtonPage(button) {
    if (!button) return null
    if (button.dataset.dockPage) return button.dataset.dockPage
    if (button.hasAttribute('data-dock-studio')) return button.dataset.recentStudio || lastStudioPage || null
    return null
  }

  const armDockPointerDown = event => {
    if (event.button !== 0) return
    const btn = event.target.closest('.dock-nav-item, .dock-studio-item')
    if (btn && dockButtonPage(btn)) armPointerDown?.()
  }
  dockNavCluster.addEventListener('pointerdown', armDockPointerDown)
  dockNavCluster.addEventListener('mousedown', armDockPointerDown)
  dockNavCluster.addEventListener('dragstart', event => {
    const btn = event.target.closest('.dock-nav-item')
    const page = dockButtonPage(btn)
    if (!btn || !page) {
      event.preventDefault()
      return
    }
    closeStudioMenu(true)
    beginExternalDrag?.({
      id: `page:${page}`,
      kind: 'page',
      target: page,
      title: pageLabel(page),
      origin: 'dock-nav',
    }, event, btn)
  })
  dockNavCluster.addEventListener('dragend', () => endExternalDrag?.())
  dockNavCluster.addEventListener('contextmenu', event => {
    const btn = event.target.closest('.dock-nav-item')
    const page = dockButtonPage(btn)
    if (!btn || !page) return
    event.preventDefault()
    closeStudioMenu(true)
    openContextMenu?.({
      id: `page:${page}`,
      kind: 'page',
      target: page,
      title: pageLabel(page),
      isNavShortcut: true,
    }, { x: event.clientX, y: event.clientY, anchor: btn })
  })

  dockStudioMenu.addEventListener('pointerdown', armDockPointerDown)
  dockStudioMenu.addEventListener('mousedown', armDockPointerDown)
  dockStudioMenu.addEventListener('dragstart', event => {
    const item = event.target.closest('.dock-studio-item[data-dock-page]')
    if (!item) return
    const page = item.dataset.dockPage
    studioDragging = true
    beginExternalDrag?.({
      id: `page:${page}`,
      kind: 'page',
      target: page,
      title: pageLabel(page),
      origin: 'dock-studio',
    }, event, item)
    requestAnimationFrame(() => {
      if (studioDragging) dockStudioMenu.classList.add('is-drag-hidden')
    })
  })
  dockStudioMenu.addEventListener('dragend', () => {
    studioDragging = false
    dockStudioMenu.classList.remove('is-drag-hidden')
    closeStudioMenu(true)
    endExternalDrag?.()
  })
  dockStudioMenu.addEventListener('contextmenu', event => {
    const item = event.target.closest('.dock-studio-item[data-dock-page]')
    if (!item) return
    const page = item.dataset.dockPage
    event.preventDefault()
    closeStudioMenu(true)
    openContextMenu?.({
      id: `page:${page}`,
      kind: 'page',
      target: page,
      title: pageLabel(page),
      isNavShortcut: true,
    }, { x: event.clientX, y: event.clientY, anchor: dockNavCluster.querySelector('[data-dock-studio]') || item })
  })

  dockNavCluster.addEventListener('click', event => {
    const studioBtn = event.target.closest('[data-dock-studio]')
    if (studioBtn) {
      event.stopPropagation()
      const action = resolveDockStudioClickAction({
        lastStudioPage,
        activePage: lastActivePage,
        activeIsDocument: lastActiveIsDocument,
        hasDocTabs: document.body.classList.contains('dock-has-doc-tabs'),
        clickedCaret: Boolean(event.target.closest('[data-dock-studio-caret]')),
        menuOpen: !dockStudioMenu.hidden && dockStudioMenu.classList.contains('is-open'),
      })
      if (action === 'navigate-recent') {
        closeStudioMenu(true)
        openPage(lastStudioPage)
      } else {
        toggleStudioMenu(studioBtn)
      }
      return
    }
    const pageBtn = event.target.closest('[data-dock-page]')
    if (pageBtn) {
      closeStudioMenu()
      openPage(pageBtn.dataset.dockPage)
    }
  })

  dockNavCluster.addEventListener('contextmenu', event => {
    const studioBtn = event.target.closest('[data-dock-studio]')
    // With a recent Studio page the listener above has opened the tab menu of that page.
    if (!studioBtn || event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    toggleStudioMenu(studioBtn)
  })

  dockNavCluster.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown') return
    const studioBtn = event.target.closest('[data-dock-studio]')
    if (!studioBtn) return
    event.preventDefault()
    if (dockStudioMenu.hidden || !dockStudioMenu.classList.contains('is-open')) {
      toggleStudioMenu(studioBtn)
    }
    dockStudioMenu.querySelector('.dock-studio-item')?.focus()
  })

  dockStudioMenu.addEventListener('click', event => {
    const item = event.target.closest('[data-dock-page]')
    if (!item) return
    const nextPage = item.dataset.dockPage
    if (STUDIO_PAGES.includes(nextPage)) {
      lastStudioPage = nextPage
      saveLastStudioPage(nextPage)
      syncStudioButton()
    }
    closeStudioMenu()
    openPage(nextPage)
  })

  dockBrand.addEventListener('click', event => {
    if (event.target.closest('[data-dock-home]')) {
      const decision = resolveDockBrandClickAction({
        hasDocTabs: document.body.classList.contains('dock-has-doc-tabs'),
        currentMode: mode(),
        modePillHidden: isModePillHiddenByViewport(),
        generalModeAvailable: isGeneralModeAvailable(),
      })
      if (decision.action === 'switch-mode' && decision.targetMode) {
        closeStudioMenu(true)
        document.querySelector(`#workspace-mode-switch [data-workspace-mode="${decision.targetMode}"]`)?.click()
        return
      }
      openPage('dashboard')
      return
    }
    const modeBtn = event.target.closest('[data-dock-mode]')
    if (modeBtn) {
      document.querySelector(`#workspace-mode-switch [data-workspace-mode="${modeBtn.dataset.dockMode}"]`)?.click()
    }
  })

  dockRightUtils.querySelector('[data-dock-cmd]')?.addEventListener('click', () => openCommandSearch?.())
  dockRightUtils.querySelector('[data-dock-theme]')?.addEventListener('click', () => {
    document.getElementById('sidebar-theme-toggle-btn')?.click()
  })
  dockRightUtils.querySelector('[data-dock-settings]')?.addEventListener('click', () => {
    document.getElementById('sidebar-settings-btn')?.click()
  })
  dockRightUtils.querySelector('[data-dock-logout]')?.addEventListener('click', () => {
    document.getElementById('sidebar-logout-btn')?.click()
  })

  // ── 2. Arc Spatial Rail Chrome (data-ui-layout="arc") ───────
  const arcCmdBtn = document.createElement('button')
  arcCmdBtn.type = 'button'
  arcCmdBtn.id = 'arc-quick-jump-btn'
  arcCmdBtn.className = 'arc-cmd-btn'
  arcCmdBtn.innerHTML = `
    <span class="arc-cmd-left">${icon('search', 14, 'aria-hidden="true"')}<span class="arc-cmd-label"></span></span>
    <kbd class="arc-cmd-kbd">⌘K</kbd>
  `
  arcCmdBtn.addEventListener('click', () => openCommandSearch?.())

  const arcOpenDocs = document.createElement('div')
  arcOpenDocs.id = 'arc-open-docs'
  arcOpenDocs.className = 'arc-open-docs'
  arcOpenDocs.hidden = true
  arcOpenDocs.innerHTML = `
    <div class="arc-section-heading arc-open-docs-heading"></div>
    <div class="arc-open-docs-list" role="tablist"></div>
  `
  const arcOpenDocsList = arcOpenDocs.querySelector('.arc-open-docs-list')
  const arcDocsIndicator = bindSlidingIndicator(arcOpenDocsList, {
    itemSelector: '.arc-doc-tab',
    variant: 'pill',
    indicatorClass: 'ui-sliding-arc-doc',
    duration: 0.22,
  })

  const sidebarNav = sidebar.querySelector('#app-sidebar-nav')
  if (sidebarNav) {
    sidebar.insertBefore(arcCmdBtn, sidebarNav)
    sidebar.insertBefore(arcOpenDocs, sidebarNav)

    const readHeading = document.createElement('div')
    readHeading.className = 'arc-nav-section-label'
    readHeading.dataset.arcSection = 'read'
    const studioHeading = document.createElement('div')
    studioHeading.className = 'arc-nav-section-label'
    studioHeading.dataset.arcSection = 'studio'
    const libraryBtn = sidebarNav.querySelector('[data-page="library"]')
    const notesBtn = sidebarNav.querySelector('[data-page="notes"]')
    const historyBtn = sidebarNav.querySelector('[data-page="history"]')
    if (libraryBtn && notesBtn) libraryBtn.after(notesBtn)
    if (notesBtn && historyBtn) notesBtn.after(historyBtn)
    sidebarNav.prepend(readHeading)
    const chatsBtn = sidebarNav.querySelector('[data-page="chats"]')
    if (chatsBtn) sidebarNav.insertBefore(studioHeading, chatsBtn)
    else sidebarNav.append(studioHeading)
  }

  let lastTabsSnapshot = []
  let arcDropEl = null
  let arcDropAction = null

  function isArcLayout() {
    return document.body?.dataset?.uiLayout === 'arc' && !document.body?.classList?.contains('minimal-ui')
  }
  function tabDisplayTitle(tab) {
    return tab.kind === 'page' ? pageLabel(tab.target) : tab.title
  }
  function tabDisplayIcon(tab) {
    return tab.kind === 'document' ? 'fileText' : pageIconName(tab.target)
  }
  function clearArcDropIndicator() {
    arcDropEl?.classList.remove('drop-split-left', 'drop-split-right', 'drop-split-slot', 'drop-before-y', 'drop-after-y')
    arcDropEl = null
    arcDropAction = null
  }
  function syncArcNavDraggable() {
    if (!sidebarNav) return
    const enable = isArcLayout()
    sidebarNav.querySelectorAll('.sidebar-nav-item[data-page]').forEach(btn => {
      btn.draggable = enable
    })
  }

  arcOpenDocs.addEventListener('click', event => {
    const closeBtn = event.target.closest('[data-arc-close-tab]')
    if (closeBtn) {
      event.stopPropagation()
      const targetId = closeBtn.dataset.arcCloseTab
      if (closeBtn.closest('.arc-split-half') && closeSplitHalf) closeSplitHalf(targetId)
      else closeTab(targetId)
      return
    }
    const tabBtn = event.target.closest('[data-arc-tab]')
    if (tabBtn) activateTab(tabBtn.dataset.arcTab)
  })

  const armArcDocPointerDown = event => {
    if (event.button !== 0 || event.target.closest('.arc-doc-close')) return
    if (event.target.closest('.arc-split-half, .arc-doc-tab')) armPointerDown?.()
  }
  arcOpenDocsList.addEventListener('pointerdown', armArcDocPointerDown)
  arcOpenDocsList.addEventListener('mousedown', armArcDocPointerDown)
  arcOpenDocsList.addEventListener('dragstart', event => {
    if (event.target.closest('.arc-doc-close')) {
      event.preventDefault()
      return
    }
    const item = event.target.closest('.arc-split-half, .arc-doc-tab')
    if (!item) return
    const tabId = item.dataset.arcTab
    const tab = lastTabsSnapshot.find(entry => entry.id === tabId)
    beginExternalDrag?.({
      id: tabId,
      kind: tab?.kind || (tabId.startsWith('page:') ? 'page' : 'document'),
      target: tab?.target || tabId.split(':').slice(1).join(':'),
      title: tab ? tabDisplayTitle(tab) : item.title || '',
      origin: item.classList.contains('arc-split-half') ? 'split-half' : 'arc-doc',
      fromPairId: item.dataset.pairId || null,
    }, event, item)
  })
  arcOpenDocsList.addEventListener('dragend', () => {
    clearArcDropIndicator()
    endExternalDrag?.()
  })
  arcOpenDocsList.addEventListener('dragover', event => {
    const source = getDragSource?.()
    if (!source) return
    const halfEl = event.target.closest('.arc-split-half')
    if (halfEl && arcOpenDocsList.contains(halfEl)) {
      if (halfEl.dataset.arcTab === source.id) { clearArcDropIndicator(); return }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      clearArcDropIndicator()
      arcDropEl = halfEl
      halfEl.classList.add('drop-split-slot')
      arcDropAction = {
        type: 'replace-slot',
        pairId: halfEl.dataset.pairId,
        side: halfEl.dataset.splitSide,
      }
      return
    }
    const docEl = event.target.closest('.arc-doc-tab')
    if (docEl && arcOpenDocsList.contains(docEl)) {
      if (docEl.dataset.arcTab === source.id) { clearArcDropIndicator(); return }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      clearArcDropIndicator()
      const allowReorder = source.origin === 'arc-doc'
        || (source.origin === 'split-half' && source.kind === 'document')
      const { mode: dropMode } = classifyVerticalTabDrop({
        clientX: event.clientX,
        clientY: event.clientY,
        rect: docEl.getBoundingClientRect(),
        allowReorder,
      })
      arcDropEl = docEl
      if (dropMode === 'split-left' || dropMode === 'split-right') {
        docEl.classList.add(dropMode === 'split-left' ? 'drop-split-left' : 'drop-split-right')
        arcDropAction = {
          type: 'pair-with',
          companionId: docEl.dataset.arcTab,
          side: dropMode === 'split-left' ? 'left' : 'right',
        }
      } else {
        docEl.classList.add(dropMode === 'reorder-before' ? 'drop-before-y' : 'drop-after-y')
        const rows = [...arcOpenDocsList.children].filter(el => el.matches?.('.arc-doc-tab, .arc-split-pair'))
        const idx = rows.indexOf(docEl)
        const nextRow = dropMode === 'reorder-before' ? docEl : rows[idx + 1]
        const beforeId = nextRow?.dataset.arcTab || nextRow?.querySelector?.('[data-arc-tab]')?.dataset.arcTab
        arcDropAction = { type: 'reorder', beforeId }
      }
      return
    }
    clearArcDropIndicator()
  })
  arcOpenDocsList.addEventListener('dragleave', event => {
    if (!arcOpenDocsList.contains(event.relatedTarget)) clearArcDropIndicator()
  })
  arcOpenDocsList.addEventListener('drop', event => {
    const source = getDragSource?.()
    const action = arcDropAction
    if (!source || !action) return
    event.preventDefault()
    clearArcDropIndicator()
    endExternalDrag?.({ render: false })
    if (action.type === 'replace-slot') {
      splitWithTarget?.(source, action.side, { targetPairId: action.pairId })
    } else if (action.type === 'pair-with') {
      splitWithTarget?.(source, action.side, { companionId: action.companionId })
    } else if (action.type === 'reorder') {
      reorderOrUnbindTab?.(source.id, action.beforeId)
    }
  })
  arcOpenDocsList.addEventListener('contextmenu', event => {
    const item = event.target.closest('.arc-split-half, .arc-doc-tab')
    if (!item) return
    const tabId = item.dataset.arcTab
    const tab = lastTabsSnapshot.find(entry => entry.id === tabId)
    if (!tab) return
    event.preventDefault()
    openContextMenu?.({
      id: tab.id,
      kind: tab.kind,
      target: tab.target,
      title: tabDisplayTitle(tab),
      isNavShortcut: false,
      pairId: item.dataset.pairId || null,
    }, { x: event.clientX, y: event.clientY, anchor: item })
  })

  if (sidebarNav) {
    const armArcNavPointerDown = event => {
      if (!isArcLayout() || event.button !== 0) return
      if (event.target.closest('.sidebar-nav-item[data-page]')) armPointerDown?.()
    }
    sidebarNav.addEventListener('pointerdown', armArcNavPointerDown)
    sidebarNav.addEventListener('mousedown', armArcNavPointerDown)
    sidebarNav.addEventListener('dragstart', event => {
      if (!isArcLayout()) return
      const navEl = event.target.closest('.sidebar-nav-item[data-page]')
      if (!navEl) return
      const page = navEl.dataset.page
      beginExternalDrag?.({
        id: `page:${page}`,
        kind: 'page',
        target: page,
        title: pageLabel(page),
        origin: 'arc-nav',
      }, event, navEl)
    })
    sidebarNav.addEventListener('dragend', () => {
      clearArcDropIndicator()
      endExternalDrag?.()
    })
    sidebarNav.addEventListener('dragover', event => {
      const source = getDragSource?.()
      if (!isArcLayout() || !source) return
      const navEl = event.target.closest('.sidebar-nav-item[data-page]')
      if (!navEl || !sidebarNav.contains(navEl)) { clearArcDropIndicator(); return }
      const targetId = `page:${navEl.dataset.page}`
      if (targetId === source.id) { clearArcDropIndicator(); return }
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      clearArcDropIndicator()
      const { mode: dropMode } = classifyVerticalTabDrop({
        clientX: event.clientX,
        clientY: event.clientY,
        rect: navEl.getBoundingClientRect(),
        allowReorder: false,
      })
      arcDropEl = navEl
      navEl.classList.add(dropMode === 'split-left' ? 'drop-split-left' : 'drop-split-right')
      arcDropAction = {
        type: 'pair-with',
        companionId: targetId,
        side: dropMode === 'split-left' ? 'left' : 'right',
      }
    })
    sidebarNav.addEventListener('dragleave', event => {
      if (!sidebarNav.contains(event.relatedTarget)) clearArcDropIndicator()
    })
    sidebarNav.addEventListener('drop', event => {
      const source = getDragSource?.()
      const action = arcDropAction
      if (!isArcLayout() || !source || !action || action.type !== 'pair-with') return
      event.preventDefault()
      clearArcDropIndicator()
      endExternalDrag?.({ render: false })
      splitWithTarget?.(source, action.side, { companionId: action.companionId })
    })
    sidebarNav.addEventListener('contextmenu', event => {
      if (!isArcLayout()) return
      const navEl = event.target.closest('.sidebar-nav-item[data-page]')
      if (!navEl) return
      const page = navEl.dataset.page
      event.preventDefault()
      openContextMenu?.({
        id: `page:${page}`,
        kind: 'page',
        target: page,
        title: pageLabel(page),
        isNavShortcut: true,
      }, { x: event.clientX, y: event.clientY, anchor: navEl })
    })
  }

  // Arc footer AI assistant proxy (since topnav is hidden in Arc)
  const sidebarFooter = sidebar.querySelector('.app-sidebar-footer')
  const arcAiBtn = document.createElement('button')
  arcAiBtn.type = 'button'
  arcAiBtn.id = 'arc-ai-toggle-btn'
  arcAiBtn.className = 'sidebar-nav-item arc-only-footer-btn'
  arcAiBtn.innerHTML = `
    <span class="sidebar-nav-icon">${icon('assistant', 16, 'aria-hidden="true"')}</span>
    <span class="sidebar-nav-label"></span>
    <span class="sidebar-tooltip"></span>
  `
  arcAiBtn.addEventListener('click', () => document.getElementById('ai-panel-toggle')?.click())
  if (sidebarFooter) sidebarFooter.prepend(arcAiBtn)

  // ── 3. Sync Labels, Theme Icons & Live Tab State ────────────
  function syncStaticLabels() {
    dockRightUtils.querySelector('[data-dock-cmd]').title = t('navigation:arcQuickJump')
    dockRightUtils.querySelector('[data-dock-theme]').title = t('navigation:theme')
    dockRightUtils.querySelector('[data-dock-theme]').setAttribute('aria-label', t('navigation:theme'))
    dockRightUtils.querySelector('[data-dock-settings]').title = t('navigation:settings')
    dockRightUtils.querySelector('[data-dock-settings]').setAttribute('aria-label', t('navigation:settings'))
    const dockLogoutBtn = dockRightUtils.querySelector('[data-dock-logout]')
    if (dockLogoutBtn) {
      dockLogoutBtn.title = t('navigation:logout')
      dockLogoutBtn.setAttribute('aria-label', t('navigation:logout'))
    }
    dockBrand.querySelector('.dock-mode-pill').setAttribute('aria-label', t('navigation:workspaceMode'))
    dockBrand.querySelector('[data-dock-mode="research"]').textContent = t('navigation:research')
    dockBrand.querySelector('[data-dock-mode="general"]').textContent = t('navigation:generalDocuments')

    arcCmdBtn.querySelector('.arc-cmd-label').textContent = t('navigation:arcQuickJump')
    arcOpenDocs.querySelector('.arc-open-docs-heading').textContent = t('navigation:arcOpenDocs')
    const readHeading = sidebar.querySelector('[data-arc-section="read"]')
    const studioHeading = sidebar.querySelector('[data-arc-section="studio"]')
    if (readHeading) readHeading.textContent = t('navigation:arcSectionRead')
    if (studioHeading) studioHeading.textContent = t('navigation:arcSectionStudio')
    arcAiBtn.querySelector('.sidebar-nav-label').textContent = t('navigation:aiAssistant')
    arcAiBtn.querySelector('.sidebar-tooltip').textContent = t('navigation:aiAssistant')
    syncBrandModeButton()
    buildDockNav(true)
  }

  function syncThemeIcon() {
    const isLight = document.body.classList.contains('light-theme')
    const slot = dockRightUtils.querySelector('.dock-theme-icon')
    if (slot) slot.innerHTML = icon(isLight ? 'moon' : 'sun', 15, 'aria-hidden="true"')
  }

  function syncModePills() {
    const currentMode = mode()
    const modeChanged = lastBrandMode !== null && lastBrandMode !== currentMode
    lastBrandMode = currentMode
    dockBrand.querySelectorAll('[data-dock-mode]').forEach(btn => {
      btn.setAttribute('aria-selected', String(btn.dataset.dockMode === currentMode))
    })
    dockModeIndicator?.sync(true)
    syncBrandModeButton()
    if (modeChanged && document.body.classList.contains('dock-has-doc-tabs')) {
      triggerModeSwitchPulse()
    }
    const studioHeading = sidebar.querySelector('[data-arc-section="studio"]')
    if (studioHeading) studioHeading.hidden = currentMode === 'general'
  }

  function syncTabs({
    tabs = [],
    activeTabId = null,
    split = null,
    splitPairs = [],
    activeSplitPairId = null,
    activeViewSplit = null,
  } = {}) {
    lastTabsSnapshot = tabs
    buildDockNav(false)
    syncModePills()
    syncThemeIcon()
    syncArcNavDraggable()

    const docTabs = tabs.filter(tab => tab.kind === 'document')
    const activeTab = tabs.find(tab => tab.id === activeTabId) || null
    const hasCapsuleItems = docTabs.length > 0 || splitPairs.length > 0
    lastActiveIsDocument = activeTab?.kind === 'document'
    if (activeTab?.kind === 'page') {
      lastActivePage = activeTab.target
      if (STUDIO_PAGES.includes(activeTab.target)) {
        lastStudioPage = activeTab.target
        saveLastStudioPage(activeTab.target)
        syncStudioButton()
      }
    }

    const hadDocTabs = document.body.classList.contains('dock-has-doc-tabs')
    const shouldAnimateMerge = initializedTabSync && !hadDocTabs && hasCapsuleItems
    const pillBoxBeforeMerge = shouldAnimateMerge ? measureBoxInBrand(dockModePill) : null
    const logoBoxBeforeMerge = shouldAnimateMerge ? measureBoxInBrand(dockBrandLogo) : null
    initializedTabSync = true

    document.body.classList.toggle('dock-has-doc-tabs', hasCapsuleItems)
    shell.classList.toggle('dock-has-doc-tabs', hasCapsuleItems)
    if (hadDocTabs !== hasCapsuleItems) closeStudioMenu(true)
    syncBrandModeButton()
    if (shouldAnimateMerge && pillBoxBeforeMerge && logoBoxBeforeMerge && dockBrandBtn?.dataset.brandAction === 'switch-mode') {
      playModeMergeAnimation(pillBoxBeforeMerge, logoBoxBeforeMerge)
    } else if (hadDocTabs && !hasCapsuleItems) {
      cancelModeMergeAnimation()
    }

    const companionPage = activeViewSplit
      ? [activeViewSplit.leftId, activeViewSplit.rightId]
          .filter(id => id !== activeTabId && id.startsWith('page:'))
          .map(id => id.slice(5))[0] || null
      : null

    dockNavCluster.querySelectorAll('[data-dock-page]').forEach(btn => {
      const isCurrent = !lastActiveIsDocument && btn.dataset.dockPage === lastActivePage
      btn.classList.toggle('active', isCurrent)
      btn.classList.toggle('in-active-split', Boolean(companionPage && btn.dataset.dockPage === companionPage))
    })
    const studioBtn = dockNavCluster.querySelector('[data-dock-studio]')
    if (studioBtn) {
      studioBtn.classList.toggle('active', !lastActiveIsDocument && STUDIO_PAGES.includes(lastActivePage))
      studioBtn.classList.toggle('in-active-split', Boolean(companionPage && STUDIO_PAGES.includes(companionPage)))
    }
    dockNavIndicator?.sync(hadDocTabs === hasCapsuleItems)
    if (hadDocTabs !== hasCapsuleItems) dockModeIndicator?.sync(false)

    const entries = buildVisualTabEntries(tabs, splitPairs, { includeStandalonePages: false })
    arcOpenDocs.hidden = entries.length === 0
    const arcList = arcOpenDocsList
    if (arcList) {
      const entryKey = entry => (entry.type === 'pair' ? entry.pair.id : entry.tab.id)
      const existingItems = [...arcList.children].filter(el => el.matches?.('.arc-doc-tab, .arc-split-pair'))
      const sameOrder = existingItems.length === entries.length
        && existingItems.every((el, idx) => el.dataset.arcKey === entryKey(entries[idx]))

      const renderArcDocRow = (row, tab, isActive, pane) => {
        row.className = `arc-doc-tab ${isActive ? 'active' : ''}`
        row.dataset.arcKey = tab.id
        row.dataset.arcTab = tab.id
        row.draggable = true
        row.title = tab.title
        row.innerHTML = `
          <span class="arc-doc-icon">${icon('fileText', 14, 'aria-hidden="true"')}</span>
          <span class="arc-doc-title"></span>
          ${pane ? `<span class="arc-doc-pane">${pane}</span>` : ''}
          ${tab.status ? `<span class="workspace-tab-status ${tab.status}">${icon(tab.status === 'busy' ? 'refreshCw' : tab.status === 'error' ? 'alertTriangle' : 'checkCircle', 11, 'aria-hidden="true"')}</span>` : ''}
          <button type="button" class="arc-doc-close">×</button>
        `
        row.querySelector('.arc-doc-title').textContent = tab.title
        const closeBtn = row.querySelector('.arc-doc-close')
        if (closeBtn) {
          closeBtn.dataset.arcCloseTab = tab.id
          closeBtn.setAttribute('aria-label', t('navigation:tabs.close', { title: tab.title }))
        }
      }

      const renderArcPairRow = (row, entry) => {
        const { pair, leftTab, rightTab } = entry
        const isPairActive = pair.id === activeSplitPairId
        const leftTitle = tabDisplayTitle(leftTab)
        const rightTitle = tabDisplayTitle(rightTab)
        row.className = `arc-split-pair${isPairActive ? ' is-active-pair' : ''}`
        row.dataset.arcKey = pair.id
        row.dataset.pairId = pair.id
        row.setAttribute('role', 'group')
        row.setAttribute('aria-label', t('navigation:tabs.splitPairLabel', { left: leftTitle, right: rightTitle }))
        row.title = `${leftTitle} | ${rightTitle}`

        const renderHalf = (tab, side) => {
          const halfTitle = tabDisplayTitle(tab)
          const isFocusedHalf = isPairActive && activeTabId === tab.id
          const half = document.createElement('div')
          half.className = 'arc-split-half'
            + (isFocusedHalf ? ' active' : '')
            + (isPairActive ? ' pane-active' : '')
            + (isPairActive && !isFocusedHalf ? ' split-companion' : '')
          half.dataset.arcTab = tab.id
          half.dataset.pairId = pair.id
          half.dataset.splitSide = side
          half.draggable = true
          half.title = halfTitle
          half.setAttribute('role', 'tab')
          half.setAttribute('aria-selected', String(isFocusedHalf))
          half.setAttribute('aria-label', halfTitle)
          half.innerHTML = `
            <span class="arc-doc-icon">${icon(tabDisplayIcon(tab), 13, 'aria-hidden="true"')}</span>
            <span class="arc-doc-title"></span>
            ${tab.status ? `<span class="workspace-tab-status ${tab.status}">${icon(tab.status === 'busy' ? 'refreshCw' : tab.status === 'error' ? 'alertTriangle' : 'checkCircle', 10, 'aria-hidden="true"')}</span>` : ''}
            <button type="button" class="arc-doc-close">×</button>
          `
          half.querySelector('.arc-doc-title').textContent = halfTitle
          const closeBtn = half.querySelector('.arc-doc-close')
          if (closeBtn) {
            closeBtn.dataset.arcCloseTab = tab.id
            closeBtn.setAttribute('aria-label', t('navigation:tabs.close', { title: halfTitle }))
          }
          return half
        }

        row.replaceChildren(renderHalf(leftTab, 'left'), renderHalf(rightTab, 'right'))
      }

      if (sameOrder) {
        entries.forEach((entry, idx) => {
          const row = existingItems[idx]
          if (entry.type === 'pair') {
            renderArcPairRow(row, entry)
          } else {
            const tab = entry.tab
            const isActive = tab.id === activeTabId && !activeSplitPairId
            const pane = split ? (split.leftActiveId === tab.id ? 'L' : split.rightActiveId === tab.id ? 'R' : '') : ''
            const statusEl = row.querySelector('.workspace-tab-status')
            const statusMatches = statusEl ? Boolean(tab.status && statusEl.classList.contains(tab.status)) : !tab.status
            const paneEl = row.querySelector('.arc-doc-pane')
            const paneMatches = (paneEl?.textContent || '') === pane
            if (!statusMatches || !paneMatches || row.title !== tab.title) {
              renderArcDocRow(row, tab, isActive, pane)
            } else {
              row.classList.toggle('active', isActive)
            }
          }
        })
      } else {
        flipChildrenMove(arcList, () => {
          existingItems.forEach(el => el.remove())
          for (const entry of entries) {
            const row = document.createElement('div')
            if (entry.type === 'pair') {
              renderArcPairRow(row, entry)
            } else {
              const tab = entry.tab
              const isActive = tab.id === activeTabId && !activeSplitPairId
              const pane = split ? (split.leftActiveId === tab.id ? 'L' : split.rightActiveId === tab.id ? 'R' : '') : ''
              renderArcDocRow(row, tab, isActive, pane)
            }
            arcList.append(row)
          }
        }, { itemSelector: '.arc-doc-tab, .arc-split-pair', keyAttr: 'data-arc-key', enterNew: true, duration: 200 })
      }
      arcDocsIndicator?.sync(sameOrder)
    }

    const aiToggle = document.getElementById('ai-panel-toggle')
    arcAiBtn.classList.toggle('active', Boolean(aiToggle?.getAttribute('aria-expanded') === 'true'))
  }

  window.addEventListener('easypaper:ui-layout-changed', () => syncArcNavDraggable())

  document.addEventListener('click', event => {
    if (!dockStudioMenu.hidden && !dockStudioMenu.contains(event.target) && !event.target.closest('[data-dock-studio]')) {
      closeStudioMenu()
    }
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeStudioMenu()
  })
  window.addEventListener('resize', () => {
    closeStudioMenu(true)
    syncBrandModeButton()
  })
  document.addEventListener('easypaper:locale-changed', () => syncStaticLabels())
  const themeObserver = new MutationObserver(() => syncThemeIcon())
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme-id'] })

  syncStaticLabels()
  syncThemeIcon()
  syncModePills()

  return {
    syncTabs,
    syncLabels: syncStaticLabels,
  }
}
