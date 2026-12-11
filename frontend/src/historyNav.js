// Top bar back/forward over the workspace's session history.
import { isDocumentRuntime } from './documentWorkspaceRuntime.js'
import { icon } from './icons.js'
import { t } from './i18n.js'

// A document tab's frame shares the top window's session history: its own entries would
// make back/forward step inside a hidden reader, so the frame rewrites its entry instead.
if (isDocumentRuntime) history.pushState = history.replaceState

// Installed on import, so it numbers entries before the app's own popstate handlers run.
const entries = isDocumentRuntime ? null : window.navigation || trackEntries()

/**
 * Older WebKit has no Navigation API: number each entry in history.state to tell whether
 * back/forward lead anywhere. Exposes the same canGoBack/canGoForward/currententrychange.
 */
function trackEntries() {
  const LAST_KEY = 'easypaper_history_last'
  const { pushState, replaceState } = history
  const indexOf = state => Number.isInteger(state?.navIndex) ? state.navIndex : null
  const stamp = (state, navIndex) => ({ ...(state && typeof state === 'object' ? state : {}), navIndex })
  const target = new EventTarget()
  let current = indexOf(history.state) ?? 0
  let last = current
  try { last = Math.max(current, Number(sessionStorage.getItem(LAST_KEY)) || 0) } catch {}
  const changed = () => {
    try { sessionStorage.setItem(LAST_KEY, String(last)) } catch {}
    target.dispatchEvent(new Event('currententrychange'))
  }
  history.pushState = function (state, ...rest) {
    pushState.call(this, stamp(state, current + 1), ...rest)
    last = current += 1
    changed()
  }
  history.replaceState = function (state, ...rest) {
    replaceState.call(this, stamp(state, indexOf(history.state) ?? current), ...rest)
  }
  replaceState.call(history, stamp(history.state, current), '')
  // A hash link makes a new entry without state; a traversal lands on a numbered one.
  // Both events can fire for one hash change, so the second finds the entry numbered.
  const sync = () => {
    const index = indexOf(history.state)
    if (index === null) {
      last = current += 1
      replaceState.call(history, stamp(history.state, current), '')
    } else {
      current = index
    }
    changed()
  }
  window.addEventListener('popstate', sync)
  window.addEventListener('hashchange', sync)
  Object.defineProperties(target, {
    canGoBack: { get: () => current > 0 },
    canGoForward: { get: () => current < last },
  })
  return target
}

/** Puts the back/forward buttons at the start of `container`. */
export function mountHistoryNav(container) {
  const nav = document.createElement('div')
  nav.id = 'workspace-history-nav'
  nav.className = 'workspace-history-nav'
  const [back, forward] = [['back', 'arrowLeft', t('navigation:history.back')], ['forward', 'arrowRight', t('navigation:history.forward')]].map(([direction, glyph, label]) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.historyNav = direction
    button.dataset.i18nTitle = button.dataset.i18nAriaLabel = `navigation:history.${direction}`
    button.title = label
    button.setAttribute('aria-label', label)
    button.innerHTML = icon(glyph, 16, 'aria-hidden="true"')
    button.addEventListener('click', () => history[direction]())
    nav.append(button)
    return button
  })
  const sync = () => {
    back.disabled = !entries.canGoBack
    forward.disabled = !entries.canGoForward
  }
  entries.addEventListener('currententrychange', sync)
  sync()
  container.prepend(nav)
}
