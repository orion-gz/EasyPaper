import { icon } from './icons.js'
import { t } from './i18n.js'

let activeMenu = null

export function buildTabContextMenuItems(context = {}) {
  const {
    layout = 'classic',
    kind = 'page',
    isNavShortcut = false,
    inSplit = false,
    splitSide = null,
    splitRatio = 0.5,
    canSplit = false,
    canMoveOtherPane = false,
    canRefresh = true,
    refreshBusy = false,
    canFind = false,
    canReopen = false,
    canClose = false,
    canCloseOthers = false,
  } = context

  const groups = []

  // Group 1: Split view controls
  const splitGroup = []
  if (inSplit) {
    splitGroup.push({
      type: 'item',
      action: 'unsplit',
      icon: 'unlink',
      label: t('navigation:tabs.unsplit'),
    })
    splitGroup.push({
      type: 'item',
      action: 'swap',
      icon: 'arrowLeftRight',
      label: t('navigation:tabs.splitSwap'),
    })
    if (Math.abs((Number(splitRatio) || 0.5) - 0.5) > 0.01) {
      splitGroup.push({
        type: 'item',
        action: 'reset-ratio',
        icon: 'columns',
        label: t('navigation:tabs.splitResetRatio'),
      })
    }
    if (layout === 'classic' && canMoveOtherPane) {
      splitGroup.push({
        type: 'item',
        action: 'move-other-pane',
        icon: splitSide === 'left' ? 'splitRight' : 'splitLeft',
        label: t('navigation:tabs.moveToOtherPane'),
      })
    }
  } else {
    splitGroup.push({
      type: 'item',
      action: 'split-left',
      icon: 'splitLeft',
      label: t('navigation:tabs.splitLeft'),
      disabled: !canSplit,
    })
    splitGroup.push({
      type: 'item',
      action: 'split-right',
      icon: 'splitRight',
      label: t('navigation:tabs.splitRight'),
      disabled: !canSplit,
    })
  }
  if (splitGroup.length) groups.push(splitGroup)

  // Group 2: Tab & document utilities
  const utilityGroup = []
  utilityGroup.push({
    type: 'item',
    action: 'refresh',
    icon: 'refreshCw',
    label: t('navigation:tabs.refreshTab'),
    disabled: !canRefresh || refreshBusy,
    title: refreshBusy ? t('navigation:tabs.refreshBusy') : '',
  })
  if (kind === 'document') {
    utilityGroup.push({
      type: 'item',
      action: 'find',
      icon: 'search',
      label: t('navigation:tabs.find'),
      disabled: !canFind,
    })
  }
  utilityGroup.push({
    type: 'item',
    action: 'ask-ai',
    icon: 'assistant',
    label: t('navigation:tabs.askAi'),
  })
  if (kind === 'document') {
    utilityGroup.push({
      type: 'item',
      action: 'copy-title',
      icon: 'copy',
      label: t('navigation:tabs.copyTitle'),
    })
  }
  if (utilityGroup.length) groups.push(utilityGroup)

  // Group 3: Tab management
  const tabGroup = []
  if (canReopen) {
    tabGroup.push({
      type: 'item',
      action: 'reopen',
      icon: 'undo2',
      label: t('navigation:tabs.reopenTab'),
    })
  }
  if (canClose && (!isNavShortcut || inSplit)) {
    tabGroup.push({
      type: 'item',
      action: 'close',
      icon: 'x',
      label: t('navigation:tabs.closeTab'),
      danger: false,
    })
  }
  if (canCloseOthers) {
    tabGroup.push({
      type: 'item',
      action: 'close-others',
      icon: 'minus',
      label: t('navigation:tabs.closeOtherTabs'),
    })
  }
  if (tabGroup.length) groups.push(tabGroup)

  const result = []
  groups.forEach((group, index) => {
    if (index > 0) result.push({ type: 'separator' })
    result.push(...group)
  })
  return result
}

export function closeWorkspaceTabMenu({ restoreFocus = false } = {}) {
  if (!activeMenu) return
  const { menu, anchor, cleanup } = activeMenu
  activeMenu = null
  cleanup()
  menu.remove()
  if (restoreFocus && anchor?.isConnected) anchor.focus?.({ preventScroll: true })
}

export function openWorkspaceTabMenu({ x = 0, y = 0, items = [], anchor = null, onAction = () => {} } = {}) {
  closeWorkspaceTabMenu()
  if (!items.length || typeof document === 'undefined') return { close: closeWorkspaceTabMenu }

  const menu = document.createElement('div')
  menu.className = 'library-context-menu workspace-tab-context-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', t('navigation:tabs.label'))

  for (const entry of items) {
    if (entry.type === 'separator') {
      const sep = document.createElement('div')
      sep.className = 'library-context-menu-separator'
      sep.setAttribute('role', 'separator')
      menu.append(sep)
      continue
    }
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `library-context-menu-item${entry.danger ? ' danger' : ''}`
    button.setAttribute('role', 'menuitem')
    button.tabIndex = -1
    button.dataset.action = entry.action
    button.disabled = Boolean(entry.disabled)
    if (entry.title) button.title = entry.title
    button.innerHTML = icon(entry.icon, 14, 'aria-hidden="true"')
    const span = document.createElement('span')
    span.textContent = entry.label
    button.append(span)
    menu.append(button)
  }

  document.body.append(menu)

  // Calibrate CSS style coordinates against viewport rect when documentElement.style.zoom is active.
  menu.style.left = menu.style.top = '0px'
  const origin = menu.getBoundingClientRect()
  menu.style.left = menu.style.top = '100px'
  const ratio = (menu.getBoundingClientRect().left - origin.left) / 100 || 1
  const margin = 8 * ratio
  const maxLeft = Math.max(margin, window.innerWidth - origin.width - margin)
  const maxTop = Math.max(margin, window.innerHeight - origin.height - margin)
  let targetX = x
  let targetY = y
  if (x === 0 && y === 0 && anchor?.getBoundingClientRect) {
    const anchorRect = anchor.getBoundingClientRect()
    if (anchorRect.width > 0 || anchorRect.height > 0) {
      targetX = anchorRect.left + Math.min(16 * ratio, anchorRect.width / 2)
      const belowY = anchorRect.bottom + 4 * ratio
      const aboveY = anchorRect.top - origin.height - 4 * ratio
      targetY = (belowY > maxTop && aboveY >= margin) ? aboveY : belowY
    }
  }
  const left = Math.max(margin, Math.min(targetX, maxLeft))
  const top = Math.max(margin, Math.min(targetY, maxTop))
  menu.style.left = `${(left - origin.left) / ratio}px`
  menu.style.top = `${(top - origin.top) / ratio}px`

  const enabledItems = () => [...menu.querySelectorAll('button:not(:disabled)')]
  enabledItems()[0]?.focus({ preventScroll: true })

  const onOutsidePointer = event => {
    if (!menu.contains(event.target)) closeWorkspaceTabMenu()
  }
  const onScroll = event => {
    if (!menu.contains(event.target)) closeWorkspaceTabMenu()
  }
  const onResize = () => closeWorkspaceTabMenu()
  const onWindowBlur = () => closeWorkspaceTabMenu()
  const onKeyDown = event => {
    const buttons = enabledItems()
    const index = buttons.indexOf(document.activeElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeWorkspaceTabMenu({ restoreFocus: true })
      return
    }
    if (event.key === 'Tab') {
      closeWorkspaceTabMenu({ restoreFocus: true })
      return
    }
    if (!buttons.length) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      buttons[(index + 1 + buttons.length) % buttons.length]?.focus({ preventScroll: true })
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      buttons[(index - 1 + buttons.length) % buttons.length]?.focus({ preventScroll: true })
    } else if (event.key === 'Home') {
      event.preventDefault()
      buttons[0]?.focus({ preventScroll: true })
    } else if (event.key === 'End') {
      event.preventDefault()
      buttons[buttons.length - 1]?.focus({ preventScroll: true })
    }
  }

  menu.addEventListener('contextmenu', event => event.preventDefault())
  menu.addEventListener('keydown', onKeyDown)
  menu.addEventListener('click', event => {
    const btn = event.target.closest('button:not(:disabled)')
    const action = btn?.dataset.action
    if (!action) return
    closeWorkspaceTabMenu()
    onAction(action)
  })

  document.addEventListener('pointerdown', onOutsidePointer, true)
  document.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', onResize)
  window.addEventListener('blur', onWindowBlur)

  activeMenu = {
    menu,
    anchor,
    cleanup() {
      document.removeEventListener('pointerdown', onOutsidePointer, true)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', onWindowBlur)
    },
  }

  return { close: closeWorkspaceTabMenu }
}
