/**
 * Isolated `srcdoc` iframe host for A2UI `SandboxVisual` widgets.
 *
 * Security invariants:
 * - Always uses `sandbox="allow-scripts"` WITHOUT `allow-same-origin`, `allow-top-navigation`,
 *   `allow-popups`, or `allow-forms` (opaque origin cannot access cookies, storage, or parent DOM).
 * - Embeds strict offline meta CSP (`default-src 'none'`, `connect-src 'none'`,
 *   `base-uri 'none'`, `frame-src 'none'`).
 * - Places bridge `<script>` in `<head>` BEFORE user HTML so unclosed comments/tags cannot swallow it.
 * - Verifies `event.origin === 'null'`, `event.source === iframe.contentWindow`, and per-frame
 *   random `channelToken` on all `postMessage` traffic, and restricts bridged actions via
 *   `sanitizeSandboxBridgeAction`.
 * - Measures height from `#__ep_root__` via `getBoundingClientRect()` (avoiding viewport
 *   `scrollHeight` ResizeObserver feedback loops that previously inflated iframes to 640px).
 */

import { normalizePointer } from './a2uiSurfaceStore.js'

const SANDBOX_INNER_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data:; font-src data:; connect-src 'none'; media-src 'none'; " +
  "object-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none';"

const SAFE_CSS_TOKEN_NAME = /^--ep-[a-z0-9-]+$/i
const UNSAFE_CSS_VALUE = /[{};<>]|url\s*\(|@import|expression\s*\(/i

const SANDBOX_LOCAL_ACTIONS = new Set(['jump_page', 'set_state', 'toggle_state', 'copy_text'])
const SANDBOX_AGENT_COOLDOWN_MS = 3000

export function clampSandboxHeight(rawHeight) {
  const num = Number(rawHeight)
  if (!Number.isFinite(num)) return 280
  return Math.max(140, Math.min(640, Math.round(num)))
}

function escapeStyleClose(css) {
  return String(css || '').replace(/<\/style/gi, '<\\/style')
}

function escapeScriptClose(js) {
  return String(js || '').replace(/<\/script/gi, '<\\/script')
}

function serializeThemeVars(themeTokens) {
  if (!themeTokens || typeof themeTokens !== 'object') return ''
  const lines = []
  for (const [key, rawVal] of Object.entries(themeTokens)) {
    if (!SAFE_CSS_TOKEN_NAME.test(key)) continue
    const val = String(rawVal ?? '').trim()
    if (!val || val.length > 160 || UNSAFE_CSS_VALUE.test(val)) continue
    lines.push(`  ${key}: ${val};`)
  }
  return lines.join('\n')
}

export function readEasyPaperThemeTokens() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return {}
  const style = window.getComputedStyle(document.body || document.documentElement)
  const pick = (name, fallback) => {
    const v = style.getPropertyValue(name).trim()
    return v || fallback
  }
  return {
    '--ep-bg': pick('--chat-bg', pick('--bg-base', '#0f172a')),
    '--ep-surface': pick('--bg-surface', '#1e293b'),
    '--ep-elevated': pick('--bg-elevated', '#273449'),
    '--ep-text': pick('--chat-text', pick('--text-primary', '#e2e8f0')),
    '--ep-text-secondary': pick('--text-secondary', '#94a3b8'),
    '--ep-text-muted': pick('--text-muted', '#64748b'),
    '--ep-border': pick('--chat-border', pick('--border', '#334155')),
    '--ep-accent': pick('--control-accent', pick('--accent', '#3b82f6')),
    '--ep-on-accent': pick('--on-accent', '#ffffff'),
    '--ep-success': pick('--success', '#22c55e'),
    '--ep-warning': pick('--warning', '#f59e0b'),
    '--ep-error': pick('--error', '#ef4444'),
    '--ep-font': pick('--font-sans', 'system-ui, -apple-system, sans-serif'),
  }
}

export function buildSandboxSrcdoc({ html = '', css = '', js = '', themeTokens = {}, channelToken = '' }) {
  const varsCss = serializeThemeVars(themeTokens)
  const safeCss = escapeStyleClose(css)
  const safeJs = escapeScriptClose(js)
  const tokenJson = JSON.stringify(String(channelToken || ''))

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="${SANDBOX_INNER_CSP}" />
<style>
:root {
${varsCss}
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  height: auto;
  min-height: 0;
  background: var(--ep-surface, transparent);
  color: var(--ep-text, inherit);
  font-family: var(--ep-font, system-ui, -apple-system, sans-serif);
  font-size: 13px;
  line-height: 1.5;
  overflow-x: hidden;
}
#__ep_root__ {
  padding: 14px;
  display: flow-root;
}
button, input, select {
  font: inherit;
  color: inherit;
}
${safeCss}
</style>
<script>
(function () {
  var TOKEN = ${tokenJson};
  var lastReported = 0;
  function post(payload) {
    try {
      window.parent.postMessage(Object.assign({ token: TOKEN }, payload), '*');
    } catch (_) {}
  }
  function reportHeight() {
    var root = document.getElementById('__ep_root__');
    if (!root) return;
    var rectH = Math.ceil(root.getBoundingClientRect().height);
    var scrollH = Math.ceil(root.scrollHeight || 0);
    var h = Math.max(rectH, scrollH);
    if (h > 0 && Math.abs(h - lastReported) >= 2) {
      lastReported = h;
      post({ type: 'ep:resize', height: h });
    }
  }
  window.easypaper = Object.freeze({
    resize: function () { lastReported = 0; reportHeight(); },
    emitAction: function (action) {
      if (!action || typeof action !== 'object') return;
      post({ type: 'ep:action', action: action });
    }
  });
  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (!d || d.token !== TOKEN || d.type !== 'ep:theme' || !d.tokens) return;
    var root = document.documentElement;
    Object.keys(d.tokens).forEach(function (k) {
      if (/^--ep-[a-z0-9-]+$/i.test(k)) root.style.setProperty(k, String(d.tokens[k]));
    });
  });
  window.addEventListener('error', function (ev) {
    post({ type: 'ep:error', message: String((ev && ev.message) || 'Visual script error') });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var msg = ev && ev.reason ? (ev.reason.message || String(ev.reason)) : 'Visual error';
    post({ type: 'ep:error', message: String(msg) });
  });
  function attachObserver() {
    var root = document.getElementById('__ep_root__');
    if (typeof ResizeObserver !== 'undefined' && root) {
      try {
        new ResizeObserver(reportHeight).observe(root);
      } catch (_) {}
    }
    reportHeight();
    setTimeout(reportHeight, 80);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachObserver, { once: true });
  } else {
    attachObserver();
  }
  window.addEventListener('load', reportHeight);
})();
</script>
</head>
<body>
<div id="__ep_root__">
${String(html || '')}
</div>
${safeJs.trim() ? `<script>\ntry {\n${safeJs}\n} catch (e) {\n  if (window.parent) { try { window.parent.postMessage({ token: ${tokenJson}, type: 'ep:error', message: String(e && e.message || e) }, '*'); } catch (_) {} }\n}\n</script>` : ''}
</body>
</html>`
}

export function isValidSandboxMessage(event, expectedWindow, expectedToken) {
  if (!event || !expectedWindow || !expectedToken) return false
  if (event.origin !== 'null') return false
  if (event.source !== expectedWindow) return false
  const data = event.data
  if (!data || typeof data !== 'object') return false
  return data.token === expectedToken
}

export function sanitizeSandboxBridgeAction(rawAction, context = {}) {
  if (!rawAction || typeof rawAction !== 'object') return null
  const name = String(rawAction.name || rawAction.actionName || '').trim()
  const scope = String(rawAction.scope || '').trim().toLowerCase() ||
    (SANDBOX_LOCAL_ACTIONS.has(name) ? 'local' : (name === 'ask_followup' ? 'agent' : ''))

  const allowedDocIds = context.allowedDocIds instanceof Set ? context.allowedDocIds : null
  const totalPagesByDoc = context.totalPagesByDoc && typeof context.totalPagesByDoc === 'object'
    ? context.totalPagesByDoc
    : {}
  const defaultDocId = typeof context.defaultDocId === 'string' && context.defaultDocId.trim()
    ? context.defaultDocId.trim()
    : null

  if (scope === 'local') {
    if (!SANDBOX_LOCAL_ACTIONS.has(name)) return null

    if (name === 'jump_page') {
      const explicitDoc = typeof rawAction.doc_id === 'string' && rawAction.doc_id.trim()
        ? rawAction.doc_id.trim()
        : null
      const docId = explicitDoc || defaultDocId
      if (allowedDocIds) {
        if (!docId || !allowedDocIds.has(docId)) return null
      } else if (!docId) {
        return null
      }
      const pageNum = Number(rawAction.page_num)
      if (!Number.isInteger(pageNum) || pageNum < 1) return null
      const maxPages = Number(totalPagesByDoc[docId] || 0)
      if (maxPages > 0 && pageNum > maxPages) return null
      const out = { scope: 'local', name: 'jump_page', doc_id: docId, page_num: pageNum }
      if (typeof rawAction.quote === 'string' && rawAction.quote.trim()) {
        out.quote = rawAction.quote.trim().slice(0, 300)
      }
      return out
    }

    if (name === 'set_state' || name === 'toggle_state') {
      const path = normalizePointer(rawAction.path)
      if (!path) return null
      if (name === 'toggle_state') return { scope: 'local', name: 'toggle_state', path }
      const val = rawAction.value
      if (
        val === null
        || typeof val === 'boolean'
        || (typeof val === 'number' && Number.isFinite(val))
        || typeof val === 'string'
      ) {
        return {
          scope: 'local',
          name: 'set_state',
          path,
          value: typeof val === 'string' ? val.slice(0, 400) : val,
        }
      }
      return null
    }

    if (name === 'copy_text') {
      const text = typeof rawAction.text === 'string' ? rawAction.text.trim() : ''
      if (!text) return null
      return { scope: 'local', name: 'copy_text', text: text.slice(0, 2000) }
    }
    return null
  }

  if (scope === 'agent' && name === 'ask_followup') {
    if (!context.userActive) return null
    const prompt = typeof rawAction.prompt === 'string' ? rawAction.prompt.trim() : ''
    if (!prompt) return null
    return { scope: 'agent', name: 'ask_followup', prompt: prompt.slice(0, 400) }
  }

  return null
}

function generateChannelToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return 'ep_sb_' + crypto.randomUUID().replace(/-/g, '')
  }
  return 'ep_sb_' + Math.random().toString(36).slice(2) + Date.now().toString(36)
}

export function createSandboxVisualElement(component, { onAction, bridgeContext = {}, t: rawT } = {}) {
  const t = typeof rawT === 'function' ? rawT : (_k, fallback) => fallback || ''
  const wrap = document.createElement('section')
  wrap.className = 'a2ui-sandbox-wrap'
  wrap.dataset.a2uiComponent = component.id

  const header = document.createElement('div')
  header.className = 'a2ui-sandbox-header'

  const titleGroup = document.createElement('div')
  titleGroup.className = 'a2ui-sandbox-title-group'
  const titleEl = document.createElement('span')
  titleEl.className = 'a2ui-sandbox-title'
  titleEl.textContent = component.title || t('chat:a2ui.sandboxBadge') || 'Interactive Visual'
  const badgeEl = document.createElement('span')
  badgeEl.className = 'a2ui-sandbox-tag'
  badgeEl.textContent = t('chat:a2ui.sandboxBadge') || 'Interactive Visual'
  titleGroup.append(titleEl, badgeEl)

  const controls = document.createElement('div')
  controls.className = 'a2ui-sandbox-controls'
  const resetBtn = document.createElement('button')
  resetBtn.type = 'button'
  resetBtn.className = 'a2ui-sandbox-btn'
  resetBtn.textContent = t('chat:a2ui.sandboxReset') || 'Reset'
  const expandBtn = document.createElement('button')
  expandBtn.type = 'button'
  expandBtn.className = 'a2ui-sandbox-btn'
  expandBtn.textContent = t('chat:a2ui.sandboxExpand') || 'Expand'
  controls.append(resetBtn, expandBtn)

  header.append(titleGroup, controls)
  wrap.appendChild(header)

  const errorBanner = document.createElement('div')
  errorBanner.className = 'a2ui-sandbox-error hidden'
  wrap.appendChild(errorBanner)

  const iframe = document.createElement('iframe')
  iframe.className = 'a2ui-sandbox-frame'
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.setAttribute('referrerpolicy', 'no-referrer')
  iframe.setAttribute('loading', 'lazy')
  iframe.setAttribute('title', component.title || 'Interactive Visual')

  let baseHeight = clampSandboxHeight(component.height)
  let expanded = false
  iframe.style.height = `${baseHeight}px`

  let channelToken = generateChannelToken()
  let allowNextLoad = false
  let lastAgentDispatchAt = 0

  const showError = (msg) => {
    errorBanner.textContent = msg || component.fallbackText || t('chat:a2ui.sandboxError') || 'Visual failed to render.'
    errorBanner.classList.remove('hidden')
  }

  const mountSrcdoc = () => {
    channelToken = generateChannelToken()
    allowNextLoad = true
    errorBanner.classList.add('hidden')
    errorBanner.textContent = ''
    iframe.srcdoc = buildSandboxSrcdoc({
      html: component.html || '',
      css: component.css || '',
      js: component.js || '',
      themeTokens: readEasyPaperThemeTokens(),
      channelToken,
    })
  }

  // Kill-switch against unexpected iframe self-navigation (any load not initiated by mountSrcdoc)
  iframe.addEventListener('load', () => {
    if (allowNextLoad) {
      allowNextLoad = false
      return
    }
    channelToken = generateChannelToken()
    allowNextLoad = true
    iframe.srcdoc = ''
    showError()
  })

  mountSrcdoc()
  wrap.appendChild(iframe)

  if (component.caption) {
    const cap = document.createElement('div')
    cap.className = 'a2ui-sandbox-caption'
    cap.textContent = component.caption
    wrap.appendChild(cap)
  }

  resetBtn.addEventListener('click', () => {
    mountSrcdoc()
  })

  expandBtn.addEventListener('click', () => {
    expanded = !expanded
    iframe.style.height = `${expanded ? Math.max(baseHeight, 520) : baseHeight}px`
    expandBtn.textContent = expanded
      ? (t('chat:a2ui.sandboxCollapse') || 'Compact')
      : (t('chat:a2ui.sandboxExpand') || 'Expand')
  })

  const onMessage = (event) => {
    if (!iframe.isConnected) {
      cleanup()
      return
    }
    if (!isValidSandboxMessage(event, iframe.contentWindow, channelToken)) return
    const msg = event.data
    if (msg.type === 'ep:resize') {
      baseHeight = clampSandboxHeight(msg.height)
      if (!expanded) iframe.style.height = `${baseHeight}px`
    } else if (msg.type === 'ep:action' && msg.action && typeof onAction === 'function') {
      const userActive = Boolean(navigator?.userActivation?.isActive)
      const sanitized = sanitizeSandboxBridgeAction(msg.action, {
        ...bridgeContext,
        userActive,
      })
      if (!sanitized) return
      if (sanitized.scope === 'agent') {
        const now = Date.now()
        if (now - lastAgentDispatchAt < SANDBOX_AGENT_COOLDOWN_MS) return
        lastAgentDispatchAt = now
      }
      onAction(sanitized)
    } else if (msg.type === 'ep:error') {
      showError()
    }
  }

  let themeObserver = null
  if (typeof MutationObserver !== 'undefined' && document.body) {
    themeObserver = new MutationObserver(() => {
      if (!iframe.isConnected) {
        cleanup()
        return
      }
      try {
        iframe.contentWindow?.postMessage(
          { token: channelToken, type: 'ep:theme', tokens: readEasyPaperThemeTokens() },
          '*',
        )
      } catch { /* ignore */ }
    })
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-theme-id', 'class', 'style'] })
  }

  const cleanup = () => {
    window.removeEventListener('message', onMessage)
    if (themeObserver) {
      themeObserver.disconnect()
      themeObserver = null
    }
  }

  window.addEventListener('message', onMessage)
  wrap._a2uiCleanup = cleanup
  return wrap
}
