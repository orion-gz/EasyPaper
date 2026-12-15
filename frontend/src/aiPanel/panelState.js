// Which target and conversation the AI panel shows, and where a running answer belongs.
// A "view" is { target, conversationId }. A stream keeps the view it started in, so a
// tab switch mid-answer never moves the answer; a new conversation's id is written into
// that same view when the server announces it.
const LAST_KEY = 'easypaper_ai_panel_last'
const keyOf = target => `${target.kind}:${target.id}`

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
