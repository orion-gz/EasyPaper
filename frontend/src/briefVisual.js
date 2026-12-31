// The at-a-glance picture of the briefing: request, waiting, display and retry, for the viewer and Notes.
import { t } from './i18n.js'
import { getModeSetting } from './modeSettings.js'
import { fetchBriefVisual, startBriefVisual } from './library.js'
import { createSandboxVisualElement } from './a2ui/sandboxVisualHost.js'

const POLL_INTERVAL_MS = 3000
const POLL_MAX_ATTEMPTS = 180 // longer than the 480 seconds the server allows itself
const MAX_HEIGHT = 2400 // the briefing scrolls, so the picture does not scroll inside itself
// Comes before the styles of the model. Narrow screens may scroll a wide drawing but never cut it off.
// Motion is reduced to near zero instead of `none`: an element that fades in would otherwise stay invisible.
const BASE_CSS = `
#__ep_root__ { overflow-x: auto; overflow-wrap: anywhere; word-break: keep-all; }
.ep-cite { white-space: nowrap; flex-shrink: 0; }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important; animation-delay: 0s !important; animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important; transition-delay: 0s !important;
  }
}
`

export function briefVisualEnabled(mode) {
  return (mode || 'research') === 'research'
    && !getModeSetting('disableInteractiveChatWidgets', 'research')
    && !getModeSetting('disableSandboxChatVisuals', 'research')
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text) node.textContent = text
  return node
}

/** Fills `container` and returns the function that stops waiting and empties it again. */
export function mountBriefVisual(container, { docId, targetLang, totalPages, onJumpPage }) {
  let run = 0
  let shown = ''
  let shownArtifactId = ''
  let notifiedArtifactId = ''
  let frame = null
  const button = (label, force) => {
    const node = element('button', 'brief-visual-btn', label)
    node.type = 'button'
    node.addEventListener('click', () => { void load(force) })
    return node
  }
  const header = element('div', 'brief-visual-header')
  const redraw = button(t('common:briefing.visualRedraw'), true)
  const status = element('div', 'brief-visual-state')
  status.setAttribute('role', 'status')
  const host = element('div', 'chat-a2ui-host')
  const note = element('p', 'brief-visual-note', t('common:briefing.visualNote'))
  header.append(element('h3', '', t('common:briefing.visualTitle')))
  status.hidden = note.hidden = true
  container.replaceChildren(header, status, host, note)

  function drop() {
    frame?._a2uiCleanup()
    host.replaceChildren()
    frame = null
  }

  function show(visual, artifactId = '') {
    const root = visual?.components?.find(item => item.id === visual.rootId)
    const nextArtifactId = String(artifactId || visual?.artifactId || '').trim()
    if (!root) return
    const key = JSON.stringify(root)
    if (key === shown && nextArtifactId === shownArtifactId) return
    shown = key
    shownArtifactId = nextArtifactId
    drop()
    const mergedRoot = { ...root, css: BASE_CSS + (root.css || '') }
    const exportSurface = {
      ...visual,
      artifactId: nextArtifactId || visual.artifactId,
      components: visual.components.map(item => (item.id === visual.rootId ? mergedRoot : item)),
    }
    frame = createSandboxVisualElement(mergedRoot, {
      t,
      maxHeight: MAX_HEIGHT,
      artifactId: nextArtifactId,
      surfacePayload: exportSurface,
      onOpenArtifact: (id) => {
        location.hash = `#chats?artifact=${encodeURIComponent(id)}`
      },
      bridgeContext: { allowedDocIds: new Set([docId]), totalPagesByDoc: { [docId]: totalPages }, defaultDocId: docId },
      onAction: action => {
        // The click that opened the briefing still counts as a gesture for some seconds, so a script could
        // use it to leave the page. A real click on a link also puts focus into the inline or expanded picture.
        const focused = frame?._a2uiContainsActiveElement
          ? frame._a2uiContainsActiveElement()
          : frame?.contains(document.activeElement)
        const clicked = navigator.userActivation?.isActive && focused
        if (action.name === 'jump_page' && clicked) onJumpPage(action.page_num)
      },
    })
    host.append(frame)
  }

  // `retryForce`: a failed run needs a new one, a lost connection only has to ask again.
  function render(state, retryForce = false) {
    show(state.visual, state.artifact_id)
    if (state.status === 'ready' && state.artifact_id && state.artifact_id !== notifiedArtifactId) {
      notifiedArtifactId = state.artifact_id
      document.dispatchEvent(new CustomEvent('easypaper:artifacts-updated', {
        detail: { artifactId: state.artifact_id, docId },
      }))
    }
    const text = {
      pending: t('common:briefing.visualPending'),
      failed: t('common:briefing.visualFailed'),
      unavailable: t('common:briefing.visualLocalOnly'),
    }[state.status] || ''
    status.hidden = !text
    if (status.firstChild?.textContent !== text || state.status === 'failed') {
      status.replaceChildren(element('span', '', text))
      if (state.status === 'failed') status.append(button(t('common:briefing.retry'), retryForce))
    }
    if (frame) header.append(redraw)
    redraw.disabled = state.status === 'pending'
    note.hidden = !frame
  }

  async function load(force) {
    const current = ++run
    // A stored picture arrives at once, so the first request does not flash a waiting message.
    if (current > 1) render({ status: 'pending' })
    try {
      let state = await startBriefVisual(docId, targetLang, force)
      for (let attempt = 0; state.status === 'pending' && attempt < POLL_MAX_ATTEMPTS; attempt++) {
        if (current !== run) return
        render(state)
        await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS))
        if (current !== run) return
        state = await fetchBriefVisual(docId, targetLang)
      }
      if (current !== run) return
      const done = state.status === 'ready' || state.status === 'unavailable'
      render(done ? state : { ...state, status: 'failed' }, state.status === 'failed')
    } catch (error) {
      if (current !== run) return
      console.error('Brief visual failed:', error)
      render({ status: 'failed' })
    }
  }

  void load(false)
  return () => {
    run++
    drop()
    container.replaceChildren()
  }
}
