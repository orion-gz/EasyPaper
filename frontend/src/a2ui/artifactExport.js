/**
 * Zero-dependency offline HTML & 2x HiDPI PNG export engine for EasyPaper
 * `SandboxVisual`, declarative `A2UI`, and hybrid composite artifacts.
 *
 * Security invariants:
 * - Never weakens iframe sandboxing (`sandbox="allow-scripts"` without `allow-same-origin`).
 * - Never injects untrusted iframe DOM snapshots into the parent document DOM.
 * - Never uses `html2canvas` (fails on opaque origins and CSS Color 4 `color(srgb ...)`).
 * - Uses SVG `<foreignObject>` -> `data:image/svg+xml;charset=utf-8,...` -> `<canvas>` PNG,
 *   wrapping embedded `<style>` CSS in XML `<![CDATA[...]]>` with `]]>` escaped.
 */

import {
  buildSandboxSrcdoc,
  clampSandboxHeight,
  isValidSandboxMessage,
  loadOfflineKatexCss,
  readEasyPaperThemeTokens,
  renderSandboxHtmlMath,
} from './sandboxVisualHost.js'

const STANDALONE_A2UI_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data:; font-src data:; connect-src 'none'; media-src 'none'; " +
  "object-src 'none'; form-action 'none'; base-uri 'none';"

const WINDOWS_RESERVED_BASENAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const UNSAFE_FILENAME_CHARS = /[<>:"/\\|?*\x00-\x1f]/g
const MAX_PNG_EDGE = 8192

const A2UI_THEME_VAR_NAMES = [
  '--bg-base', '--bg-surface', '--bg-elevated', '--bg-hover',
  '--chat-bg', '--chat-text', '--chat-border',
  '--text-primary', '--text-secondary', '--text-muted',
  '--border', '--border-strong',
  '--control-accent', '--accent', '--on-accent',
  '--ink-btn-bg', '--ink-btn-fg', '--ink-btn-hover',
  '--info', '--success', '--warning', '--error',
  '--font-body', '--font-reading', '--font-mono',
  '--a2ui-border', '--a2ui-border-subtle', '--a2ui-surface',
  '--a2ui-well', '--a2ui-hover', '--a2ui-accent',
  '--a2ui-series-accent', '--a2ui-series-info', '--a2ui-series-success',
  '--a2ui-series-warning', '--a2ui-series-danger', '--a2ui-ease',
]

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeStyleClose(css) {
  return String(css || '').replace(/<\/style/gi, '<\\/style')
}

function wrapCdata(cssText) {
  return `<![CDATA[${String(cssText || '').replace(/\]\]>/g, ']]]]><![CDATA[>')}]]>`
}

function generateTempToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ep_exp_${crypto.randomUUID().replace(/-/g, '')}`
  }
  return `ep_exp_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

function findRootComponent(surface) {
  if (!surface || typeof surface !== 'object' || !Array.isArray(surface.components)) return null
  return surface.components.find((c) => c && typeof c === 'object' && c.id === surface.rootId) || null
}

function inferTitle(surface, explicitTitle) {
  const cleaned = String(explicitTitle || '').trim()
  if (cleaned) return cleaned
  const root = findRootComponent(surface)
  if (root?.title && String(root.title).trim()) return String(root.title).trim()
  const titled = surface?.components?.find((c) => c && typeof c.title === 'string' && c.title.trim())
  return titled ? titled.title.trim() : 'Interactive Visual'
}

export function sanitizeArtifactFilename(title, ext = 'html') {
  const cleanExt = ext === 'png' ? 'png' : 'html'
  let base = String(title || '')
    .replace(UNSAFE_FILENAME_CHARS, ' ')
    .replace(/[^\p{L}\p{N}\s._-]+/gu, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[\s._-]+|[\s._-]+$/g, '')
    .slice(0, 80)
    .replace(/^[\s._-]+|[\s._-]+$/g, '')

  if (!base) base = 'artifact'
  if (WINDOWS_RESERVED_BASENAME.test(base)) base = `artifact-${base}`
  return `${base}.${cleanExt}`
}

async function buildStandaloneSandboxDoc(comp, fallbackTitle) {
  const rawHtml = comp?.html || ''
  const { html: mathHtml, hasMath } = renderSandboxHtmlMath(rawHtml)
  let finalHtml = rawHtml
  let extraCss = ''
  if (hasMath) {
    const katexCss = await loadOfflineKatexCss()
    if (katexCss) {
      finalHtml = mathHtml
      extraCss = katexCss
    } else {
      finalHtml = renderSandboxHtmlMath(rawHtml, { output: 'mathml' }).html
    }
  }
  return buildSandboxSrcdoc({
    html: finalHtml,
    css: comp?.css || '',
    js: comp?.js || '',
    extraCss,
    themeTokens: readEasyPaperThemeTokens(),
    channelToken: '',
    expanded: true,
    standalone: true,
    title: comp?.title || fallbackTitle,
  })
}

function rewriteBodySelectors(selectorText) {
  return String(selectorText || '')
    .split(',')
    .map((part) => part.replace(/(^|[\s>+~])body(?=([.#:\[\s>+~]|$))/g, '$1.ep-export-body'))
    .join(',')
}

function collectMatchingRules(rules, matcher, out, { rewriteBody = false } = {}) {
  for (const rule of Array.from(rules || [])) {
    if (rule.type === (globalThis.CSSRule?.STYLE_RULE ?? 1)) {
      if (rule.selectorText && matcher(rule.selectorText)) {
        if (rewriteBody) {
          const braceIdx = rule.cssText.indexOf('{')
          if (braceIdx !== -1) {
            const rewrittenHead = rewriteBodySelectors(rule.cssText.slice(0, braceIdx))
            out.push(`${rewrittenHead}${rule.cssText.slice(braceIdx)}`)
            continue
          }
        }
        out.push(rule.cssText)
      }
    } else if (rule.cssRules && rule.cssRules.length) {
      const nested = []
      collectMatchingRules(rule.cssRules, matcher, nested, { rewriteBody })
      if (nested.length && rule.conditionText) {
        const atName = rule.constructor?.name === 'CSSContainerRule'
          ? '@container'
          : (rule.constructor?.name === 'CSSSupportsRule' ? '@supports' : '@media')
        out.push(`${atName} ${rule.conditionText} {\n${nested.join('\n')}\n}`)
      } else if (nested.length) {
        out.push(...nested)
      }
    }
  }
}

function collectA2uiCss({ rewriteBody = false } = {}) {
  if (typeof document === 'undefined') return ''
  const out = []
  const matcher = (selector) => /(?:\.a2ui-|\.chat-a2ui-host)/.test(selector)
  for (const sheet of Array.from(document.styleSheets || [])) {
    try {
      collectMatchingRules(sheet.cssRules, matcher, out, { rewriteBody })
    } catch { /* ignore cross-origin or inaccessible stylesheets */ }
  }
  return out.join('\n')
}

function serializeHostThemeCss(hostEl) {
  if (typeof window === 'undefined' || typeof document === 'undefined') return ''
  const body = document.body || document.documentElement
  const bodyStyle = window.getComputedStyle(body)
  const hostStyle = hostEl ? window.getComputedStyle(hostEl) : bodyStyle
  const isLight = Boolean(body?.classList?.contains('light-theme'))
  const vars = readEasyPaperThemeTokens()
  const lines = []
  const seen = new Set()

  const add = (name, val) => {
    if (!val || seen.has(name)) return
    const cleaned = String(val).trim()
    if (!cleaned || cleaned.length > 200 || /[{};<>]/.test(cleaned)) return
    seen.add(name)
    lines.push(`  ${name}: ${cleaned};`)
  }

  for (const [k, v] of Object.entries(vars)) add(k, v)
  for (const name of A2UI_THEME_VAR_NAMES) {
    const val = hostStyle.getPropertyValue(name) || bodyStyle.getPropertyValue(name)
    if (val) add(name, val)
  }

  if (!seen.has('--bg-base')) add('--bg-base', vars['--ep-bg'] || (isLight ? '#f1f1ee' : '#0e0f11'))
  if (!seen.has('--bg-surface')) add('--bg-surface', vars['--ep-surface'] || (isLight ? '#ffffff' : '#15171a'))
  if (!seen.has('--text-primary')) add('--text-primary', vars['--ep-text'] || (isLight ? '#17181a' : '#eceef0'))
  if (!seen.has('--text-secondary')) add('--text-secondary', vars['--ep-text-secondary'] || (isLight ? '#52565e' : '#9ea4ae'))
  if (!seen.has('--chat-bg')) add('--chat-bg', vars['--ep-bg'] || (isLight ? '#f1f1ee' : '#0e0f11'))
  if (!seen.has('--chat-text')) add('--chat-text', vars['--ep-text'] || (isLight ? '#17181a' : '#eceef0'))
  if (!seen.has('--control-accent')) add('--control-accent', vars['--ep-accent'] || (isLight ? '#264b8a' : '#6b96e6'))
  return `:root {\n${lines.join('\n')}\n}`
}

function buildStandaloneInteractionScript(algoMap) {
  const safeAlgoJson = JSON.stringify(algoMap || {}).replace(/</g, '\\u003c')
  return `(function () {
  var ALGO_DATA = ${safeAlgoJson};
  document.addEventListener('click', function (ev) {
    var tabBtn = ev.target && ev.target.closest ? ev.target.closest('.a2ui-tabs .a2ui-tab-btn[role="tab"]') : null;
    if (tabBtn) {
      var tabsRoot = tabBtn.closest('.a2ui-tabs');
      if (!tabsRoot) return;
      var targetId = tabBtn.getAttribute('aria-controls');
      var btns = tabsRoot.querySelectorAll('.a2ui-tab-btn[role="tab"]');
      for (var i = 0; i < btns.length; i++) {
        if (btns[i].closest('.a2ui-tabs') !== tabsRoot) continue;
        var active = btns[i] === tabBtn;
        btns[i].setAttribute('aria-selected', active ? 'true' : 'false');
        btns[i].tabIndex = active ? 0 : -1;
        btns[i].classList.toggle('active', active);
      }
      var panels = tabsRoot.querySelectorAll('.a2ui-tabpanel[role="tabpanel"]');
      for (var j = 0; j < panels.length; j++) {
        if (panels[j].closest('.a2ui-tabs') !== tabsRoot) continue;
        panels[j].hidden = panels[j].id !== targetId;
      }
      return;
    }
    var algoEl = ev.target && ev.target.closest ? ev.target.closest('.a2ui-algo') : null;
    if (!algoEl) return;
    var algoId = algoEl.getAttribute('data-a2ui-id') || '';
    var steps = ALGO_DATA[algoId];
    if (!Array.isArray(steps) || !steps.length) return;
    var navBtn = ev.target.closest('.a2ui-algo-nav-btn');
    var pillBtn = ev.target.closest('.a2ui-algo-step-pill');
    if (!navBtn && !pillBtn) return;
    var cur = Number(algoEl.getAttribute('data-active-step') || '0');
    var next = cur;
    if (pillBtn) next = Number(pillBtn.getAttribute('data-step-index') || '0');
    else if (navBtn) next = cur + (navBtn.getAttribute('data-dir') === 'prev' ? -1 : 1);
    next = Math.max(0, Math.min(steps.length - 1, next));
    algoEl.setAttribute('data-active-step', String(next));
    var counter = algoEl.querySelector('.a2ui-algo-counter');
    if (counter) counter.textContent = (next + 1) + ' / ' + steps.length;
    var prev = algoEl.querySelector('.a2ui-algo-nav-btn[data-dir="prev"]');
    var nxt = algoEl.querySelector('.a2ui-algo-nav-btn[data-dir="next"]');
    if (prev) prev.disabled = next <= 0;
    if (nxt) nxt.disabled = next >= steps.length - 1;
    var pills = algoEl.querySelectorAll('.a2ui-algo-step-pill');
    for (var p = 0; p < pills.length; p++) {
      var isAct = p === next;
      pills[p].classList.toggle('is-active', isAct);
      pills[p].setAttribute('aria-selected', isAct ? 'true' : 'false');
    }
    var body = algoEl.querySelector('.a2ui-algo-body');
    var st = steps[next];
    if (body && st) {
      while (body.firstChild) body.removeChild(body.firstChild);
      var tDiv = document.createElement('div');
      tDiv.className = 'a2ui-algo-step-title';
      tDiv.textContent = st.title || '';
      body.appendChild(tDiv);
      if (st.code) {
        var pre = document.createElement('pre');
        pre.className = 'a2ui-algo-code';
        var code = document.createElement('code');
        code.textContent = st.code;
        pre.appendChild(code);
        body.appendChild(pre);
      }
      if (st.detail) {
        var dDiv = document.createElement('div');
        dDiv.className = 'a2ui-algo-detail';
        dDiv.textContent = st.detail;
        body.appendChild(dDiv);
      }
    }
  });
})();`
}

function resolveSurfaceEl(rootEl) {
  if (!rootEl) return null
  if (rootEl.classList?.contains?.('a2ui-surface')) return rootEl
  return rootEl.querySelector?.('.a2ui-surface') || null
}

async function renderTemporarySurface(surface) {
  const { renderA2uiSurface } = await import('./a2uiRenderer.js')
  return renderA2uiSurface(surface, {
    disableAgentActions: true,
    hideExportToolbar: true,
    allowSandboxVisual: true,
    t: (k, fb) => (typeof fb === 'string' ? fb : k),
  })
}

export async function buildStandaloneArtifactHtml({ surface, title, rootEl } = {}) {
  const rootComp = findRootComponent(surface)
  const resolvedTitle = inferTitle(surface, title)

  if (rootComp?.type === 'SandboxVisual') {
    return buildStandaloneSandboxDoc(rootComp, resolvedTitle)
  }

  let surfaceEl = resolveSurfaceEl(rootEl)
  let tempSurfaceEl = null
  try {
    if (!surfaceEl && surface) {
      tempSurfaceEl = await renderTemporarySurface(surface)
      surfaceEl = tempSurfaceEl
    }
    if (!surfaceEl) {
      throw new Error('Unable to serialize artifact surface to HTML')
    }

    const clone = surfaceEl.cloneNode(true)
    clone.querySelectorAll('.a2ui-export-strip, .a2ui-sandbox-controls, .a2ui-sandbox-error').forEach((n) => n.remove())

    const sandboxById = new Map()
    for (const comp of surface?.components || []) {
      if (comp && comp.type === 'SandboxVisual' && comp.id) {
        sandboxById.set(comp.id, comp)
      }
    }
    const clonedFrames = clone.querySelectorAll('iframe.a2ui-sandbox-frame')
    for (const frame of clonedFrames) {
      const wrap = frame.closest?.('.a2ui-sandbox-wrap')
      const compId = wrap?.dataset?.a2uiComponent || wrap?.getAttribute?.('data-a2ui-component') || ''
      const comp = sandboxById.get(compId)
      if (!comp) continue
      const nestedSrcdoc = await buildStandaloneSandboxDoc(comp, comp.title || resolvedTitle)
      frame.setAttribute('sandbox', 'allow-scripts')
      frame.setAttribute('referrerpolicy', 'no-referrer')
      frame.setAttribute('loading', 'eager')
      frame.setAttribute('srcdoc', nestedSrcdoc)
      if (!frame.style.height) {
        frame.style.height = `${clampSandboxHeight(comp.height, 2400)}px`
      }
    }

    const hasKatex = Boolean(clone.querySelector('.katex'))
    const katexCss = hasKatex ? await loadOfflineKatexCss() : ''
    const themeCss = serializeHostThemeCss(surfaceEl.closest?.('.chat-a2ui-host') || surfaceEl)
    const a2uiCss = collectA2uiCss()
    const body = document.body || document.documentElement
    const isLight = Boolean(body?.classList?.contains('light-theme'))
    const rawLayout = body?.dataset?.uiLayout || document.documentElement?.dataset?.uiLayout || 'dock'
    const bodyClasses = isLight ? ' class="light-theme"' : ''

    const algoMap = {}
    for (const comp of surface?.components || []) {
      if (comp && comp.type === 'AlgorithmStepper' && comp.id && Array.isArray(comp.steps)) {
        algoMap[comp.id] = comp.steps.map((st) => ({
          title: st?.title || '',
          code: st?.code || '',
          detail: st?.detail || '',
        }))
      }
    }
    const interactionScript = buildStandaloneInteractionScript(algoMap)
    const bodyHtml = clone.outerHTML.replace(/<\/script/gi, '<\\/script')

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(resolvedTitle)}</title>
<meta http-equiv="Content-Security-Policy" content="${STANDALONE_A2UI_CSP}" />
<style>
${escapeStyleClose(themeCss)}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg-base, var(--ep-bg, #0e0f11));
  color: var(--text-primary, var(--ep-text, #eceef0));
  font-family: var(--font-body, var(--ep-font, system-ui, -apple-system, sans-serif));
  font-size: 13px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
.ep-standalone-shell {
  max-width: 1120px;
  margin: 0 auto;
  padding: 24px;
}
.chat-a2ui-host { margin-top: 0; }
${escapeStyleClose(katexCss)}
${escapeStyleClose(a2uiCss)}
</style>
</head>
<body data-ui-layout="${escapeHtml(rawLayout)}"${bodyClasses}>
<main class="ep-standalone-shell">
<div class="chat-a2ui-host">
${bodyHtml}
</div>
</main>
<script>
${interactionScript}
</script>
</body>
</html>`
  } finally {
    tempSurfaceEl?._a2uiCleanup?.()
  }
}

function waitTwoRafs() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    } else {
      setTimeout(resolve, 32)
    }
  })
}

async function captureOffscreenSandboxPng(comp, { width = 860, scale = 2, timeoutMs = 12000 } = {}) {
  if (typeof document === 'undefined' || !document.body) {
    throw new Error('Document unavailable for PNG export')
  }
  const channelToken = generateTempToken()
  const rawHtml = comp?.html || ''
  const { html: mathHtml, hasMath } = renderSandboxHtmlMath(rawHtml)
  let finalHtml = rawHtml
  let extraCss = ''
  if (hasMath) {
    const katexCss = await loadOfflineKatexCss()
    if (katexCss) {
      finalHtml = mathHtml
      extraCss = katexCss
    } else {
      finalHtml = renderSandboxHtmlMath(rawHtml, { output: 'mathml' }).html
    }
  }
  const srcdoc = buildSandboxSrcdoc({
    html: finalHtml,
    css: comp?.css || '',
    js: comp?.js || '',
    extraCss,
    themeTokens: readEasyPaperThemeTokens(),
    channelToken,
    expanded: true,
    standalone: false,
    title: comp?.title || '',
  })

  const iframe = document.createElement('iframe')
  iframe.setAttribute('sandbox', 'allow-scripts')
  iframe.setAttribute('referrerpolicy', 'no-referrer')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.style.position = 'fixed'
  iframe.style.left = '-10000px'
  iframe.style.top = '0'
  iframe.style.width = `${Math.max(320, Math.round(Number(width) || 860))}px`
  iframe.style.height = `${clampSandboxHeight(comp?.height, 2400)}px`
  iframe.style.opacity = '0'
  iframe.style.pointerEvents = 'none'
  iframe.style.border = '0'

  const requestId = `offscreen_png_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  let settled = false
  let captureRequested = false
  let timer = null

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      iframe.remove()
    }
    const fail = (err) => {
      if (settled) return
      settled = true
      cleanup()
      reject(err instanceof Error ? err : new Error(String(err)))
    }
    const succeed = (dataUrl) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(dataUrl)
    }

    const requestCapture = async () => {
      if (settled || captureRequested) return
      captureRequested = true
      await waitTwoRafs()
      if (settled) return
      try {
        iframe.contentWindow?.postMessage(
          { token: channelToken, type: 'ep:capture-png', requestId, scale },
          '*',
        )
      } catch (err) {
        fail(err)
      }
    }

    const onMessage = (event) => {
      if (!isValidSandboxMessage(event, iframe.contentWindow, channelToken)) return
      const msg = event.data
      if (msg.type === 'ep:resize') {
        iframe.style.height = `${clampSandboxHeight(msg.height, 2400)}px`
      } else if (msg.type === 'ep:loaded') {
        void requestCapture()
      } else if (msg.type === 'ep:png' && msg.requestId === requestId) {
        if (typeof msg.dataUrl === 'string' && msg.dataUrl.startsWith('data:image/png;base64,')) {
          succeed(msg.dataUrl)
        } else {
          fail(msg.error || 'Offscreen PNG capture returned invalid data URL')
        }
      }
    }

    timer = setTimeout(() => fail('Timed out waiting for offscreen PNG capture'), Math.max(50, Number(timeoutMs) || 12000))
    window.addEventListener('message', onMessage)
    iframe.srcdoc = srcdoc
    document.body.appendChild(iframe)
  })
}

function freezeDomControls(liveRoot, cloneRoot) {
  const liveCanvases = liveRoot.querySelectorAll('canvas')
  const cloneCanvases = cloneRoot.querySelectorAll('canvas')
  for (let i = 0; i < liveCanvases.length && i < cloneCanvases.length; i += 1) {
    const liveC = liveCanvases[i]
    const cloneC = cloneCanvases[i]
    try {
      if (liveC.width > 0 && liveC.height > 0) {
        const rect = liveC.getBoundingClientRect()
        const imgEl = document.createElement('img')
        imgEl.setAttribute('src', liveC.toDataURL('image/png'))
        imgEl.style.display = 'block'
        imgEl.style.width = rect.width ? `${rect.width}px` : '100%'
        imgEl.style.height = rect.height ? `${rect.height}px` : 'auto'
        cloneC.parentNode?.replaceChild(imgEl, cloneC)
      }
    } catch { /* ignore tainted/empty canvas */ }
  }

  const liveInputs = liveRoot.querySelectorAll('input')
  const cloneInputs = cloneRoot.querySelectorAll('input')
  for (let i = 0; i < liveInputs.length && i < cloneInputs.length; i += 1) {
    const lIn = liveInputs[i]
    const cIn = cloneInputs[i]
    cIn.setAttribute('value', lIn.value || '')
    if (lIn.type === 'checkbox' || lIn.type === 'radio') {
      if (lIn.checked) cIn.setAttribute('checked', 'checked')
      else cIn.removeAttribute('checked')
    }
    if (lIn.type === 'range') {
      const pct = lIn.style?.getPropertyValue?.('--range-pct')
      if (pct) cIn.style?.setProperty?.('--range-pct', pct)
    }
  }

  const liveSelects = liveRoot.querySelectorAll('select')
  const cloneSelects = cloneRoot.querySelectorAll('select')
  for (let i = 0; i < liveSelects.length && i < cloneSelects.length; i += 1) {
    const lOpts = liveSelects[i].options
    const cOpts = cloneSelects[i].options
    for (let j = 0; j < lOpts.length && j < cOpts.length; j += 1) {
      if (lOpts[j].selected) cOpts[j].setAttribute('selected', 'selected')
      else cOpts[j].removeAttribute('selected')
    }
  }

  const liveAreas = liveRoot.querySelectorAll('textarea')
  const cloneAreas = cloneRoot.querySelectorAll('textarea')
  for (let i = 0; i < liveAreas.length && i < cloneAreas.length; i += 1) {
    cloneAreas[i].textContent = liveAreas[i].value || ''
  }
}

function resolveOpaqueHostBg(el) {
  const isOpaque = (c) => c && c !== 'transparent' && !/^rgba\([^,]+,[^,]+,[^,]+,\s*0(?:\.0+)?\s*\)$/i.test(c)
  const check = (node) => {
    try { return node ? window.getComputedStyle(node).backgroundColor : '' } catch { return '' }
  }
  for (const candidate of [el, document.body, document.documentElement]) {
    const bg = check(candidate)
    if (isOpaque(bg)) return bg
  }
  const vars = readEasyPaperThemeTokens()
  return vars['--ep-surface'] || vars['--ep-bg'] || (document.body?.classList?.contains('light-theme') ? '#ffffff' : '#15171a')
}

function readPngDimensions(dataUrl) {
  const prefix = 'data:image/png;base64,'
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) return null
  try {
    // Only need the first 24 bytes (signature + IHDR length + type + width + height)
    const b64Head = dataUrl.slice(prefix.length, prefix.length + 32)
    const binary = atob(b64Head)
    if (binary.length < 24) return null
    const bytes = new Uint8Array(24)
    for (let i = 0; i < 24; i += 1) bytes[i] = binary.charCodeAt(i)
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null
    if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) return null
    const view = new DataView(bytes.buffer)
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    return width > 0 && height > 0 ? { width, height } : null
  } catch {
    return null
  }
}

async function rasterizeHostSurfaceToPng(surfaceEl, { surface, width, scale = 2, timeoutMs = 12000 } = {}) {
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => {})
  }
  const rect = surfaceEl.getBoundingClientRect()
  const liveSandboxWraps = Array.from(surfaceEl.querySelectorAll('.a2ui-sandbox-wrap'))
  const sandboxDataUrls = new Map()
  const sandboxById = new Map()
  for (const comp of surface?.components || []) {
    if (comp && comp.type === 'SandboxVisual' && comp.id) {
      sandboxById.set(comp.id, comp)
    }
  }

  let heightDelta = 0
  for (const wrap of liveSandboxWraps) {
    const wrapRect = wrap.getBoundingClientRect?.()
    if (wrapRect && wrapRect.width === 0 && wrap.offsetParent === null) continue
    const compId = wrap.dataset?.a2uiComponent || wrap.getAttribute?.('data-a2ui-component') || ''
    const liveFrame = wrap.querySelector?.('iframe.a2ui-sandbox-frame')
    const frameRect = liveFrame?.getBoundingClientRect?.()
    const comp = sandboxById.get(compId)
    const frameW = Math.max(1, frameRect?.width || rect.width || width || 860)
    const frameH = Math.max(0, frameRect?.height || (comp ? clampSandboxHeight(comp.height, 2400) : 0))
    let dataUrl = ''
    if (typeof wrap._a2uiCapturePng === 'function' && surfaceEl.isConnected && !surfaceEl.dataset?.epOffscreen) {
      dataUrl = await wrap._a2uiCapturePng({ scale, timeoutMs })
    } else if (comp) {
      dataUrl = await captureOffscreenSandboxPng(comp, {
        width: width || Math.round(frameW) || 860,
        scale,
        timeoutMs,
      })
    }
    if (dataUrl) {
      sandboxDataUrls.set(compId, dataUrl)
      const dims = readPngDimensions(dataUrl)
      if (dims) {
        const renderedImgH = Math.ceil((dims.height / dims.width) * frameW)
        heightDelta += Math.max(0, renderedImgH - frameH)
      }
    }
  }

  const w = Math.max(1, Math.ceil(Math.max(rect.width || 0, surfaceEl.scrollWidth || 0, width || 0)))
  const h = Math.max(1, Math.ceil(Math.max(rect.height || 0, surfaceEl.scrollHeight || 0)) + heightDelta)
  let effScale = Number.isFinite(Number(scale)) ? Math.max(1, Math.min(3, Number(scale))) : 2
  if (w * effScale > MAX_PNG_EDGE) effScale = Math.max(1, MAX_PNG_EDGE / w)
  if (h * effScale > MAX_PNG_EDGE) effScale = Math.min(effScale, Math.max(1, MAX_PNG_EDGE / h))

  const clone = surfaceEl.cloneNode(true)
  freezeDomControls(surfaceEl, clone)
  clone.querySelectorAll('.a2ui-export-strip, .a2ui-sandbox-controls, .a2ui-sandbox-error').forEach((n) => n.remove())

  for (const wrap of clone.querySelectorAll('.a2ui-sandbox-wrap')) {
    const compId = wrap.dataset?.a2uiComponent || wrap.getAttribute?.('data-a2ui-component') || ''
    const dataUrl = sandboxDataUrls.get(compId)
    const frame = wrap.querySelector('iframe.a2ui-sandbox-frame')
    if (frame && dataUrl) {
      const img = document.createElement('img')
      img.setAttribute('src', dataUrl)
      img.style.display = 'block'
      img.style.width = '100%'
      img.style.height = 'auto'
      frame.parentNode?.replaceChild(img, frame)
    }
  }

  const padW = w + 24
  const padH = h + 24
  const bg = resolveOpaqueHostBg(surfaceEl)
  const hostStyle = window.getComputedStyle(surfaceEl)
  const body = document.body || document.documentElement
  const layout = body?.dataset?.uiLayout || document.documentElement?.dataset?.uiLayout || 'dock'
  const uiStyle = body?.dataset?.uiStyle || document.documentElement?.dataset?.uiStyle || ''
  const exportBodyClasses = ['ep-export-body']
  if (body?.classList?.contains?.('light-theme')) exportBodyClasses.push('light-theme')
  if (body?.classList?.contains?.('minimal-ui')) exportBodyClasses.push('minimal-ui')

  const exportBody = document.createElement('div')
  exportBody.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
  exportBody.className = exportBodyClasses.join(' ')
  exportBody.setAttribute('data-ui-layout', layout)
  if (uiStyle) exportBody.setAttribute('data-ui-style', uiStyle)
  exportBody.style.boxSizing = 'border-box'
  exportBody.style.width = `${padW}px`
  exportBody.style.height = `${padH}px`
  exportBody.style.margin = '0'
  exportBody.style.padding = '12px'
  exportBody.style.background = bg
  exportBody.style.color = hostStyle.color || 'inherit'
  exportBody.style.fontFamily = hostStyle.fontFamily || 'system-ui, sans-serif'
  exportBody.style.fontSize = hostStyle.fontSize || '13px'
  exportBody.style.lineHeight = hostStyle.lineHeight || '1.55'

  const hostWrap = document.createElement('div')
  hostWrap.className = 'chat-a2ui-host'
  hostWrap.style.marginTop = '0'
  hostWrap.appendChild(clone)
  exportBody.appendChild(hostWrap)

  const themeCss = serializeHostThemeCss(surfaceEl.closest?.('.chat-a2ui-host') || surfaceEl)
  const katexCss = clone.querySelector('.katex') ? await loadOfflineKatexCss() : ''
  const a2uiCss = collectA2uiCss({ rewriteBody: true })
  const cssText = [themeCss, katexCss, a2uiCss].filter(Boolean).join('\n')
  const serialized = new XMLSerializer().serializeToString(exportBody)
  const svgMarkup =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${padW}" height="${padH}" viewBox="0 0 ${padW} ${padH}">` +
    `<style type="text/css">${wrapCdata(cssText)}</style>` +
    `<foreignObject x="0" y="0" width="${padW}" height="${padH}">${serialized}</foreignObject>` +
    `</svg>`
  const svgUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`

  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      try {
        const outCanvas = document.createElement('canvas')
        outCanvas.width = Math.max(1, Math.round(padW * effScale))
        outCanvas.height = Math.max(1, Math.round(padH * effScale))
        const ctx = outCanvas.getContext('2d')
        if (!ctx) throw new Error('Canvas 2D unavailable')
        ctx.scale(effScale, effScale)
        ctx.fillStyle = bg
        ctx.fillRect(0, 0, padW, padH)
        ctx.drawImage(img, 0, 0, padW, padH)
        const dataUrl = outCanvas.toDataURL('image/png')
        if (!dataUrl.startsWith('data:image/png;base64,')) {
          throw new Error('Failed to encode PNG output')
        }
        resolve(dataUrl)
      } catch (err) {
        reject(err)
      }
    }
    img.onerror = () => reject(new Error('Failed to rasterize A2UI SVG snapshot'))
    img.src = svgUri
  })
}

export async function captureArtifactPngDataUrl({ surface, title, rootEl, width, scale = 2, timeoutMs = 12000 } = {}) {
  const rootComp = findRootComponent(surface)
  if (rootComp?.type === 'SandboxVisual' || (!surface && typeof rootEl?._a2uiCapturePng === 'function')) {
    const liveWrap = typeof rootEl?._a2uiCapturePng === 'function'
      ? rootEl
      : rootEl?.querySelector?.('.a2ui-sandbox-wrap')
    if (typeof liveWrap?._a2uiCapturePng === 'function') {
      return liveWrap._a2uiCapturePng({ scale, timeoutMs })
    }
    return captureOffscreenSandboxPng(rootComp, { width: width || 860, scale, timeoutMs })
  }

  let surfaceEl = resolveSurfaceEl(rootEl)
  let tempContainer = null
  let tempSurfaceEl = null
  try {
    if (!surfaceEl && surface) {
      tempSurfaceEl = await renderTemporarySurface(surface)
      if (!tempSurfaceEl) throw new Error('Unable to render artifact surface for PNG export')
      tempSurfaceEl.dataset.epOffscreen = 'true'
      tempContainer = document.createElement('div')
      tempContainer.className = 'chat-a2ui-host'
      tempContainer.style.position = 'fixed'
      tempContainer.style.left = '-10000px'
      tempContainer.style.top = '0'
      tempContainer.style.width = `${Math.max(320, Math.round(Number(width) || 860))}px`
      tempContainer.style.opacity = '0'
      tempContainer.style.pointerEvents = 'none'
      tempContainer.appendChild(tempSurfaceEl)
      document.body.appendChild(tempContainer)
      await waitTwoRafs()
      surfaceEl = tempSurfaceEl
    }
    if (!surfaceEl) {
      throw new Error(`Unable to capture PNG for "${inferTitle(surface, title)}"`)
    }
    return await rasterizeHostSurfaceToPng(surfaceEl, { surface, width, scale, timeoutMs })
  } finally {
    tempSurfaceEl?._a2uiCleanup?.()
    tempContainer?.remove()
  }
}

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function pngDataUrlToBlob(dataUrl) {
  const prefix = 'data:image/png;base64,'
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
    throw new Error('Invalid PNG data URL')
  }
  const binary = atob(dataUrl.slice(prefix.length))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: 'image/png' })
}

export async function exportArtifactHtml({ surface, title, rootEl } = {}) {
  const html = await buildStandaloneArtifactHtml({ surface, title, rootEl })
  const filename = sanitizeArtifactFilename(inferTitle(surface, title), 'html')
  triggerBlobDownload(new Blob([html], { type: 'text/html;charset=utf-8' }), filename)
  return filename
}

export async function exportArtifactPng({ surface, title, rootEl, width, scale = 2, timeoutMs = 12000 } = {}) {
  const dataUrl = await captureArtifactPngDataUrl({ surface, title, rootEl, width, scale, timeoutMs })
  const filename = sanitizeArtifactFilename(inferTitle(surface, title), 'png')
  triggerBlobDownload(pngDataUrlToBlob(dataUrl), filename)
  return filename
}
