import { findReadingAnchor } from './readingAnchor.js'
import { createReadingTrail } from './readingTrail.js'
import { readerFeatureEnabled, onReaderPreferences } from './readerPreferences.js'
import { applyTheme, THEME_TOKEN_NAMES } from './themes/themeEngine.js'
import { initUiStyleSync } from './themes/uiStyleEngine.js'
import { initUiLayoutSync } from './themes/workspaceLayoutEngine.js'
import { enableAutoAnimate, withoutAutoAnimate, bindSlidingIndicator, animateDirectionalReveal } from './interactiveUi.js'
import { installReaderTools } from './documentReaderTools.js'
import { sanitizeReading } from './workspaceTabsStore.js'
import { normalizeMemoColor, renderMemoMarkdownHtml } from './memoMarkdown.js'
import { applyKatexToElement } from './textFormat.js'
import { t, changeLocale, getLocale } from './i18n.js'
import { icon } from './icons.js'
import './styles/workspace-tabs.css'

export const isDocumentRuntime = window.parent !== window && new URLSearchParams(location.search).get('documentRuntime') === '1'
export function notifyWorkspace(type, payload) {
  if (isDocumentRuntime) window.parent.postMessage({ channel: 'easypaper-document', type, payload }, location.origin)
}

export async function syncParentAppearance() {
  if (!isDocumentRuntime) return
  try {
    const host = window.parent?.document
    if (!host?.body || !host.defaultView) return
    const light = host.body.classList.contains('light-theme')
    document.body.classList.toggle('light-theme', light)
    document.body.classList.toggle('minimal-ui', host.body.classList.contains('minimal-ui'))
    if (host.body.dataset.uiStyle) document.body.dataset.uiStyle = host.body.dataset.uiStyle
    else delete document.body.dataset.uiStyle
    if (host.body.dataset.uiLayout) document.body.dataset.uiLayout = host.body.dataset.uiLayout
    else delete document.body.dataset.uiLayout
    const computed = host.defaultView.getComputedStyle(host.body)
    applyTheme(document.body, {
      id: host.body.dataset.themeId || '',
      scheme: light ? 'light' : 'dark',
      tokens: Object.fromEntries(THEME_TOKEN_NAMES.map(name => [name, computed.getPropertyValue(`--${name}`).trim()])),
      picked: (host.body.dataset.themePicked || '').split(' '),
    })
    const hostLocale = host.documentElement?.lang
    if (hostLocale && getLocale() !== hostLocale) await changeLocale(hostLocale)
  } catch {}
}

if (isDocumentRuntime) {
  window.__easypaperSyncAppearance = syncParentAppearance
}

export function installDocumentRuntime(adapter) {
  const $ = id => document.getElementById(id)
  document.body.classList.add('document-workspace-runtime')
  initUiStyleSync(document)
  initUiLayoutSync(document)
  const viewer = $('viewer-screen')
  viewer.classList.add('document-workspace-loading')
  const scroll = $('viewer-scroll-container')
  scroll.tabIndex = 0
  scroll.setAttribute('role', 'region')
  scroll.setAttribute('aria-label', t('navigation:tabs.content'))
  scroll.dataset.i18nAriaLabel = 'navigation:tabs.content'
  const sidebar = $('chat-sidebar')
  const outline = $('outline-sidebar')
  viewer.append(sidebar, $('chat-resizer'))
  let active = true
  let panel = 'notes'
  let navigation = 'outline'
  let desiredOpen = { panel: false, outline: false }
  let restoring = false
  let generation = 0
  let lastStatus = ''
  let lastSnapshot = ''
  let suspendedSnapshot = null
  let snapshotTimer
  let readerTools
  const trail = createReadingTrail()
  let returning = false
  const returnButton = document.createElement('button')
  returnButton.type = 'button'; returnButton.id = 'reader-return'; returnButton.hidden = true
  const syncReturn = () => {
    returnButton.hidden = !readerFeatureEnabled('referenceReturn') || !trail.last
    if (trail.last) returnButton.textContent = t('viewer:comfort.returnPage', { page: trail.last.page })
  }
  const stopReturnPreferences = onReaderPreferences(() => {
    if (!readerFeatureEnabled('referenceReturn')) trail.clear()
    syncReturn()
  })
  returnButton.addEventListener('click', async () => {
    if (returning || !readerFeatureEnabled('referenceReturn')) return
    const previous = trail.pop()
    if (!previous) return
    returning = true; returnButton.disabled = true
    try { await runtime.restore(previous, { force: true }) }
    finally { returning = false; returnButton.disabled = false; syncReturn(); scroll.focus({ preventScroll: true }) }
  })
  let refreshing = false
  const resumeNotice = document.createElement('button')
  resumeNotice.type = 'button'; resumeNotice.id = 'reader-resume-notice'; resumeNotice.hidden = true
  let resumeTimer
  resumeNotice.addEventListener('click', () => { adapter.goToPage(1); resumeNotice.hidden = true })
  onReaderPreferences(() => { if (!readerFeatureEnabled('restoreReading')) resumeNotice.hidden = true })
  const initialDefaultZoom = localStorage.getItem('easypaper_default_zoom') || '1.5'

  const tabs = document.createElement('div')
  tabs.className = 'document-panel-tabs'
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', t('navigation:tabs.tools'))
  const list = document.createElement('div')
  list.id = 'document-resource-list'
  list.className = 'document-resource-list'
  list.setAttribute('role', 'tabpanel')
  sidebar.prepend(tabs)
  sidebar.append(list)
  enableAutoAnimate(list)
  enableAutoAnimate($('outline-content'))
  function syncListChildren(nextNodes) {
    const keep = new Set(nextNodes)
    for (const child of [...list.children]) {
      if (!keep.has(child)) child.remove()
    }
    nextNodes.forEach((node, index) => {
      if (list.children[index] !== node) list.insertBefore(node, list.children[index] || null)
    })
  }
  function updateMemoCard(card, item, page, navigate) {
    const color = normalizeMemoColor(item.color)
    card.className = `document-resource document-resource-memo color-${color}`
    card.dataset.color = color
    if (item.id) card.dataset.memoId = String(item.id)
    card._navigate = navigate

    let top = card.querySelector(':scope > .document-resource-top')
    let body = card.querySelector(':scope > .document-resource-markdown')
    if (!top || !body) {
      card.replaceChildren()
      top = document.createElement('div')
      top.className = 'document-resource-top'
      const jump = document.createElement('button')
      jump.type = 'button'
      jump.className = 'document-resource-jump'
      const dot = document.createElement('span')
      dot.setAttribute('aria-hidden', 'true')
      const label = document.createElement('small')
      jump.append(dot, label)
      top.append(jump)
      body = document.createElement('div')
      body.className = 'document-resource-markdown floating-memo-render'
      card.append(top, body)
      card.addEventListener('click', event => {
        if (event.target.closest('a[href]')) return
        card._navigate?.()
      })
    }

    const dot = top.querySelector('span')
    dot.className = `document-resource-color-dot color-${color}`
    top.querySelector('small').textContent = t('viewer:pageLabel', { page })

    const rawMarkdown = typeof item.content === 'string' ? item.content.trim() : ''
    const fallbackText = item.sentenceText || item.text || item.quote || t('navigation:tabs.notes')
    const renderKey = rawMarkdown ? `md:${item.content}` : `fb:${fallbackText}`
    if (card._renderKey !== renderKey) {
      card._renderKey = renderKey
      if (rawMarkdown) {
        body.innerHTML = renderMemoMarkdownHtml(item.content)
        applyKatexToElement(body)
        body.querySelectorAll('a[href]').forEach(link => {
          link.target = '_blank'
          link.rel = 'noopener noreferrer'
        })
        body.querySelectorAll('input[type="checkbox"]').forEach(input => {
          input.disabled = true
          if (!input.getAttribute('aria-label')) {
            input.setAttribute('aria-label', input.closest('li')?.textContent?.trim() || t('navigation:tabs.notes'))
          }
        })
      } else {
        const fallback = document.createElement('p')
        fallback.className = 'document-resource-fallback'
        fallback.textContent = fallbackText
        body.replaceChildren(fallback)
      }
    }
    return card
  }
  function showResources() {
    const isNotes = panel === 'notes'
    const resources = isNotes ? adapter.memos() : adapter.annotations()
    const existingMemos = isNotes
      ? new Map(Array.from(list.querySelectorAll(':scope > .document-resource-memo[data-memo-id]'), el => [el.dataset.memoId, el]))
      : null
    const nextNodes = []
    for (const [pageKey, items] of Object.entries(resources || {})) {
      const page = Number(pageKey.replace(/^(page|section)_/, ''))
      if (!Array.isArray(items) || !Number.isInteger(page)) continue
      for (const item of items) {
        const navigate = () => adapter.navigateAnnotation({
          page,
          memoId: isNotes ? item.id : null,
          kind: item.type || null,
          startOffset: item.startOffset ?? item.start_offset ?? null,
          endOffset: item.endOffset ?? item.end_offset ?? null,
          quote: isNotes && item.id ? null : item.type ? null : item.sentenceText || item.text || '',
          occurrence: 1,
        })
        if (isNotes) {
          const id = item.id ? String(item.id) : null
          const reused = id ? existingMemos.get(id) : null
          if (id && reused) existingMemos.delete(id)
          nextNodes.push(updateMemoCard(reused || document.createElement('div'), item, page, navigate))
        } else {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'document-resource'
          const label = document.createElement('small')
          label.textContent = t('viewer:pageLabel', { page })
          const text = document.createElement('span')
          text.textContent = item.content || item.sentenceText || item.text || item.quote || t('navigation:tabs.annotation')
          button.append(label, text)
          button.addEventListener('click', navigate)
          nextNodes.push(button)
        }
      }
    }
    if (!nextNodes.length) {
      const empty = list.querySelector(':scope > .document-resources-empty') || document.createElement('p')
      empty.className = 'document-resources-empty'
      empty.textContent = isNotes ? t('navigation:tabs.noNotes') : t('navigation:tabs.noAnnotations')
      nextNodes.push(empty)
    }
    syncListChildren(nextNodes)
  }
  function setPanel(next) {
    const changed = panel !== next
    panel = next
    sidebar.dataset.toolPanel = next
    tabs.querySelectorAll('[role="tab"]').forEach(button => {
      button.setAttribute('aria-selected', String(button.dataset.panel === panel))
      button.tabIndex = button.dataset.panel === panel ? 0 : -1
    })
    if (changed) withoutAutoAnimate(list, showResources)
    else showResources()
    if (changed && !restoring) {
      animateDirectionalReveal(list, {
        direction: next === 'annotations' ? 1 : -1,
        axis: 'x',
        distance: 10,
        duration: 200,
      })
    }
    publishSnapshot()
  }
  for (const [name, label] of [['notes', t('navigation:tabs.notes')], ['annotations', t('navigation:tabs.annotations')]]) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.panel = name
    button.dataset.i18n = `navigation:tabs.${name}`
    button.id = `document-tool-${name}`
    button.setAttribute('role', 'tab')
    button.setAttribute('aria-controls', list.id)
    button.textContent = label
    button.addEventListener('click', () => setPanel(name))
    tabs.append(button)
  }
  tabs.addEventListener('keydown', event => {
    const buttons = [...tabs.querySelectorAll('button')]
    const index = buttons.indexOf(document.activeElement)
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next].click(); buttons[next].focus()
  })

  const outlineTabs = document.createElement('div')
  outlineTabs.className = 'document-outline-tabs'
  const thumbnails = document.createElement('div')
  thumbnails.id = 'document-thumbnails'
  thumbnails.className = 'document-thumbnails'
  thumbnails.hidden = true
  outline.append(thumbnails)
  outline.querySelector('.outline-title').replaceWith(outlineTabs)
  const relatedReferences = $('related-references-panel')
  // Related work exists for research papers only, also after the document type was changed.
  const syncNavigation = () => {
    const available = adapter.state.currentDocumentMode !== 'general'
    outlineTabs.querySelector('[data-navigation=references]').hidden = !available
    if (!available && navigation === 'references') setNavigation('outline')
  }
  let thumbnailObserver
  function setNavigation(next) {
    navigation = next
    $('outline-content').hidden = next !== 'outline'
    thumbnails.hidden = next !== 'thumbnails'
    relatedReferences.hidden = next !== 'references'
    outlineTabs.querySelectorAll('button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.navigation === next)))
    if (next === 'thumbnails' && !thumbnails.childElementCount) {
      thumbnailObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.target.dataset.loaded) continue
          entry.target.dataset.loaded = 'true'
          adapter.thumbnail(Number(entry.target.dataset.page), entry.target.querySelector('canvas')).catch(() => { delete entry.target.dataset.loaded })
        }
      }, { root: thumbnails, rootMargin: '160px' })
      for (let page = 1; page <= adapter.state.totalPages; page++) {
        const button = document.createElement('button')
        button.type = 'button'
        button.dataset.page = page
        button.setAttribute('aria-label', t('viewer:pageLabel', { page }))
        const canvas = document.createElement('canvas')
        const label = document.createElement('span')
        label.textContent = String(page)
        button.append(label, canvas)
        button.addEventListener('click', () => adapter.goToPage(page))
        thumbnails.append(button)
        thumbnailObserver.observe(button)
      }
    }
    publishSnapshot()
  }
  for (const name of ['outline', 'thumbnails', 'references']) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.navigation = name
    button.dataset.i18n = `navigation:tabs.${name}`
    button.textContent = { outline: t('navigation:tabs.outline'), thumbnails: t('navigation:tabs.thumbnails'), references: t('navigation:tabs.references') }[name]
    button.addEventListener('click', () => setNavigation(name))
    outlineTabs.append(button)
  }
  syncNavigation()
  bindSlidingIndicator(tabs, { variant: 'underline' })
  bindSlidingIndicator(outlineTabs, { variant: 'pill' })
  $('back-btn').remove()
  const floating = $('floating-scroll-nav')
  floating.append($('viewer-topbar').querySelector('.page-display'))
  const zoomGroup = $('viewer-topbar').querySelector('.view-group')
  floating.append(zoomGroup, $('viewer-focus-toggle'))
  const fullscreen = document.createElement('button')
  fullscreen.type = 'button'
  fullscreen.className = 'floating-nav-btn'
  fullscreen.dataset.i18nAriaLabel = 'navigation:tabs.fullscreen'
  fullscreen.setAttribute('aria-label', t('navigation:tabs.fullscreen'))
  fullscreen.innerHTML = icon('expand', 16)
  fullscreen.addEventListener('click', async () => {
    try {
      const host = window.parent.document
      if (host.fullscreenElement) await host.exitFullscreen()
      else await host.getElementById('workspace-tab-panel').requestFullscreen()
    } catch { adapter.toast(t('navigation:tabs.fullscreenUnavailable'), 'warning') }
  })
  floating.append(fullscreen, resumeNotice, returnButton)
  readerTools = installReaderTools(adapter, { scroll, toolbar: $('viewer-topbar').querySelector('.topbar-right'), floating, changed: publishSnapshot })
  const refreshButton = document.createElement('button')
  refreshButton.type = 'button'
  refreshButton.id = 'viewer-refresh-btn'
  refreshButton.className = 'icon-btn'
  refreshButton.innerHTML = icon('refreshCw', 16)
  refreshButton.dataset.i18nAriaLabel = refreshButton.dataset.i18nTitle = 'navigation:tabs.refresh'
  refreshButton.setAttribute('aria-label', t('navigation:tabs.refresh'))
  refreshButton.title = t('navigation:tabs.refresh')
  refreshButton.addEventListener('click', () => notifyWorkspace('refresh'))
  const topbarRight = $('viewer-topbar').querySelector('.topbar-right')
  topbarRight.prepend(refreshButton)
  const extractIndicator = $('image-extract-indicator')
  if (extractIndicator) refreshButton.before(extractIndicator)

  // Classic Editorial Ghost Header: localized text labels (hidden in Dock/Arc via CSS)
  const classicGhostLabels = [
    ['outline-toggle-btn', 'navigation:tabs.outline', t('navigation:tabs.outline')],
    ['viewer-primer-btn', 'navigation:tabs.briefingShort', t('navigation:tabs.briefingShort')],
    ['document-find', 'navigation:tabs.findShort', t('navigation:tabs.findShort')],
    ['capture-area-btn', 'navigation:tabs.captureShort', t('navigation:tabs.captureShort')],
    ['chat-toggle-btn', 'navigation:tabs.toolsShort', t('navigation:tabs.toolsShort')],
    ['sync-scroll-btn', 'navigation:tabs.syncShort', t('navigation:tabs.syncShort')],
    ['viewer-refresh-btn', 'navigation:tabs.refreshShort', t('navigation:tabs.refreshShort')],
    ['toolbar-kebab-btn', 'navigation:tabs.moreShort', t('navigation:tabs.moreShort')],
  ]
  for (const [id, key, text] of classicGhostLabels) {
    const btn = $(id)
    if (!btn || btn.querySelector('.classic-ghost-label')) continue
    const label = document.createElement('span')
    label.className = 'classic-ghost-label'
    label.setAttribute('aria-hidden', 'true')
    label.dataset.i18n = key
    label.textContent = text
    btn.append(label)
  }

  // Live reading progress (0%..100%) driving Classic's 2px top progress hairline
  let progressRaf = 0
  const syncReadingProgress = () => {
    progressRaf = 0
    const maxScroll = Math.max(0, scroll.scrollHeight - scroll.clientHeight)
    const pct = maxScroll > 1 ? Math.max(0, Math.min(100, (scroll.scrollTop / maxScroll) * 100)) : 0
    viewer.style.setProperty('--reading-progress', `${pct.toFixed(2)}%`)
  }
  const scheduleReadingProgress = () => {
    if (progressRaf) return
    progressRaf = requestAnimationFrame(syncReadingProgress)
  }
  scroll.addEventListener('scroll', scheduleReadingProgress, { passive: true })

  // Floating Dock viewer topbar: persistent fan-out of right utility buttons + downward chevron menu button
  const DOCK_TOOLS_STORAGE_KEY = 'easypaper_dock_viewer_tools_open_v1'
  const readDockToolsOpen = () => {
    try { return localStorage.getItem(DOCK_TOOLS_STORAGE_KEY) === 'true' }
    catch { return false }
  }
  const writeDockToolsOpen = open => {
    try { localStorage.setItem(DOCK_TOOLS_STORAGE_KEY, open ? 'true' : 'false') }
    catch { /* ignore storage restrictions */ }
  }
  const kebabMenu = $('toolbar-kebab-menu')
  const dockToolsToggleBtn = document.createElement('button')
  dockToolsToggleBtn.type = 'button'
  dockToolsToggleBtn.id = 'dock-tools-toggle-btn'
  dockToolsToggleBtn.className = 'icon-btn'
  dockToolsToggleBtn.innerHTML = icon('moreVertical', 16, 'aria-hidden="true"')
  dockToolsToggleBtn.dataset.i18nAriaLabel = dockToolsToggleBtn.dataset.i18nTitle = 'viewer:a11y.toolbarToolsToggle'
  dockToolsToggleBtn.setAttribute('aria-label', t('viewer:a11y.toolbarToolsToggle'))
  dockToolsToggleBtn.title = t('viewer:a11y.toolbarToolsToggle')
  dockToolsToggleBtn.setAttribute('aria-expanded', 'false')
  topbarRight.append(dockToolsToggleBtn)

  const dockToolIds = ['toolbar-kebab-btn', 'document-find', 'sync-scroll-btn', 'chat-toggle-btn', 'capture-area-btn', 'viewer-refresh-btn', 'image-extract-indicator']
  const isDockViewerLayout = () => document.body.dataset.uiLayout === 'dock' && !document.body.classList.contains('minimal-ui')
  const offsetLeftWithin = (el, ancestor) => {
    let left = 0
    let node = el
    while (node && node !== ancestor) {
      left += node.offsetLeft
      node = node.offsetParent
    }
    return left
  }
  let dockToolsOpen = readDockToolsOpen()
  const updateDockFanOffsets = items => {
    const anchorCenterX = offsetLeftWithin(dockToolsToggleBtn, topbarRight) + dockToolsToggleBtn.offsetWidth / 2
    let stagger = 0
    items.forEach(el => {
      if (el.classList.contains('hidden') || el.hidden) return
      const itemCenterX = offsetLeftWithin(el, topbarRight) + el.offsetWidth / 2
      el.style.setProperty('--fan-from-x', `${Math.round(anchorCenterX - itemCenterX)}px`)
      el.style.setProperty('--fan-stagger', String(stagger++))
    })
  }
  const syncDockViewerTools = ({ immediate = false } = {}) => {
    const items = dockToolIds.map(id => $(id)).filter(Boolean)
    const inDock = isDockViewerLayout()
    dockToolsToggleBtn.hidden = !inDock
    if (!inDock) {
      dockToolsToggleBtn.setAttribute('aria-expanded', 'false')
      topbarRight.classList.remove('dock-tools-open')
      items.forEach(el => {
        el.style.removeProperty('--fan-from-x')
        el.style.removeProperty('--fan-stagger')
      })
      return
    }
    dockToolsToggleBtn.setAttribute('aria-expanded', String(dockToolsOpen))
    updateDockFanOffsets(items)
    if (!dockToolsOpen) {
      kebabMenu?.classList.add('hidden')
      topbarRight.classList.remove('dock-tools-open')
      return
    }
    if (immediate || topbarRight.classList.contains('dock-tools-open')) {
      topbarRight.classList.add('dock-tools-open')
      return
    }
    void topbarRight.offsetWidth
    requestAnimationFrame(() => {
      if (isDockViewerLayout() && dockToolsOpen) {
        topbarRight.classList.add('dock-tools-open')
      }
    })
  }
  dockToolsToggleBtn.addEventListener('click', event => {
    event.stopPropagation()
    if (!isDockViewerLayout()) return
    dockToolsOpen = !dockToolsOpen
    writeDockToolsOpen(dockToolsOpen)
    syncDockViewerTools()
  })
  new MutationObserver(() => syncDockViewerTools({ immediate: true })).observe(document.body, { attributes: true, attributeFilter: ['data-ui-layout', 'class'] })
  syncDockViewerTools({ immediate: true })

  const refreshResources = () => { if (active) showResources() }
  document.addEventListener('easypaper:resources-changed', refreshResources)
  const refreshStorage = event => { if (event.key?.includes(adapter.state.sessionId)) refreshResources() }
  window.addEventListener('storage', refreshStorage)

  function snapshot() {
    if (!active && suspendedSnapshot) return suspendedSnapshot
    const viewportTop = scroll.getBoundingClientRect().top
    const pages = scroll.firstElementChild?.matches('.page-pair')
      ? scroll.children : scroll.querySelectorAll('.page-pair, .article-unit')
    const pair = findReadingAnchor(pages, viewportTop)
    const page = pair ? Number(pair.dataset.page ?? pair.dataset.unitIndex) || adapter.state.currentPage : adapter.state.currentPage
    const offset = pair ? Math.max(0, Math.min(1, (viewportTop - pair.getBoundingClientRect().top) / pair.getBoundingClientRect().height)) : 0
    return sanitizeReading({ page, offset, translationCollapsed: adapter.translationCollapsed?.(), fitWidth: readerTools?.fit() ?? false, zoom: adapter.state.zoom, panel, panelOpen: !sidebar.classList.contains('hidden'), navigation, panelWidth: parseFloat(sidebar.style.width) || 360 })
  }
  function publishSnapshot() {
    if (restoring || refreshing || !window.__easypaperDocument?.ready || !active) return
    clearTimeout(snapshotTimer)
    snapshotTimer = setTimeout(() => {
      const value = snapshot()
      const serialized = JSON.stringify(value)
      if (serialized !== lastSnapshot) { lastSnapshot = serialized; notifyWorkspace('snapshot', value) }
    }, 200)
  }
  scroll.addEventListener('scroll', publishSnapshot, { passive: true })
  document.addEventListener('click', publishSnapshot)
  document.addEventListener('input', publishSnapshot)
  let previousOpen = { panel: false, outline: false }
  const isNarrow = () => window.parent.innerWidth < 1100 || window.innerWidth < 860
  const updateLayout = () => {
    const narrow = isNarrow()
    const panelOpen = !sidebar.classList.contains('hidden')
    floating.classList.toggle('panel-open', panelOpen)
    const panelWidth = panelOpen && !narrow ? sidebar.offsetWidth + 14 : 0
    const outlineWidth = outline.classList.contains('hidden') || narrow ? 0 : 220
    viewer.style.setProperty('--document-panel-space', `${panelWidth}px`)
    viewer.style.setProperty('--document-outline-space', `${outlineWidth}px`)
    viewer.style.setProperty('--document-panel-width', `${sidebar.offsetWidth || 360}px`)
    readerTools?.refresh()
    scheduleReadingProgress()
  }
  const panelResize = new ResizeObserver(updateLayout)
  panelResize.observe(sidebar)
  const panelObserver = new MutationObserver(() => {
    updateLayout()
    if (!restoring && active) {
      desiredOpen = { panel: !sidebar.classList.contains('hidden'), outline: !outline.classList.contains('hidden') }
      if (isNarrow() && desiredOpen.panel && desiredOpen.outline) {
        const openedOutline = !previousOpen.outline
        desiredOpen = { panel: !openedOutline, outline: openedOutline }
        adapter.setPanels(desiredOpen)
      }
      previousOpen = { ...desiredOpen }
    }
    publishSnapshot()
  })
  panelObserver.observe(sidebar, { attributes: true, attributeFilter: ['class', 'style'] })
  panelObserver.observe(outline, { attributes: true, attributeFilter: ['class'] })
  document.addEventListener('focusin', event => {
    // Background stream completion must never steal focus from another tab.
    if (!active && event.target instanceof HTMLElement) event.target.blur()
  })
  const syncViewport = () => {
    const narrow = isNarrow()
    document.body.classList.toggle('document-narrow', narrow)
    updateLayout()
    if (narrow && !sidebar.classList.contains('hidden') && !outline.classList.contains('hidden')) adapter.setPanels({ panel: true, outline: false })
  }
  window.addEventListener('resize', syncViewport)
  syncViewport()
  let lastTitle = adapter.state.title
  const statusTimer = setInterval(() => {
    if (adapter.state.title !== lastTitle) { lastTitle = adapter.state.title; notifyWorkspace('title', lastTitle) }
    const busy = runtime.busy()
    const failed = Boolean(document.querySelector('.trans-error')) || ['failed', 'partial_failed', 'error'].includes(adapter.state.translationTaskStatus)
    const next = JSON.stringify({ busy, error: failed })
    if (next !== lastStatus) { lastStatus = next; notifyWorkspace('status', { busy, error: failed }) }
    syncNavigation()
    if (active) {
      publishSnapshot()
      for (const button of thumbnails.querySelectorAll('button')) button.classList.toggle('active', Number(button.dataset.page) === adapter.state.currentPage)
    }
  }, 750)
  const runtime = {
    ready: true,
    commandState: () => ({ page: snapshot().page, totalPages: adapter.state.totalPages, zoom: adapter.state.zoom, chatBusy: Boolean(window.parent.__easypaperAiPanel?.busy?.()) }),
    captureCommandContext() {
      const selection = window.getSelection()
      return { documentId: adapter.state.sessionId, text: selection && scroll.contains(selection.anchorNode) ? selection.toString().trim() : '', page: snapshot().page }
    },
    async executeCommand(name, argument, context) {
      const page = snapshot().page
      if (['page', 'next-page', 'previous-page'].includes(name)) {
        const target = name === 'page' ? Number(argument) : page + (name === 'next-page' ? 1 : -1)
        if (!Number.isInteger(target) || target < 1 || target > adapter.state.totalPages) throw new Error(t('viewer:commands.pageRange', { total: adapter.state.totalPages }))
        adapter.goToPage(target); adapter.state.currentPage = target; return
      }
      if (['zoom', 'zoom-in', 'zoom-out'].includes(name)) {
        const zoom = name === 'zoom' ? parseFloat(argument) / 100 : adapter.state.zoom + (name === 'zoom-in' ? 0.2 : -0.2)
        readerTools.restore(false)
        await adapter.zoom(Math.max(0.5, Math.min(3, zoom))); publishSnapshot(); return
      }
      if (name === 'fit-width') { if (adapter.state.currentContentKind === 'html_article') await adapter.zoom(1); readerTools.restore(true); await readerTools.fitNow(); publishSnapshot(); return }
      if (name === 'outline') { setNavigation('outline'); adapter.setPanels({ panel: false, outline: true }); return }
      return adapter.commandActions(name, { argument, page, context })
    },
    toggleTranslation: () => adapter.setTranslationCollapsed?.(!adapter.translationCollapsed?.()),
    attention: active => adapter.attention?.(active),
    finish: () => adapter.finish?.(),
    find: () => readerTools.openFind(),
    snapshot,
    rememberReference() {
      if (returning || !active || restoring || !readerFeatureEnabled('referenceReturn')) return
      trail.remember(snapshot()); syncReturn()
    },
    title: () => adapter.state.title || adapter.state.filename,
    busy: () => Boolean(adapter.state.easyEnglishGenerating || adapter.state.translatingPages?.size || ['queued', 'running', 'retry_wait'].includes(adapter.state.translationTaskStatus)),
    async flush() {
      document.activeElement?.blur?.()
      await adapter.flush()
      publishSnapshot()
    },
    async prepareRefresh() {
      if (refreshing) return null
      if (runtime.busy()) { adapter.toast(t('navigation:tabs.refreshBusy'), 'info'); return null }
      refreshing = true
      refreshButton.disabled = true
      refreshButton.setAttribute('aria-busy', 'true')
      clearTimeout(snapshotTimer)
      try {
        await runtime.flush()
        // A scroll translation may have started while edits were saved.
        if (runtime.busy()) {
          runtime.cancelRefresh()
          adapter.toast(t('navigation:tabs.refreshBusy'), 'info')
          return null
        }
        const reading = snapshot()
        const defaultZoom = localStorage.getItem('easypaper_default_zoom') || '1.5'
        if (defaultZoom !== initialDefaultZoom) {
          reading.zoom = sanitizeReading({ zoom: defaultZoom }).zoom
          reading.fitWidth = false
        }
        viewer.inert = true
        readerTools.setActive(false)
        return { reading }
      } catch (error) {
        runtime.cancelRefresh()
        throw error
      }
    },
    cancelRefresh() {
      refreshing = false
      refreshButton.disabled = false
      refreshButton.removeAttribute('aria-busy')
      viewer.inert = false
      readerTools.setActive(active)
    },
    // The shell AI panel reads and drives this document through these three.
    getAiContext: () => adapter.aiContext?.(),
    openEvidence: citation => adapter.openEvidence?.(citation),
    createMemoFromAnswer: (context, answer) => adapter.createMemoFromAnswer?.(context, answer),
    syncScale: scale => adapter.uiScale(scale),
    async syncAppearance(light, locale) {
      document.body.classList.toggle('light-theme', light)
      const host = window.parent.document
      document.body.classList.toggle('minimal-ui', host.body.classList.contains('minimal-ui'))
      if (host.body.dataset.uiStyle) document.body.dataset.uiStyle = host.body.dataset.uiStyle
      else delete document.body.dataset.uiStyle
      if (host.body.dataset.uiLayout) document.body.dataset.uiLayout = host.body.dataset.uiLayout
      else delete document.body.dataset.uiLayout
      const computed = host.defaultView.getComputedStyle(host.body)
      applyTheme(document.body, {
        id: host.body.dataset.themeId || '', scheme: light ? 'light' : 'dark',
        tokens: Object.fromEntries(THEME_TOKEN_NAMES.map(name => [name, computed.getPropertyValue(`--${name}`).trim()])),
        picked: (host.body.dataset.themePicked || '').split(' '),
      })
      if (getLocale() !== locale) await changeLocale(locale)
    },
    async setActive(next) {
      if (active === next) return
      if (!next) suspendedSnapshot = snapshot()
      active = next
      if (!next) readerTools.setActive(false)
      document.body.dataset.workspaceInactive = String(!next)
      if (next) {
        const token = ++generation
        await adapter.resume()
        // A newer activation owns rendering; an old resume must not suspend it.
        if (token !== generation || !active) return
        readerTools.setActive(true)
        showResources()
        thumbnails.querySelectorAll('button').forEach(button => thumbnailObserver?.observe(button))
      } else {
        ++generation
        thumbnailObserver?.disconnect()
        thumbnails.querySelectorAll('canvas').forEach(canvas => { canvas.width = 0; canvas.height = 0; delete canvas.parentElement.dataset.loaded })
        adapter.suspend()
      }
    },
    async restore(saved, { force = false } = {}) {
      if (!force && !readerFeatureEnabled('restoreReading')) saved = null
      restoring = true
      try {
        if (saved) {
          const value = sanitizeReading(saved)
          adapter.setTranslationCollapsed?.(value.translationCollapsed)
          readerTools.restore(value.fitWidth)
          if (Math.abs(adapter.state.zoom - value.zoom) > 0.001) await adapter.zoom(value.zoom)
          setPanel(value.panel)
          setNavigation(value.navigation)
          syncNavigation()
          desiredOpen = { panel: value.panelOpen, outline: false }
          sidebar.style.width = `${value.panelWidth}px`
          adapter.setPanels(desiredOpen)
          updateLayout()
          value.page = Math.min(value.page, adapter.state.totalPages)
          await readerTools.fitNow()
          adapter.goToPage(value.page)
          const pair = scroll.querySelector(`.page-pair[data-page="${value.page}"], .article-unit[data-unit-index="${value.page}"]`)
          if (pair) scroll.scrollTop += pair.offsetHeight * value.offset
          const explicitPage = new URLSearchParams(location.hash.split('?')[1]).has('page')
          if (!force && !explicitPage && (value.page > 1 || value.offset > 0)) {
            resumeNotice.textContent = `${t('viewer:comfort.resumed', { page: value.page })} · ${t('viewer:comfort.startOver')}`
            resumeNotice.hidden = false
            clearTimeout(resumeTimer); resumeTimer = setTimeout(() => { resumeNotice.hidden = true }, 8000)
          }
        } else {
          readerTools.restore(true)
          setPanel('notes'); setNavigation('outline')
          if (!readerFeatureEnabled('restoreReading')) adapter.goToPage(1)
        }
        if (isNarrow() && desiredOpen.panel) desiredOpen.outline = false
        adapter.setPanels(desiredOpen)
      } finally {
        updateLayout()
        if (!saved) await readerTools.fitNow()
        scheduleReadingProgress()
        restoring = false
        viewer.classList.remove('document-workspace-loading')
      }
    },
    async navigate(hash) {
      const params = new URLSearchParams(hash.split('?')[1])
      if (params.has('page')) await adapter.navigateHash(hash)
      if (params.get('chat') === '1' || params.has('conversation')) await adapter.openAiPanel({ conversationId: params.get('conversation') || undefined, messageId: params.get('message') || undefined })
    },
  }
  window.__easypaperDocument = runtime
  window.addEventListener('pagehide', () => {
    if (progressRaf) cancelAnimationFrame(progressRaf)
    stopReturnPreferences(); readerTools.destroy(); document.removeEventListener('easypaper:resources-changed', refreshResources); window.removeEventListener('storage', refreshStorage)
    clearInterval(statusTimer); clearTimeout(snapshotTimer); window.removeEventListener('resize', syncViewport)
    panelResize.disconnect(); panelObserver.disconnect(); thumbnailObserver?.disconnect()
  }, { once: true })
  notifyWorkspace('ready')
  return runtime
}
