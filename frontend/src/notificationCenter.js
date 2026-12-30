import { icon } from './icons.js'

const MAX_VISIBLE = 4
const DEFAULT_DURATIONS = {
  success: 6500,
  info: 6500,
  warning: 9500,
  error: 10000,
}

const KIND_ICONS = {
  translate: 'languages',
  translate_page: 'languages',
  chat: 'assistant',
  paper2code_generate: 'code2',
  paper2code_full_example: 'fileCode',
  whiteboard_auto_build: 'whiteboard',
  whiteboard_synthesize: 'stickyNote',
  writing: 'edit3',
  parse: 'fileText',
  web_import: 'externalLink',
  primer: 'bookOpen',
  chapter_summary: 'alignLeft',
  full_summary: 'alignLeft',
  keywords: 'tag',
  summary: 'alignLeft',
  insight_page: 'lightbulb',
  figure_explanations: 'image',
  reparse_preview: 'refreshCw',
  easy_english: 'graduationCap',
  zotero_sync: 'refreshCw',
  zotero_local_import: 'download',
}

function resolveIconName(kind, tone) {
  if (tone === 'error' || tone === 'warning') return 'alertTriangle'
  if (kind && KIND_ICONS[kind]) return KIND_ICONS[kind]
  if (tone === 'success') return 'checkCircle'
  return 'info'
}

export function createNotificationCenter({
  containerEl,
  createElement = tag => document.createElement(tag),
  getDismissLabel = () => 'Dismiss',
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id),
  now = () => Date.now(),
  maxVisible = MAX_VISIBLE,
  leaveMs = 190,
  isReducedMotion = () => Boolean(globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches),
} = {}) {
  const entries = new Map()
  let sequence = 0

  function stopTimers(entry) {
    if (entry.timerId !== null) {
      clearTimer(entry.timerId)
      entry.timerId = null
    }
    if (entry.leaveTimerId !== null) {
      clearTimer(entry.leaveTimerId)
      entry.leaveTimerId = null
    }
  }

  function removeNow(id) {
    const entry = entries.get(id)
    if (!entry) return
    stopTimers(entry)
    entries.delete(id)
    entry.el?.remove?.()
  }

  function dismiss(id, { immediate = false } = {}) {
    const entry = entries.get(id)
    if (!entry || entry.leaving) return
    entry.leaving = true
    stopTimers(entry)
    if (immediate || isReducedMotion() || !entry.el?.classList) {
      removeNow(id)
      return
    }
    entry.el.classList.add('is-leaving')
    entry.leaveTimerId = setTimer(() => removeNow(id), leaveMs)
  }

  function armTimer(entry, ms) {
    if (entry.timerId !== null) {
      clearTimer(entry.timerId)
      entry.timerId = null
    }
    if (!ms || ms <= 0) return
    entry.remainingMs = Math.max(1200, Number(ms) || DEFAULT_DURATIONS.info)
    entry.startedAt = now()
    entry.timerId = setTimer(() => dismiss(entry.id), entry.remainingMs)
  }

  function pauseTimer(entry) {
    if (entry.paused || entry.leaving || entry.timerId === null) return
    entry.paused = true
    clearTimer(entry.timerId)
    entry.timerId = null
    const elapsed = Math.max(0, now() - entry.startedAt)
    entry.remainingMs = Math.max(1800, entry.remainingMs - elapsed)
  }

  function resumeTimer(entry) {
    if (!entry.paused || entry.leaving) return
    entry.paused = false
    if (!entry.hovered && !entry.focused) {
      armTimer(entry, entry.remainingMs)
    }
  }

  function trimOverflow() {
    const active = [...entries.values()].filter(entry => !entry.leaving)
    while (active.length > maxVisible) {
      const oldest = active.shift()
      if (oldest) dismiss(oldest.id)
    }
  }

  function notify({
    id = null,
    kind = 'info',
    tone = 'success',
    title = '',
    target = '',
    detail = '',
    meta = '',
    kindLabel = '',
    actionLabel = '',
    onAction = null,
    durationMs = null,
  } = {}) {
    if (!containerEl || !title) return null
    const resolvedId = id ? String(id) : `bg-notice-${++sequence}`
    if (entries.has(resolvedId)) {
      removeNow(resolvedId)
    }

    const safeTone = ['success', 'warning', 'error', 'info'].includes(tone) ? tone : 'info'
    const duration = durationMs == null ? (DEFAULT_DURATIONS[safeTone] || DEFAULT_DURATIONS.info) : Number(durationMs)
    const clickable = typeof onAction === 'function'

    const card = createElement('article')
    card.className = clickable ? 'bg-notice is-clickable' : 'bg-notice'
    card.dataset.noticeId = resolvedId
    card.dataset.tone = safeTone
    card.dataset.kind = String(kind || 'info')
    card.setAttribute('role', safeTone === 'error' ? 'alert' : 'status')
    card.setAttribute('aria-live', safeTone === 'error' ? 'assertive' : 'polite')
    if (duration > 0 && card.style?.setProperty) {
      card.style.setProperty('--notice-duration', `${duration}ms`)
    }

    const main = createElement('div')
    main.className = 'bg-notice-main'

    const iconWrap = createElement('span')
    iconWrap.className = 'bg-notice-icon'
    iconWrap.setAttribute('aria-hidden', 'true')
    iconWrap.innerHTML = icon(resolveIconName(kind, safeTone), 16, 'aria-hidden="true"')

    const body = createElement('div')
    body.className = 'bg-notice-body'

    const head = createElement('div')
    head.className = 'bg-notice-head'

    const titleEl = createElement('span')
    titleEl.className = 'bg-notice-title'
    titleEl.textContent = String(title)
    head.appendChild(titleEl)

    if (meta) {
      const metaEl = createElement('span')
      metaEl.className = 'bg-notice-meta'
      metaEl.textContent = String(meta)
      head.appendChild(metaEl)
    }
    body.appendChild(head)

    if (target) {
      const targetEl = createElement('p')
      targetEl.className = 'bg-notice-target'
      targetEl.textContent = String(target)
      body.appendChild(targetEl)
    }

    if (detail) {
      const detailEl = createElement('p')
      detailEl.className = 'bg-notice-detail'
      detailEl.textContent = String(detail)
      body.appendChild(detailEl)
    }

    const closeBtn = createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'bg-notice-close'
    closeBtn.setAttribute('aria-label', getDismissLabel())
    closeBtn.innerHTML = icon('x', 14, 'aria-hidden="true"')

    main.appendChild(iconWrap)
    main.appendChild(body)
    main.appendChild(closeBtn)
    card.appendChild(main)

    const triggerAction = () => {
      dismiss(resolvedId, { immediate: true })
      onAction?.()
    }

    const closeInlineBtn = createElement('button')
    closeInlineBtn.type = 'button'
    closeInlineBtn.className = 'bg-notice-close bg-notice-close-inline'
    closeInlineBtn.setAttribute('aria-label', getDismissLabel())
    closeInlineBtn.innerHTML = icon('x', 14, 'aria-hidden="true"')
    closeInlineBtn.addEventListener('click', event => {
      event?.stopPropagation?.()
      dismiss(resolvedId)
    })

    if (clickable && actionLabel) {
      const footer = createElement('div')
      footer.className = 'bg-notice-footer'
      const actionBtn = createElement('button')
      actionBtn.type = 'button'
      actionBtn.className = 'bg-notice-action'
      actionBtn.innerHTML = `<span></span>${icon('arrowUpRight', 13, 'aria-hidden="true"')}`
      const labelSpan = actionBtn.querySelector?.('span')
      if (labelSpan) labelSpan.textContent = String(actionLabel)
      else actionBtn.textContent = String(actionLabel)
      actionBtn.addEventListener('click', event => {
        event?.stopPropagation?.()
        triggerAction()
      })
      footer.appendChild(actionBtn)
      footer.appendChild(closeInlineBtn)
      card.appendChild(footer)
    } else {
      const footer = createElement('div')
      footer.className = 'bg-notice-footer bg-notice-footer-close-only'
      footer.appendChild(closeInlineBtn)
      card.appendChild(footer)
    }

    const entry = {
      id: resolvedId,
      el: card,
      timerId: null,
      leaveTimerId: null,
      remainingMs: duration,
      startedAt: now(),
      hovered: false,
      focused: false,
      paused: false,
      leaving: false,
    }

    closeBtn.addEventListener('click', event => {
      event?.stopPropagation?.()
      dismiss(resolvedId)
    })

    if (clickable) {
      card.addEventListener('click', event => {
        if (event?.target?.closest?.('.bg-notice-close, .bg-notice-action')) return
        triggerAction()
      })
    }

    card.addEventListener('keydown', event => {
      if (event?.key === 'Escape') {
        event.stopPropagation?.()
        dismiss(resolvedId)
      }
    })

    card.addEventListener('mouseenter', () => {
      entry.hovered = true
      pauseTimer(entry)
    })
    card.addEventListener('mouseleave', () => {
      entry.hovered = false
      resumeTimer(entry)
    })
    card.addEventListener('focusin', () => {
      entry.focused = true
      pauseTimer(entry)
    })
    card.addEventListener('focusout', () => {
      entry.focused = false
      resumeTimer(entry)
    })

    entries.set(resolvedId, entry)
    if (containerEl.prepend) containerEl.prepend(card)
    else containerEl.appendChild(card)
    trimOverflow()
    armTimer(entry, duration)
    return resolvedId
  }

  function clear() {
    for (const id of [...entries.keys()]) {
      removeNow(id)
    }
  }

  return {
    notify,
    dismiss,
    clear,
    count: () => [...entries.values()].filter(entry => !entry.leaving).length,
  }
}
