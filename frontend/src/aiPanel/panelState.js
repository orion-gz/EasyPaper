import { prefersReducedMotion } from '../interactiveUi.js'

// Which target and conversation the AI panel shows, and where a running answer belongs.
// A "view" is { target, conversationId }. A stream keeps the view it started in, so a
// tab switch mid-answer never moves the answer; a new conversation's id is written into
// that same view when the server announces it.
const LAST_KEY = 'easypaper_ai_panel_last'
const keyOf = target => `${target.kind}:${target.id}`

export function createPanelVisibilityController({
  root,
  inline = false,
  onOpenStateChange = () => {},
  reducedMotion = prefersReducedMotion,
  canAnimate = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function',
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id),
  closeFallbackMs = 210,
}) {
  let open = Boolean(inline)
  let closeTimer = null
  let onAnimEnd = null
  let closeGen = 0

  const clearPendingClose = () => {
    closeGen += 1
    if (closeTimer !== null) {
      clearTimer(closeTimer)
      closeTimer = null
    }
    if (onAnimEnd) {
      root.removeEventListener?.('animationend', onAnimEnd)
      onAnimEnd = null
    }
    root.classList.remove('is-closing')
  }

  return {
    isOpen() {
      return open
    },
    setOpen(next, { immediate = false } = {}) {
      if (inline) next = true
      if (next) {
        clearPendingClose()
        open = true
        root.hidden = false
        onOpenStateChange(true)
        return
      }
      const wasVisible = !root.hidden
      const alreadyClosing = !open && closeTimer !== null
      open = false
      onOpenStateChange(false)
      if (!wasVisible || immediate || !canAnimate()) {
        clearPendingClose()
        root.hidden = true
        return
      }
      if (alreadyClosing) return
      clearPendingClose()
      const gen = closeGen
      const fallbackDelayMs = reducedMotion() ? Math.min(closeFallbackMs, 140) : closeFallbackMs
      root.classList.add('is-closing')
      const finalize = () => {
        if (gen !== closeGen) return
        clearPendingClose()
        root.hidden = true
      }
      const hasActiveExitAnimation = () => {
        const anims = typeof root.getAnimations === 'function' ? root.getAnimations() : null
        return Array.isArray(anims) && anims.some(
          anim =>
            anim &&
            anim.playState === 'running' &&
            (anim.animationName === 'ui-slide-out-right' ||
              anim.animationName === 'dock-slide-out-right' ||
              anim.animationName === 'ui-fade-out-reduced' ||
              (anim.animationName === undefined && anim.effect?.target === root)),
        )
      }
      onAnimEnd = event => {
        if (event?.target === root) finalize()
      }
      root.addEventListener?.('animationend', onAnimEnd)
      let fallbackRetries = 0
      const maxFallbackRetries = 4
      const scheduleFallback = () => {
        closeTimer = setTimer(() => {
          if (gen !== closeGen) return
          if (fallbackRetries < maxFallbackRetries && hasActiveExitAnimation()) {
            fallbackRetries += 1
            scheduleFallback()
            return
          }
          finalize()
        }, fallbackDelayMs)
      }
      scheduleFallback()
    },
    destroy() {
      clearPendingClose()
    },
  }
}

export function createPanelState({ storage } = {}) {
  let view = { target: null, conversationId: null }
  let pinned = false
  let quote = null
  // Reference documents the user removed from this target's questions (doc ids).
  let excluded = new Set()
  const streams = new Set()

  const readLast = () => {
    try { return JSON.parse(storage?.getItem(LAST_KEY) || '{}') || {} } catch { return {} }
  }
  const writeLast = update => {
    try {
      const last = readLast()
      update(last)
      storage?.setItem(LAST_KEY, JSON.stringify(last))
    } catch { /* storage unavailable: last conversation is a convenience only */ }
  }
  // Also kept in memory so a blocked storage still remembers within the session.
  const memoryLast = {}
  const lastOf = target => readLast()[keyOf(target)] ?? memoryLast[keyOf(target)] ?? null
  const remember = (target, conversationId) => {
    memoryLast[keyOf(target)] = conversationId
    writeLast(last => { last[keyOf(target)] = conversationId })
  }
  const targetOf = conversation => ({ kind: conversation.kind, id: conversation.target, label: conversation.label })
  const sameTarget = (a, b) => Boolean(a && b && keyOf(a) === keyOf(b))

  return {
    focus(target) {
      pinned = false
      quote = null
      excluded = new Set()
      view = { target: target || null, conversationId: target ? lastOf(target) : null }
    },
    pick(conversation) {
      const target = sameTarget(view.target, targetOf(conversation)) ? view.target : targetOf(conversation)
      view = { target, conversationId: conversation.id }
      pinned = true
      quote = null
      excluded = new Set()
      remember(target, conversation.id)
    },
    startNew() {
      view = { target: view.target, conversationId: null }
    },
    /** Show a conversation of the current target without pinning (the target's most recent one). */
    enter(conversationId) {
      view = { target: view.target, conversationId }
      if (view.target) remember(view.target, conversationId)
    },
    created(conversation, token = view) {
      if (token.conversationId) return
      token.conversationId = conversation.id
      remember(targetOf(conversation), conversation.id)
    },
    forget(conversationId) {
      if (view.conversationId === conversationId) view = { target: view.target, conversationId: null }
      for (const key of Object.keys(memoryLast)) if (memoryLast[key] === conversationId) delete memoryLast[key]
      writeLast(last => {
        for (const key of Object.keys(last)) if (last[key] === conversationId) delete last[key]
      })
    },
    beginStream() {
      streams.add(view)
      return view
    },
    endStream(token) {
      streams.delete(token)
    },
    isShowing(token) {
      if (token === view) return true
      return Boolean(token.conversationId && token.conversationId === view.conversationId
        && sameTarget(token.target, view.target))
    },
    activeStream() {
      for (const token of streams) if (this.isShowing(token)) return token
      return null
    },
    quote(target, value) {
      if (!sameTarget(view.target, target)) this.focus(target)
      quote = value
    },
    clearQuote() {
      quote = null
    },
    exclude(docId) {
      excluded.add(docId)
    },
    clearExcluded() {
      excluded.clear()
    },
    get() {
      return { target: view.target, conversationId: view.conversationId, pinned, quote, excluded }
    },
    /** The shown view itself; streams and thread caches key drafts by this object. */
    current() {
      return view
    },
  }
}
