export const PAPER2CODE_DOC_HANDOFF_KEY = 'easypaper_paper2code_doc'
export const PAPER2CODE_TOAST_SEEN_PREFIX = 'easypaper_paper2code_toast_'

export function buildPaper2CodeRoute(docId) {
  return `#paper2code?doc=${encodeURIComponent(String(docId))}`
}

/**
 * Handle `#paper2code?doc=<docId>` deep links by recording the handoff document ID
 * and resetting initialized state without triggering code generation.
 */
export function handlePaper2CodeRoute(hash, { sessionStorage, initializedPages, openPage, push = false } = {}) {
  if (typeof hash !== 'string' || !hash.startsWith('#')) return null
  const [path, query] = hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  const docId = params.get('doc')
  if (path !== 'paper2code' || !docId) return null
  try {
    sessionStorage?.setItem(PAPER2CODE_DOC_HANDOFF_KEY, docId)
  } catch {}
  initializedPages?.delete('page:paper2code')
  return openPage('paper2code', { pushState: push, route: hash })
}

export function navigateToPaper2Code(docId, { isDocumentRuntime = false, notifyWorkspace, tabWorkspace, setHash } = {}) {
  const route = buildPaper2CodeRoute(docId)
  if (isDocumentRuntime) {
    notifyWorkspace?.('navigate', route)
    return
  }
  if (tabWorkspace) {
    tabWorkspace.route(route, { push: true })
    return
  }
  setHash?.(route)
}

function safeGetStorage(storage, key) {
  try {
    return storage?.getItem(key) ?? null
  } catch {
    return null
  }
}

function safeSetStorage(storage, key, value) {
  try {
    storage?.setItem(key, value)
  } catch {}
}

/**
 * Check Paper2Code eligibility on Research Mode viewer entry and surface a clickable
 * navigation toast at most once per (docId, browser session).
 */
export async function checkPaper2CodeEligibilityAndNotify({
  docId,
  documentMode = 'research',
  locale = '',
  fetchEligibility,
  isCurrent = () => true,
  sessionStorage,
  showActionToast,
  labels,
  navigate,
  pollDelayMs = 1500,
  maxPolls = 2,
}) {
  if (!docId || documentMode !== 'research') {
    return { shown: false, reason: 'not_research' }
  }
  const seenKey = `${PAPER2CODE_TOAST_SEEN_PREFIX}${docId}`
  if (safeGetStorage(sessionStorage, seenKey)) {
    return { shown: false, reason: 'already_shown' }
  }

  let elig = await fetchEligibility(docId, locale)
  let polls = 0
  while (
    isCurrent() &&
    polls < maxPolls &&
    (elig?.status === 'running' || elig?.status === 'pending')
  ) {
    polls += 1
    if (pollDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, pollDelayMs))
    }
    if (!isCurrent()) return { shown: false, reason: 'stale' }
    elig = await fetchEligibility(docId, locale)
  }

  if (!isCurrent()) {
    return { shown: false, reason: 'stale' }
  }
  if (elig?.eligible !== true) {
    return { shown: false, reason: 'ineligible' }
  }

  safeSetStorage(sessionStorage, seenKey, '1')
  const hasRepo = Array.isArray(elig.detected_repos) && elig.detected_repos.length > 0
  const message = hasRepo ? labels.repoMsg : labels.aiMsg
  const actionLabel = elig.has_project ? labels.actionSaved : labels.actionOpen
  showActionToast(message, {
    actionLabel,
    onAction: () => navigate(docId),
    type: 'info',
    durationMs: 8000,
  })
  return { shown: true, elig }
}
