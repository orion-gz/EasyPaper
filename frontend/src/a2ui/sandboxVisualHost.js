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

const _RAW_SKIP_RE = /<(script|style|code|pre|svg|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi
const _EXPLICIT_MATH_RE = /<(div|span)\b([^>]*\bclass\s*=\s*["'][^"']*\bep-math(?:-block)?\b[^"']*["'][^>]*)>([\s\S]*?)<\/\1>/gi
const _DATA_TEX_ATTR_RE = /\bdata-tex\s*=\s*(?:"([^"]*)"|'([^']*)')/i

function decodeBasicHtmlEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

export function renderSandboxHtmlMath(rawHtml, { katexEngine, output = 'html' } = {}) {
  const source = String(rawHtml || '')
  const katex = katexEngine === undefined ? globalThis.window?.katex : katexEngine
  if (!source || !katex || typeof katex.renderToString !== 'function') {
    return { html: source, hasMath: false }
  }

  let hasMath = false
  const stash = []
  const hold = (chunk) => {
    const idx = stash.push(chunk) - 1
    return `\u0000EP_STASH_${idx}\u0000`
  }

  const renderTex = (rawFormula, displayMode) => {
    const formula = decodeBasicHtmlEntities(rawFormula).trim()
    if (!formula) return null
    try {
      const rendered = katex.renderToString(formula, {
        displayMode,
        throwOnError: false,
        strict: false,
        output,
      })
      hasMath = true
      return displayMode
        ? `<div class="ep-math-display">${rendered}</div>`
        : `<span class="ep-math-inline">${rendered}</span>`
    } catch {
      return null
    }
  }

  // 1. Protect tags whose internals must never undergo LaTeX rewriting
  let working = source.replace(_RAW_SKIP_RE, (m) => hold(m))

  // 2. Render explicit <span class="ep-math"> / <div class="ep-math-block"> elements
  working = working.replace(_EXPLICIT_MATH_RE, (full, tag, attrs, inner) => {
    const isDisplay = tag.toLowerCase() === 'div' || /\bep-math-block\b/.test(attrs)
    const texAttrMatch = _DATA_TEX_ATTR_RE.exec(attrs)
    const rawTex = texAttrMatch ? (texAttrMatch[1] ?? texAttrMatch[2] ?? '') : inner
    const out = renderTex(rawTex, isDisplay)
    return out ? hold(out) : hold(full)
  })

  // 3. Rewrite text nodes only (never HTML tag attributes)
  const renderTextSegment = (segment) => {
    if (!segment || (!segment.includes('$') && !segment.includes('\\(') && !segment.includes('\\['))) {
      return segment
    }
    let out = segment
    out = out.replace(/\$\$([\s\S]+?)\$\$/g, (m, tex) => {
      const r = renderTex(tex, true)
      return r ? hold(r) : m
    })
    out = out.replace(/\\\[([\s\S]+?)\\\]/g, (m, tex) => {
      const r = renderTex(tex, true)
      return r ? hold(r) : m
    })
    out = out.replace(/\\\(([\s\S]+?)\\\)/g, (m, tex) => {
      const r = renderTex(tex, false)
      return r ? hold(r) : m
    })
    out = out.replace(/(^|[^\\$A-Za-z0-9])\$([^\s$][^$\n]*?[^\s$\\]|[^\s$\\])\$(?![0-9$])/g, (m, prefix, tex) => {
      // Skip plain currency ranges/lists like "$10, $20"
      if (/^\d[\d.,]*$/.test(tex)) return m
      const r = renderTex(tex, false)
      return r ? `${prefix}${hold(r)}` : m
    })
    return out
  }

  working = working
    .split(/(<[^>]+>)/g)
    .map((part, idx) => (idx % 2 === 1 ? part : renderTextSegment(part)))
    .join('')

  // Restore placeholders (nested holds resolved cleanly in reverse order)
  for (let i = stash.length - 1; i >= 0; i--) {
    working = working.replace(`\u0000EP_STASH_${i}\u0000`, () => stash[i])
  }
  return { html: working, hasMath }
}

let cachedOfflineKatexCssPromise = null

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step))
  }
  return btoa(binary)
}

export function extractKatexFontFaceSource(cssText) {
  const text = String(cssText || '')
  const inlineDataMatch = text.match(/url\(\s*["']?(data:(?:font|application)\/(?:x-font-)?(woff2?|truetype);base64,[^"')]+)["']?\s*\)/i)
  if (inlineDataMatch) {
    return {
      kind: 'data',
      url: inlineDataMatch[1],
      format: inlineDataMatch[2].toLowerCase(),
    }
  }
  const woff2Match = text.match(/url\(\s*["']?([^"')]+?\.woff2(?:\?[^"')]+)?)["']?\s*\)/i)
  if (woff2Match) {
    return { kind: 'fetch', url: woff2Match[1], format: 'woff2', mime: 'font/woff2' }
  }
  const woffMatch = text.match(/url\(\s*["']?([^"')]+?\.woff(?:\?[^"')]+)?)["']?\s*\)/i)
  if (woffMatch) {
    return { kind: 'fetch', url: woffMatch[1], format: 'woff', mime: 'font/woff' }
  }
  return null
}

async function loadOfflineKatexCss() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return ''
  if (cachedOfflineKatexCssPromise) return cachedOfflineKatexCssPromise
  cachedOfflineKatexCssPromise = (async () => {
    const cssRules = []
    const fontFaceTasks = []
    const sheets = Array.from(document.styleSheets || [])

    const visitRules = (rules, baseHref) => {
      for (const rule of Array.from(rules || [])) {
        if (rule.type === CSSRule.FONT_FACE_RULE) {
          const family = (rule.style?.getPropertyValue('font-family') || '').replace(/['"]/g, '').trim()
          if (!/^KaTeX_/i.test(family)) continue
          const source = extractKatexFontFaceSource(rule.cssText || '')
          if (!source) continue
          const fontWeight = rule.style?.getPropertyValue('font-weight') || 'normal'
          const fontStyle = rule.style?.getPropertyValue('font-style') || 'normal'
          if (source.kind === 'data') {
            fontFaceTasks.push(
              Promise.resolve(
                `@font-face{font-family:"${family}";font-style:${fontStyle};font-weight:${fontWeight};src:url("${source.url}") format("${source.format}");}`,
              ),
            )
            continue
          }
          const resolvedUrl = new URL(source.url, baseHref || window.location.href)
          // Only inline same-origin bundled fonts (never touch external hosts)
          if (resolvedUrl.origin !== window.location.origin) continue
          fontFaceTasks.push(
            fetch(resolvedUrl.href)
              .then((res) => (res.ok ? res.arrayBuffer() : null))
              .then((buf) => {
                if (!buf) return ''
                const b64 = arrayBufferToBase64(buf)
                return `@font-face{font-family:"${family}";font-style:${fontStyle};font-weight:${fontWeight};src:url("data:${source.mime};base64,${b64}") format("${source.format}");}`
              })
              .catch(() => ''),
          )
        } else if (rule.type === CSSRule.STYLE_RULE) {
          if (rule.selectorText && rule.selectorText.includes('.katex')) {
            cssRules.push(rule.cssText)
          }
        } else if (rule.cssRules && rule.cssRules.length) {
          visitRules(rule.cssRules, baseHref)
        }
      }
    }

    for (const sheet of sheets) {
      try {
        visitRules(sheet.cssRules, sheet.href)
      } catch { /* ignore inaccessible sheets */ }
    }

    if (!cssRules.length) return ''
    const resolvedFonts = (await Promise.all(fontFaceTasks)).filter(Boolean)
    return `${resolvedFonts.join('\n')}\n${cssRules.join('\n')}`
  })().catch(() => {
    cachedOfflineKatexCssPromise = null
    return ''
  })
  return cachedOfflineKatexCssPromise
}

export function clampSandboxHeight(rawHeight, maxHeight = 640) {
  const num = Number(rawHeight)
  if (!Number.isFinite(num)) return 280
  return Math.max(140, Math.min(maxHeight, Math.round(num)))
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
  const body = document.body || document.documentElement
  const isLight = Boolean(body?.classList?.contains('light-theme'))
  const style = window.getComputedStyle(body)
  const pick = (name, fallback) => {
    const v = style.getPropertyValue(name).trim()
    return v || fallback
  }
  const text = pick('--chat-text', pick('--text-primary', isLight ? '#17181a' : '#eceef0'))
  const bg = pick('--chat-bg', pick('--bg-base', isLight ? '#f1f1ee' : '#0e0f11'))
  return {
    '--ep-color-scheme': isLight ? 'light' : 'dark',
    '--ep-bg': bg,
    '--ep-surface': pick('--bg-surface', isLight ? '#ffffff' : '#15171a'),
    '--ep-elevated': pick('--bg-elevated', isLight ? '#f6f6f3' : '#1d2025'),
    '--ep-well': `color-mix(in srgb, ${text} 5%, transparent)`,
    '--ep-hover': pick('--bg-hover', `color-mix(in srgb, ${text} 8%, transparent)`),
    '--ep-text': text,
    '--ep-text-secondary': pick('--text-secondary', isLight ? '#52565e' : '#9ea4ae'),
    '--ep-text-muted': pick('--text-muted', isLight ? '#6e737d' : '#848b96'),
    '--ep-border': `color-mix(in srgb, ${text} 14%, transparent)`,
    '--ep-border-subtle': `color-mix(in srgb, ${text} 8%, transparent)`,
    '--ep-accent': pick('--control-accent', pick('--accent', isLight ? '#264b8a' : '#6b96e6')),
    '--ep-on-accent': pick('--on-accent', '#ffffff'),
    '--ep-info': pick('--info', '#0ea5e9'),
    '--ep-success': pick('--success', '#10b981'),
    '--ep-warning': pick('--warning', '#f59e0b'),
    '--ep-error': pick('--error', '#ef4444'),
    '--ep-font': pick('--font-body', pick('--font-sans', 'system-ui, -apple-system, sans-serif')),
    '--ep-mono': pick('--font-mono', 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'),
  }
}

export function buildSandboxSrcdoc({ html = '', css = '', js = '', extraCss = '', themeTokens = {}, channelToken = '', expanded = false }) {
  const varsCss = serializeThemeVars(themeTokens)
  const safeExtraCss = escapeStyleClose(extraCss)
  const safeCss = escapeStyleClose(css)
  const safeJs = escapeScriptClose(js)
  const tokenJson = JSON.stringify(String(channelToken || ''))
  const isExpanded = Boolean(expanded)

  return `<!doctype html>
<html${isExpanded ? ' data-ep-expanded="true"' : ''}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta http-equiv="Content-Security-Policy" content="${SANDBOX_INNER_CSP}" />
<style>
:root {
${varsCss}
}
*, *::before, *::after { box-sizing: border-box; }
html {
  margin: 0;
  padding: 0;
  height: auto;
  min-height: 0;
  color-scheme: var(--ep-color-scheme, dark);
  background: var(--ep-bg, #15171a);
  overflow-x: hidden;
}
body {
  margin: 0;
  padding: 0;
  height: auto;
  min-height: 0;
  background: var(--ep-surface, transparent);
  color: var(--ep-text, inherit);
  font-family: var(--ep-font, system-ui, -apple-system, sans-serif);
  font-size: 13px;
  line-height: 1.55;
  font-variant-numeric: tabular-nums;
  overflow-x: hidden;
  -webkit-font-smoothing: antialiased;
}
#__ep_root__ {
  padding: 13px 14px;
  display: flow-root;
}
html[data-ep-expanded="true"] #__ep_root__ {
  padding: 18px 22px;
}
h1, h2, h3, h4, p { margin: 0; }
h1, h2, h3 { font-weight: 600; letter-spacing: -0.01em; line-height: 1.35; }
p { color: var(--ep-text-secondary, inherit); }
code, pre {
  font-family: var(--ep-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
}
svg { font-family: var(--ep-font, system-ui, -apple-system, sans-serif); max-width: 100%; }
button, input, select {
  font: inherit;
  color: inherit;
}
input[type="range"] { accent-color: var(--ep-accent, #2563eb); cursor: pointer; }
.ep-stack { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.ep-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; }
.ep-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  min-width: 0;
}
@media (max-width: 340px) {
  .ep-grid { grid-template-columns: minmax(0, 1fr); }
}
.ep-card {
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: 7px;
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
  padding: 10px 12px;
  min-width: 0;
}
.ep-kv {
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: 7px;
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ep-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--ep-border, rgba(148, 163, 184, 0.3));
  background: var(--ep-well, rgba(148, 163, 184, 0.07));
  color: var(--ep-text-secondary, inherit);
  font-size: 11px;
  font-weight: 550;
  line-height: 1.3;
  white-space: nowrap;
}
.ep-badge--accent {
  border-color: color-mix(in srgb, var(--ep-accent, #2563eb) 36%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-accent, #2563eb) 11%, transparent);
  color: var(--ep-accent, #2563eb);
}
.ep-badge--info {
  border-color: color-mix(in srgb, var(--ep-info, #0ea5e9) 36%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-info, #0ea5e9) 11%, transparent);
  color: var(--ep-info, #0ea5e9);
}
.ep-badge--success {
  border-color: color-mix(in srgb, var(--ep-success, #22c55e) 36%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-success, #22c55e) 11%, transparent);
  color: var(--ep-success, #22c55e);
}
.ep-badge--warning {
  border-color: color-mix(in srgb, var(--ep-warning, #f59e0b) 36%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-warning, #f59e0b) 11%, transparent);
  color: var(--ep-warning, #f59e0b);
}
.ep-cite {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 5px;
  border: 1px solid var(--ep-border, rgba(148, 163, 184, 0.32));
  background: transparent;
  color: var(--ep-text-secondary, inherit);
  font-size: 11.5px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
  line-height: 1.35;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.ep-cite:hover {
  background: var(--ep-hover, rgba(148, 163, 184, 0.1));
  border-color: color-mix(in srgb, var(--ep-accent, #2563eb) 45%, var(--ep-border, transparent));
  color: var(--ep-text, inherit);
}
.ep-cite:focus-visible {
  outline: 2px solid var(--ep-accent, #2563eb);
  outline-offset: 1px;
}
.ep-stage {
  position: relative;
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: 9px;
  background-color: var(--ep-well, rgba(148, 163, 184, 0.05));
  background-image: radial-gradient(color-mix(in srgb, var(--ep-text, #94a3b8) 13%, transparent) 1px, transparent 1px);
  background-size: 16px 16px;
  overflow: hidden;
  min-width: 0;
}
.ep-stage canvas {
  display: block;
  width: 100%;
  touch-action: none;
}
.ep-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ep-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--ep-border, rgba(148, 163, 184, 0.32));
  background: var(--ep-surface, transparent);
  color: var(--ep-text-secondary, inherit);
  font-size: 11.5px;
  font-weight: 550;
  line-height: 1.35;
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.ep-btn:hover {
  background: var(--ep-hover, rgba(148, 163, 184, 0.1));
  color: var(--ep-text, inherit);
}
.ep-btn.is-active {
  border-color: color-mix(in srgb, var(--ep-accent, #2563eb) 54%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-accent, #2563eb) 14%, transparent);
  color: var(--ep-accent, #2563eb);
}
.ep-slider-row {
  display: grid;
  grid-template-columns: minmax(42px, auto) 1fr minmax(36px, auto);
  align-items: center;
  gap: 8px;
  font-size: 12px;
}
.ep-slider-val {
  font-family: var(--ep-mono, ui-monospace, monospace);
  font-size: 11.5px;
  font-weight: 600;
  text-align: right;
  color: var(--ep-text, inherit);
}
.ep-inspector {
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: 8px;
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
@keyframes ep-dash-flow {
  from { stroke-dashoffset: 24; }
  to { stroke-dashoffset: 0; }
}
@keyframes ep-pulse-glow {
  0%, 100% { opacity: 0.55; }
  50% { opacity: 1; }
}
.ep-edge-flow {
  stroke-dasharray: 5 7;
  animation: ep-dash-flow 1.25s linear infinite;
}
.ep-pulse-glow {
  animation: ep-pulse-glow 1.8s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .ep-edge-flow, .ep-pulse-glow { animation: none; }
}
${safeExtraCss}
.ep-math-display {
  overflow-x: auto;
  overflow-y: hidden;
  padding: 4px 0;
  text-align: center;
}
.ep-math-display .katex-display {
  margin: 0.2em 0;
}
.ep-math-inline .katex {
  font-size: 1.06em;
}
.katex {
  color: var(--ep-text, inherit);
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
  function jumpPage(pageNum, docId, quote) {
    var n = Number(pageNum);
    if (!Number.isInteger(n) || n < 1) return;
    var act = { scope: 'local', name: 'jump_page', page_num: n };
    if (docId) act.doc_id = String(docId);
    if (quote) act.quote = String(quote);
    post({ type: 'ep:action', action: act });
  }
  function createVizRuntime() {
    var reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function cssVar(name, fallback) {
      try {
        var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        return v || fallback;
      } catch (_) {
        return fallback;
      }
    }

    function resolveColor(c) {
      var map = {
        accent: cssVar('--ep-accent', '#3b82f6'),
        info: cssVar('--ep-info', '#0ea5e9'),
        success: cssVar('--ep-success', '#10b981'),
        warning: cssVar('--ep-warning', '#f59e0b'),
        error: cssVar('--ep-error', '#ef4444'),
        muted: cssVar('--ep-text-muted', '#64748b')
      };
      return map[c] || c || map.accent;
    }

    function parseHexOrRgb(colorStr) {
      var s = String(colorStr || '').trim();
      var hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (hex) {
        var h = hex[1];
        if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
      }
      var rgb = s.match(/rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)/i);
      if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
      return [59, 130, 246];
    }

    function shade(colorStr, factor, alpha) {
      var rgb = parseHexOrRgb(resolveColor(colorStr));
      var r = Math.max(0, Math.min(255, Math.round(rgb[0] * factor)));
      var g = Math.max(0, Math.min(255, Math.round(rgb[1] * factor)));
      var b = Math.max(0, Math.min(255, Math.round(rgb[2] * factor)));
      return 'rgba(' + r + ',' + g + ',' + b + ',' + (alpha === undefined ? 1 : alpha) + ')';
    }

    function create3DStage(canvas, opts) {
      opts = opts || {};
      var ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
      var initYaw = typeof opts.yaw === 'number' ? opts.yaw : -0.46;
      var initPitch = typeof opts.pitch === 'number' ? opts.pitch : 0.34;
      var initZoom = typeof opts.zoom === 'number' ? opts.zoom : 1.0;
      var fov = typeof opts.fov === 'number' ? opts.fov : 620;
      var worldSpan = typeof opts.worldWidth === 'number' ? opts.worldWidth : 540;
      var showGrid = opts.grid !== false;
      var yaw = initYaw;
      var pitch = initPitch;
      var zoom = initZoom;
      var width = 360;
      var height = 260;
      var boxes = [];
      var spheres = [];
      var boxById = {};
      var edges = [];
      var kernelScans = [];
      var weightLinkGroups = [];
      var hitRegions = [];
      var hoveredId = null;
      var dragging = false;
      var dragMoved = false;
      var dragX = 0;
      var dragY = 0;
      var dragYaw = yaw;
      var dragPitch = pitch;
      var frameFn = null;
      var rafId = 0;
      var startTs = 0;
      var lastTime = 0;

      function syncSize() {
        if (!canvas) return;
        var rect = canvas.getBoundingClientRect();
        var nextW = Math.max(240, Math.round(rect.width || canvas.clientWidth || 360));
        var nextH = Math.max(180, Math.round(rect.height || canvas.clientHeight || 260));
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        if (canvas.width !== Math.round(nextW * dpr) || canvas.height !== Math.round(nextH * dpr)) {
          canvas.width = Math.round(nextW * dpr);
          canvas.height = Math.round(nextH * dpr);
        }
        width = nextW;
        height = nextH;
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      function project(x, y, z) {
        var cy = Math.cos(yaw), sy = Math.sin(yaw);
        var cp = Math.cos(pitch), sp = Math.sin(pitch);
        var x1 = x * cy - z * sy;
        var z1 = x * sy + z * cy;
        var y2 = y * cp - z1 * sp;
        var z2 = y * sp + z1 * cp;
        var fit = Math.min(width / (worldSpan * 0.9), height / (worldSpan * 0.46));
        var scale = (fov / Math.max(140, fov + z2)) * zoom * fit;
        return {
          x: width * 0.5 + x1 * scale,
          y: height * 0.54 - y2 * scale,
          depth: z2,
          scale: scale
        };
      }

      function begin() {
        boxes = [];
        spheres = [];
        boxById = {};
        edges = [];
        kernelScans = [];
        weightLinkGroups = [];
        hitRegions = [];
      }

      function box(spec) {
        if (!spec) return;
        var item = Object.assign({
          _shape: 'box',
          x: 0, y: 0, z: 0, w: 46, h: 46, d: 28,
          color: 'accent', label: '', sublabel: '', badge: '',
          slices: 1, fillRatio: null, active: false, dimmed: false, opacity: 0.92
        }, spec);
        boxes.push(item);
        if (item.id !== undefined && item.id !== null) boxById[String(item.id)] = item;
      }

      function sphere(spec) {
        if (!spec) return;
        var r = typeof spec.r === 'number' ? spec.r : 22;
        var item = Object.assign({
          _shape: 'sphere',
          x: 0, y: 0, z: 0, r: r, w: r * 2, h: r * 2, d: r * 2,
          color: 'info', label: '', sublabel: '', badge: '',
          active: false, dimmed: false, opacity: 0.95
        }, spec);
        spheres.push(item);
        if (item.id !== undefined && item.id !== null) boxById[String(item.id)] = item;
      }

      function edge(spec) {
        if (!spec) return;
        edges.push(Object.assign({
          color: 'accent', dashed: false, label: '', active: false,
          dimmed: false, pulse: true, curve: 0
        }, spec));
      }

      function kernelScan(spec) {
        if (!spec || !spec.from || !spec.to) return;
        kernelScans.push(Object.assign({
          u: 0.5, v: 0.5, kw: 0.36, kh: 0.36,
          color: 'warning', label: '', active: true
        }, spec));
      }

      function weightLinks(spec) {
        if (!spec || !spec.from || !spec.to) return;
        weightLinkGroups.push(Object.assign({
          weights: [0.8, -0.4, 0.6], activeIdx: -1,
          posColor: 'accent', negColor: 'warning',
          pulse: true, spread: 0.72, showValues: false, dimmed: false
        }, spec));
      }

      function drawPoly(pts, fill, stroke, lineW) {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineW || 1; ctx.stroke(); }
      }

      function drawPrism(cx, cy, cz, w, h, d, color, alpha, active) {
        var hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
        var c = [
          project(cx - hw, cy - hh, cz - hd),
          project(cx + hw, cy - hh, cz - hd),
          project(cx + hw, cy + hh, cz - hd),
          project(cx - hw, cy + hh, cz - hd),
          project(cx - hw, cy - hh, cz + hd),
          project(cx + hw, cy - hh, cz + hd),
          project(cx + hw, cy + hh, cz + hd),
          project(cx - hw, cy + hh, cz + hd)
        ];
        var faces = [
          { idx: [4, 5, 6, 7], shade: 1.02 },
          { idx: [0, 1, 2, 3], shade: 0.86 },
          { idx: [3, 2, 6, 7], shade: 1.24 },
          { idx: [0, 1, 5, 4], shade: 0.68 },
          { idx: [1, 2, 6, 5], shade: 0.78 },
          { idx: [0, 3, 7, 4], shade: 0.82 }
        ].map(function (f) {
          var pts = f.idx.map(function (k) { return c[k]; });
          var depth = (pts[0].depth + pts[1].depth + pts[2].depth + pts[3].depth) * 0.25;
          return { pts: pts, depth: depth, shade: f.shade };
        });
        faces.sort(function (a, b) { return b.depth - a.depth; });
        var borderCol = active ? resolveColor(color) : shade(color, 1.32, Math.min(1, alpha + 0.1));
        for (var i = 0; i < faces.length; i++) {
          drawPoly(faces[i].pts, shade(color, faces[i].shade, alpha), borderCol, active ? 1.55 : 0.9);
        }
        return c;
      }

      function drawPillText(text, x, y, fontSize, mono, fg, bg, border) {
        if (!text) return;
        ctx.font = (mono ? '600 ' : '600 ') + fontSize + 'px ' + (mono ? cssVar('--ep-mono', 'monospace') : cssVar('--ep-font', 'system-ui, sans-serif'));
        var tw = ctx.measureText(text).width;
        var pw = tw + 10;
        var ph = fontSize + 6;
        var cx = Math.max(pw * 0.5 + 4, Math.min(width - pw * 0.5 - 4, x));
        var cy = Math.max(ph * 0.5 + 4, Math.min(height - ph * 0.5 - 4, y));
        ctx.fillStyle = bg;
        ctx.strokeStyle = border;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(cx - pw * 0.5, cy - ph * 0.5, pw, ph, 4);
        else ctx.rect(cx - pw * 0.5, cy - ph * 0.5, pw, ph);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, cx, cy + 0.5);
      }

      function drawGridFloor() {
        var gridCol = cssVar('--ep-border-subtle', 'rgba(148,163,184,0.16)');
        var yFloor = -95;
        ctx.save();
        ctx.strokeStyle = gridCol;
        ctx.lineWidth = 0.8;
        for (var gx = -240; gx <= 240; gx += 60) {
          var a = project(gx, yFloor, -120);
          var b = project(gx, yFloor, 120);
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        }
        for (var gz = -120; gz <= 120; gz += 60) {
          var c = project(-240, yFloor, gz);
          var d = project(240, yFloor, gz);
          ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
        }
        ctx.restore();
      }

      function resolveEndpoint(ref, towardRef) {
        if (Array.isArray(ref)) return ref;
        var b = boxById[String(ref)];
        if (!b) return [0, 0, 0];
        var tx = b.x, ty = b.y, tz = b.z;
        var other = Array.isArray(towardRef) ? { x: towardRef[0], y: towardRef[1], z: towardRef[2] } : boxById[String(towardRef)];
        if (other) {
          var dx = other.x - b.x;
          var dy = other.y - b.y;
          var dz = other.z - b.z;
          if (Math.abs(dx) >= Math.abs(dy) && Math.abs(dx) >= Math.abs(dz)) {
            tx += (dx >= 0 ? 1 : -1) * b.w * 0.52;
          } else if (Math.abs(dy) >= Math.abs(dz)) {
            ty += (dy >= 0 ? 1 : -1) * b.h * 0.52;
          } else {
            tz += (dz >= 0 ? 1 : -1) * b.d * 0.52;
          }
        }
        return [tx, ty, tz];
      }

      function render(timeSec) {
        if (!ctx) return;
        syncSize();
        lastTime = typeof timeSec === 'number' ? timeSec : 0;
        ctx.clearRect(0, 0, width, height);
        if (showGrid) drawGridFloor();

        var surfBg = cssVar('--ep-surface', '#15171a');
        var textFg = cssVar('--ep-text', '#eceef0');
        var subFg = cssVar('--ep-text-secondary', '#9ea4ae');
        var borderFg = cssVar('--ep-border', 'rgba(148,163,184,0.28)');

        var drawItems = [];
        for (var i = 0; i < boxes.length; i++) {
          var b = boxes[i];
          var centerP = project(b.x, b.y, b.z);
          drawItems.push({ kind: 'box', depth: centerP.depth, item: b });
        }
        for (var si = 0; si < spheres.length; si++) {
          var sp = spheres[si];
          var spP = project(sp.x, sp.y, sp.z);
          drawItems.push({ kind: 'sphere', depth: spP.depth, item: sp, proj: spP });
        }
        for (var j = 0; j < edges.length; j++) {
          var e = edges[j];
          var pA = resolveEndpoint(e.from, e.to);
          var pB = resolveEndpoint(e.to, e.from);
          var mid = [(pA[0] + pB[0]) * 0.5, (pA[1] + pB[1]) * 0.5 + (e.curve || 0), (pA[2] + pB[2]) * 0.5];
          var midP = project(mid[0], mid[1], mid[2]);
          drawItems.push({ kind: 'edge', depth: midP.depth + 6, item: e, pA: pA, pB: pB, mid: mid, idx: j });
        }
        for (var wi = 0; wi < weightLinkGroups.length; wi++) {
          var wg = weightLinkGroups[wi];
          var wf = boxById[String(wg.from)];
          var wt = boxById[String(wg.to)];
          if (!wf || !wt) continue;
          var wMidP = project((wf.x + wt.x) * 0.5, (wf.y + wt.y) * 0.5, (wf.z + wt.z) * 0.5);
          drawItems.push({ kind: 'wlinks', depth: wMidP.depth + 4, item: wg, fromNode: wf, toNode: wt, idx: wi });
        }

        drawItems.sort(function (a, b) { return b.depth - a.depth; });
        hitRegions = [];
        var labelQueue = [];
        var labelFontSize = Math.max(8.8, Math.min(11, width / 44));
        var subFontSize = Math.max(8.2, Math.min(9.8, width / 50));

        for (var k = 0; k < drawItems.length; k++) {
          var entry = drawItems[k];
          if (entry.kind === 'edge') {
            var ed = entry.item;
            var s0 = project(entry.pA[0], entry.pA[1], entry.pA[2]);
            var s1 = project(entry.mid[0], entry.mid[1], entry.mid[2]);
            var s2 = project(entry.pB[0], entry.pB[1], entry.pB[2]);
            var col = resolveColor(ed.color);
            ctx.save();
            ctx.globalAlpha = ed.dimmed ? 0.2 : (ed.active ? 1 : 0.78);
            ctx.strokeStyle = col;
            ctx.lineWidth = ed.active ? 2.4 : 1.5;
            if (ed.dashed) ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(s0.x, s0.y);
            ctx.quadraticCurveTo(s1.x, s1.y, s2.x, s2.y);
            ctx.stroke();
            ctx.setLineDash([]);

            // Directional arrowhead at destination
            var ang = Math.atan2(s2.y - s1.y, s2.x - s1.x);
            var ah = ed.active ? 8 : 6.5;
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.moveTo(s2.x, s2.y);
            ctx.lineTo(s2.x - ah * Math.cos(ang - 0.42), s2.y - ah * Math.sin(ang - 0.42));
            ctx.lineTo(s2.x - ah * Math.cos(ang + 0.42), s2.y - ah * Math.sin(ang + 0.42));
            ctx.closePath();
            ctx.fill();

            // Glowing signal packets flowing along curve
            if (ed.pulse !== false && !ed.dimmed) {
              var spd = ed.active ? 0.85 : 0.42;
              var count = ed.active ? 2 : 1;
              for (var pIdx = 0; pIdx < count; pIdx++) {
                var t = (lastTime * spd + entry.idx * 0.23 + pIdx * 0.5) % 1;
                var inv = 1 - t;
                var px = inv * inv * s0.x + 2 * inv * t * s1.x + t * t * s2.x;
                var py = inv * inv * s0.y + 2 * inv * t * s1.y + t * t * s2.y;
                ctx.save();
                ctx.shadowBlur = ed.active ? 12 : 7;
                ctx.shadowColor = col;
                ctx.fillStyle = '#ffffff';
                ctx.beginPath();
                ctx.arc(px, py, ed.active ? 3.5 : 2.5, 0, Math.PI * 2);
                ctx.fill();
                ctx.strokeStyle = col;
                ctx.lineWidth = 1.6;
                ctx.stroke();
                ctx.restore();
              }
            }
            if (ed.label && !ed.dimmed) {
              var mx = 0.25 * s0.x + 0.5 * s1.x + 0.25 * s2.x;
              var my = 0.25 * s0.y + 0.5 * s1.y + 0.25 * s2.y + (ed.curve ? -10 : 12);
              labelQueue.push({ text: ed.label, x: mx, y: my, size: subFontSize, mono: false, fg: ed.active ? col : subFg, bg: surfBg, border: ed.active ? col : borderFg, priority: 0 });
            }
            ctx.restore();
          } else if (entry.kind === 'wlinks') {
            var wgItem = entry.item;
            var fn = entry.fromNode;
            var tn = entry.toNode;
            var ws = Array.isArray(wgItem.weights) ? wgItem.weights : [];
            var dirX = tn.x >= fn.x ? 1 : -1;
            var spanH = Math.min(fn.h, tn.h) * (wgItem.spread || 0.72);
            ctx.save();
            for (var li = 0; li < ws.length; li++) {
              var wVal = Number(ws[li]) || 0;
              var mag = Math.min(1, Math.abs(wVal));
              var frac = ws.length > 1 ? (li / (ws.length - 1) - 0.5) : 0;
              var syOff = frac * spanH;
              var tyOff = -frac * spanH * 0.55;
              var szOff = frac * Math.min(fn.d, tn.d) * 0.45;
              var pStart = project(fn.x + dirX * fn.w * 0.52, fn.y + syOff, fn.z + szOff);
              var pEnd = project(tn.x - dirX * tn.w * 0.52, tn.y + tyOff, tn.z - szOff * 0.5);
              var pCtrl = project((fn.x + tn.x) * 0.5, (fn.y + tn.y) * 0.5 + syOff * 0.6, (fn.z + tn.z) * 0.5 + szOff);
              var isPos = wVal >= 0;
              var lCol = resolveColor(isPos ? wgItem.posColor : wgItem.negColor);
              var isHot = wgItem.activeIdx === li || (wgItem.activeIdx < 0 && mag >= 0.45);
              ctx.globalAlpha = wgItem.dimmed ? 0.16 : (isHot ? 0.94 : 0.48 + mag * 0.32);
              ctx.strokeStyle = lCol;
              ctx.lineWidth = 0.9 + mag * 2.5;
              if (!isPos) ctx.setLineDash([4, 3]);
              ctx.beginPath();
              ctx.moveTo(pStart.x, pStart.y);
              ctx.quadraticCurveTo(pCtrl.x, pCtrl.y, pEnd.x, pEnd.y);
              ctx.stroke();
              ctx.setLineDash([]);
              if (wgItem.pulse !== false && !wgItem.dimmed && mag > 0.08) {
                var wtPhase = (lastTime * (0.45 + mag * 0.55) + li * 0.31) % 1;
                var wInv = 1 - wtPhase;
                var wpx = wInv * wInv * pStart.x + 2 * wInv * wtPhase * pCtrl.x + wtPhase * wtPhase * pEnd.x;
                var wpy = wInv * wInv * pStart.y + 2 * wInv * wtPhase * pCtrl.y + wtPhase * wtPhase * pEnd.y;
                ctx.save();
                ctx.shadowBlur = isHot ? 10 : 5;
                ctx.shadowColor = lCol;
                ctx.fillStyle = '#ffffff';
                ctx.beginPath();
                ctx.arc(wpx, wpy, 2.0 + mag * 1.5, 0, Math.PI * 2);
                ctx.fill();
                ctx.strokeStyle = lCol;
                ctx.lineWidth = 1.3;
                ctx.stroke();
                ctx.restore();
              }
              if (wgItem.showValues && !wgItem.dimmed && (wgItem.activeIdx === li || ws.length <= 4)) {
                var lt = ws.length <= 1 ? 0.5 : (0.34 + (li % 2) * 0.32);
                var lInv = 1 - lt;
                var wx = lInv * lInv * pStart.x + 2 * lInv * lt * pCtrl.x + lt * lt * pEnd.x;
                var wy = lInv * lInv * pStart.y + 2 * lInv * lt * pCtrl.y + lt * lt * pEnd.y + (frac * 28);
                var wLbl = (wVal >= 0 ? '+' : '') + wVal.toFixed(2);
                labelQueue.push({ text: wLbl, x: wx, y: wy, size: Math.max(7.8, subFontSize - 0.6), mono: true, fg: lCol, bg: surfBg, border: lCol, priority: 0 });
              }
            }
            ctx.restore();
          } else if (entry.kind === 'sphere') {
            var sph = entry.item;
            var spProj = entry.proj;
            var sr = Math.max(5, sph.r * spProj.scale);
            var sAlpha = sph.dimmed ? 0.24 : sph.opacity;
            ctx.save();
            ctx.globalAlpha = sAlpha;
            if (sph.active) {
              ctx.shadowBlur = 18;
              ctx.shadowColor = resolveColor(sph.color);
            }
            var grad = ctx.createRadialGradient(
              spProj.x - sr * 0.34, spProj.y - sr * 0.34, sr * 0.1,
              spProj.x, spProj.y, sr
            );
            grad.addColorStop(0, shade(sph.color, 1.55, 1));
            grad.addColorStop(0.55, shade(sph.color, 1.0, 1));
            grad.addColorStop(1, shade(sph.color, 0.52, 1));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(spProj.x, spProj.y, sr, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = sph.active ? resolveColor(sph.color) : shade(sph.color, 1.35, 0.75);
            ctx.lineWidth = sph.active ? 1.8 : 1.0;
            ctx.stroke();
            ctx.restore();
            if (sph.id !== undefined && sph.id !== null) {
              hitRegions.push({ id: sph.id, minX: spProj.x - sr - 4, maxX: spProj.x + sr + 4, minY: spProj.y - sr - 4, maxY: spProj.y + sr + 4, depth: entry.depth });
            }
            if (!sph.dimmed || sph.active) {
              if (sph.label) labelQueue.push({ text: sph.label, x: spProj.x, y: spProj.y - sr - 12, size: labelFontSize, mono: false, fg: textFg, bg: surfBg, border: sph.active ? resolveColor(sph.color) : borderFg, priority: sph.active ? 2 : 1 });
              if (sph.sublabel) labelQueue.push({ text: sph.sublabel, x: spProj.x, y: spProj.y + sr + 12, size: subFontSize, mono: true, fg: subFg, bg: surfBg, border: borderFg, priority: 1 });
            }
          } else {
            var bx = entry.item;
            var alpha = bx.dimmed ? 0.22 : bx.opacity;
            var slices = Math.max(1, Math.min(8, Math.round(bx.slices || 1)));
            ctx.save();
            if (bx.active) {
              ctx.shadowBlur = 16;
              ctx.shadowColor = resolveColor(bx.color);
            }
            var minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
            if (typeof bx.fillRatio === 'number') {
              var ratio = Math.max(0.05, Math.min(1, bx.fillRatio));
              var fillH = bx.h * ratio;
              var fillCy = bx.y - bx.h * 0.5 + fillH * 0.5;
              drawPrism(bx.x, fillCy, bx.z, bx.w * 0.92, fillH, bx.d * 0.92, bx.color, alpha * 0.94, bx.active);
              var shellPts = drawPrism(bx.x, bx.y, bx.z, bx.w, bx.h, bx.d, bx.color, alpha * 0.16, bx.active);
              for (var fIdx = 0; fIdx < shellPts.length; fIdx++) {
                if (shellPts[fIdx].x < minX) minX = shellPts[fIdx].x;
                if (shellPts[fIdx].x > maxX) maxX = shellPts[fIdx].x;
                if (shellPts[fIdx].y < minY) minY = shellPts[fIdx].y;
                if (shellPts[fIdx].y > maxY) maxY = shellPts[fIdx].y;
              }
            } else if (slices === 1) {
              var pts = drawPrism(bx.x, bx.y, bx.z, bx.w, bx.h, bx.d, bx.color, alpha, bx.active);
              for (var cIdx = 0; cIdx < pts.length; cIdx++) {
                if (pts[cIdx].x < minX) minX = pts[cIdx].x;
                if (pts[cIdx].x > maxX) maxX = pts[cIdx].x;
                if (pts[cIdx].y < minY) minY = pts[cIdx].y;
                if (pts[cIdx].y > maxY) maxY = pts[cIdx].y;
              }
            } else {
              var gap = Math.min(5, bx.d * 0.16);
              var slabD = Math.max(3, (bx.d - gap * (slices - 1)) / slices);
              var startZ = bx.z - bx.d * 0.5 + slabD * 0.5;
              var slabOrder = [];
              for (var s = 0; s < slices; s++) {
                var sz = startZ + s * (slabD + gap);
                slabOrder.push({ sz: sz, depth: project(bx.x, bx.y, sz).depth });
              }
              slabOrder.sort(function (a, b) { return b.depth - a.depth; });
              for (var so = 0; so < slabOrder.length; so++) {
                var sPts = drawPrism(bx.x, bx.y, slabOrder[so].sz, bx.w, bx.h, slabD, bx.color, alpha, bx.active);
                for (var sc = 0; sc < sPts.length; sc++) {
                  if (sPts[sc].x < minX) minX = sPts[sc].x;
                  if (sPts[sc].x > maxX) maxX = sPts[sc].x;
                  if (sPts[sc].y < minY) minY = sPts[sc].y;
                  if (sPts[sc].y > maxY) maxY = sPts[sc].y;
                }
              }
            }
            ctx.restore();

            if (bx.id !== undefined && bx.id !== null) {
              hitRegions.push({ id: bx.id, minX: minX - 4, maxX: maxX + 4, minY: minY - 4, maxY: maxY + 4, depth: entry.depth });
            }

            if (!bx.dimmed || bx.active) {
              var topAnchor = project(bx.x, bx.y + bx.h * 0.5, bx.z);
              var botAnchor = project(bx.x, bx.y - bx.h * 0.5, bx.z);
              if (bx.label) {
                labelQueue.push({ text: bx.label, x: topAnchor.x, y: Math.min(minY - 12, topAnchor.y - 13), size: labelFontSize, mono: false, fg: textFg, bg: surfBg, border: bx.active ? resolveColor(bx.color) : borderFg, priority: bx.active ? 2 : 1 });
              }
              if (bx.sublabel) {
                labelQueue.push({ text: bx.sublabel, x: botAnchor.x, y: Math.max(maxY + 12, botAnchor.y + 13), size: subFontSize, mono: true, fg: subFg, bg: surfBg, border: borderFg, priority: 1 });
              }
            }
          }
        }

        // Render 3D kernel-scan receptive-field overlays & weight-projection rays cleanly above slabs
        for (var ki = 0; ki < kernelScans.length; ki++) {
          var ks = kernelScans[ki];
          var kFrom = boxById[String(ks.from)];
          var kTo = boxById[String(ks.to)];
          if (!kFrom || !kTo) continue;
          var kCol = resolveColor(ks.color);
          var dirK = kTo.x >= kFrom.x ? 1 : -1;
          var u = Math.max(0.15, Math.min(0.85, Number(ks.u)));
          var v = Math.max(0.15, Math.min(0.85, Number(ks.v)));
          var kw = Math.max(0.16, Math.min(0.65, Number(ks.kw) || 0.36));
          var kh = Math.max(0.16, Math.min(0.65, Number(ks.kh) || 0.36));

          // Receptive-field patch on the outer facing side of kFrom
          var fx = kFrom.x + dirK * (kFrom.w * 0.5 + 1.2);
          var fy = kFrom.y + (v - 0.5) * kFrom.h * (1 - kh);
          var fz = kFrom.z + (u - 0.5) * kFrom.d * (1 - kw);
          var halfH = kFrom.h * kh * 0.5;
          var halfZ = kFrom.d * kw * 0.5;
          var kCorners = [
            project(fx, fy - halfH, fz - halfZ),
            project(fx, fy + halfH, fz - halfZ),
            project(fx, fy + halfH, fz + halfZ),
            project(fx, fy - halfH, fz + halfZ)
          ];

          // Target activation voxel on the facing side of kTo
          var tx = kTo.x - dirK * (kTo.w * 0.5 + 1.2);
          var ty = kTo.y + (v - 0.5) * kTo.h * 0.72;
          var tz = kTo.z + (u - 0.5) * kTo.d * 0.65;
          var kTarget = project(tx, ty, tz);

          ctx.save();
          ctx.shadowBlur = 12;
          ctx.shadowColor = kCol;
          drawPoly(kCorners, shade(ks.color, 1.35, 0.34), kCol, 1.8);

          // Fine 2x2 inner kernel grid lines showing individual filter weights
          var gTop = project(fx, fy + halfH, fz);
          var gBot = project(fx, fy - halfH, fz);
          var gL = project(fx, fy, fz - halfZ);
          var gR = project(fx, fy, fz + halfZ);
          ctx.strokeStyle = shade(ks.color, 1.5, 0.65);
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.moveTo(gTop.x, gTop.y); ctx.lineTo(gBot.x, gBot.y);
          ctx.moveTo(gL.x, gL.y); ctx.lineTo(gR.x, gR.y);
          ctx.stroke();

          // 4 converging weight-projection rays + racing dot-product pulses
          for (var rIdx = 0; rIdx < 4; rIdx++) {
            var cp = kCorners[rIdx];
            ctx.strokeStyle = shade(ks.color, 1.25, 0.78);
            ctx.lineWidth = 1.25;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(cp.x, cp.y);
            ctx.lineTo(kTarget.x, kTarget.y);
            ctx.stroke();
            ctx.setLineDash([]);

            var rT = (lastTime * 1.15 + rIdx * 0.25) % 1;
            var rpx = cp.x + (kTarget.x - cp.x) * rT;
            var rpy = cp.y + (kTarget.y - cp.y) * rT;
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(rpx, rpy, 2.2, 0, Math.PI * 2);
            ctx.fill();
          }

          // Glowing output activation cell
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(kTarget.x, kTarget.y, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = kCol;
          ctx.lineWidth = 2.0;
          ctx.stroke();
          ctx.restore();

          if (ks.label) {
            var kx = (kCorners[1].x + kTarget.x) * 0.5;
            var ky = Math.min(kCorners[1].y, kTarget.y) - 16;
            labelQueue.push({ text: ks.label, x: kx, y: ky, size: subFontSize, mono: true, fg: kCol, bg: surfBg, border: kCol, priority: 3 });
          }
        }

        // Render all labels cleanly on top so 3D slabs never slice through text pills
        labelQueue.sort(function (a, b) { return a.priority - b.priority; });
        for (var lIdx = 0; lIdx < labelQueue.length; lIdx++) {
          var lb = labelQueue[lIdx];
          drawPillText(lb.text, lb.x, lb.y, lb.size, lb.mono, lb.fg, lb.bg, lb.border);
        }
      }

      function hitTest(clientX, clientY) {
        if (!canvas) return null;
        var rect = canvas.getBoundingClientRect();
        var mx = clientX - rect.left;
        var my = clientY - rect.top;
        // Traverse reverse (front-most rendered item first)
        for (var i = hitRegions.length - 1; i >= 0; i--) {
          var r = hitRegions[i];
          if (mx >= r.minX && mx <= r.maxX && my >= r.minY && my <= r.maxY) return r.id;
        }
        return null;
      }

      function redrawOnce() {
        if (typeof frameFn === 'function') frameFn(lastTime);
      }

      if (canvas) {
        canvas.style.cursor = 'grab';
        canvas.addEventListener('pointerdown', function (ev) {
          dragging = true;
          dragMoved = false;
          dragX = ev.clientX;
          dragY = ev.clientY;
          dragYaw = yaw;
          dragPitch = pitch;
          canvas.style.cursor = 'grabbing';
          try { canvas.setPointerCapture(ev.pointerId); } catch (_) {}
        });
        canvas.addEventListener('pointermove', function (ev) {
          if (dragging) {
            var dx = ev.clientX - dragX;
            var dy = ev.clientY - dragY;
            if (Math.abs(dx) + Math.abs(dy) > 4) dragMoved = true;
            yaw = dragYaw + dx * 0.009;
            pitch = Math.max(-1.05, Math.min(1.2, dragPitch + dy * 0.008));
            redrawOnce();
            return;
          }
          var hit = hitTest(ev.clientX, ev.clientY);
          canvas.style.cursor = hit !== null ? 'pointer' : 'grab';
          if (hit !== hoveredId) {
            hoveredId = hit;
            if (typeof opts.onHover === 'function') opts.onHover(hit);
            redrawOnce();
          }
        });
        var endDrag = function (ev) {
          if (!dragging) return;
          dragging = false;
          if (!dragMoved && ev) {
            var picked = hitTest(ev.clientX, ev.clientY);
            if (typeof opts.onPick === 'function') opts.onPick(picked);
            redrawOnce();
          }
          canvas.style.cursor = hoveredId !== null ? 'pointer' : 'grab';
        };
        canvas.addEventListener('pointerup', endDrag);
        canvas.addEventListener('pointercancel', endDrag);
        canvas.addEventListener('dblclick', function () {
          yaw = initYaw;
          pitch = initPitch;
          zoom = initZoom;
          redrawOnce();
        });
        if (typeof ResizeObserver !== 'undefined') {
          try { new ResizeObserver(function () { syncSize(); redrawOnce(); }).observe(canvas); } catch (_) {}
        }
      }

      return {
        begin: begin,
        box: box,
        sphere: sphere,
        edge: edge,
        kernelScan: kernelScan,
        weightLinks: weightLinks,
        project: project,
        render: render,
        hitTest: hitTest,
        setView: function (nextYaw, nextPitch, nextZoom) {
          if (typeof nextYaw === 'number') yaw = nextYaw;
          if (typeof nextPitch === 'number') pitch = nextPitch;
          if (typeof nextZoom === 'number') zoom = nextZoom;
          redrawOnce();
        },
        resetView: function () {
          yaw = initYaw; pitch = initPitch; zoom = initZoom;
          redrawOnce();
        },
        startLoop: function (cb) {
          frameFn = cb;
          if (rafId) cancelAnimationFrame(rafId);
          startTs = 0;
          if (reducedMotion || typeof requestAnimationFrame !== 'function') {
            cb(0);
            return function () {};
          }
          function step(ts) {
            if (!canvas || !canvas.isConnected) return;
            if (!startTs) startTs = ts;
            if (!document.hidden) cb((ts - startTs) / 1000);
            rafId = requestAnimationFrame(step);
          }
          rafId = requestAnimationFrame(step);
          return function () { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } };
        }
      };
    }

    function animateSvgFlow(svgEl, opts) {
      opts = opts || {};
      var speed = typeof opts.speed === 'number' ? opts.speed : 0.36;
      var playing = !reducedMotion;
      var dots = [];
      var rafId = 0;
      var ns = 'http://www.w3.org/2000/svg';
      if (svgEl && svgEl.querySelectorAll) {
        var paths = svgEl.querySelectorAll('path[data-ep-flow]');
        for (var i = 0; i < paths.length; i++) {
          var p = paths[i];
          var dot = document.createElementNS(ns, 'circle');
          dot.setAttribute('r', String(opts.radius || 3.2));
          dot.setAttribute('fill', p.getAttribute('data-ep-flow-color') || resolveColor('accent'));
          dot.setAttribute('class', 'ep-flow-dot');
          dot.style.pointerEvents = 'none';
          svgEl.appendChild(dot);
          dots.push({ path: p, dot: dot, offset: (i * 0.27) % 1 });
        }
      }
      var startTs = 0;
      function tick(ts) {
        if (!svgEl || !svgEl.isConnected) return;
        if (!startTs) startTs = ts;
        if (playing && !document.hidden) {
          var sec = (ts - startTs) / 1000;
          for (var j = 0; j < dots.length; j++) {
            var d = dots[j];
            if (typeof d.path.getTotalLength !== 'function') continue;
            var len = d.path.getTotalLength();
            if (!len) continue;
            var pt = d.path.getPointAtLength(((sec * speed + d.offset) % 1) * len);
            d.dot.setAttribute('cx', pt.x.toFixed(1));
            d.dot.setAttribute('cy', pt.y.toFixed(1));
          }
        }
        rafId = requestAnimationFrame(tick);
      }
      if (!reducedMotion && dots.length && typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(tick);
      }
      return {
        play: function () { playing = true; },
        pause: function () { playing = false; },
        setSpeed: function (s) { if (typeof s === 'number' && s > 0) speed = s; },
        destroy: function () {
          if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
          dots.forEach(function (d) { if (d.dot.parentNode) d.dot.parentNode.removeChild(d.dot); });
          dots = [];
        }
      };
    }

    return Object.freeze({
      create3DStage: create3DStage,
      animateSvgFlow: animateSvgFlow
    });
  }
  window.easypaper = Object.freeze({
    expanded: ${isExpanded ? 'true' : 'false'},
    resize: function () { lastReported = 0; reportHeight(); },
    emitAction: function (action) {
      if (!action || typeof action !== 'object') return;
      post({ type: 'ep:action', action: action });
    },
    jumpPage: jumpPage,
    viz: createVizRuntime()
  });
  document.addEventListener('click', function (ev) {
    var target = ev && ev.target;
    var el = target && target.closest ? target.closest('[data-ep-page]') : null;
    if (!el) return;
    jumpPage(
      el.getAttribute('data-ep-page'),
      el.getAttribute('data-ep-doc') || '',
      el.getAttribute('data-ep-quote') || ''
    );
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

function mountSandboxFrameController(iframe, component, {
  expanded = false,
  errorBanner,
  bridgeContext = {},
  onAction,
  onResize,
  t,
}) {
  let channelToken = generateChannelToken()
  let allowNextLoad = false
  let lastAgentDispatchAt = 0
  let mountSeq = 0
  let disposed = false

  const showError = (msg) => {
    if (!errorBanner) return
    errorBanner.textContent = msg || component.fallbackText || t('chat:a2ui.sandboxError') || 'Visual failed to render.'
    errorBanner.classList.remove('hidden')
  }

  const mountSrcdoc = () => {
    if (disposed) return
    const seq = ++mountSeq
    const rawHtml = component.html || ''
    const { html: mathHtml, hasMath } = renderSandboxHtmlMath(rawHtml)

    const applySrcdoc = (finalHtml, extraCss = '') => {
      if (disposed || seq !== mountSeq) return
      channelToken = generateChannelToken()
      allowNextLoad = true
      if (errorBanner) {
        errorBanner.classList.add('hidden')
        errorBanner.textContent = ''
      }
      const themeTokens = readEasyPaperThemeTokens()
      iframe.style.colorScheme = themeTokens['--ep-color-scheme'] || 'dark'
      iframe.srcdoc = buildSandboxSrcdoc({
        html: finalHtml,
        css: component.css || '',
        js: component.js || '',
        extraCss,
        themeTokens,
        channelToken,
        expanded,
      })
    }

    if (!hasMath) {
      applySrcdoc(rawHtml, '')
      return
    }

    loadOfflineKatexCss().then((katexCss) => {
      if (katexCss) {
        applySrcdoc(mathHtml, katexCss)
      } else {
        const fallback = renderSandboxHtmlMath(rawHtml, { output: 'mathml' })
        applySrcdoc(fallback.html, '')
      }
    })
  }

  // Kill-switch against unexpected iframe self-navigation (any load not initiated by mountSrcdoc)
  const onLoad = () => {
    if (allowNextLoad) {
      allowNextLoad = false
      return
    }
    channelToken = generateChannelToken()
    allowNextLoad = true
    iframe.srcdoc = ''
    showError()
  }
  iframe.addEventListener('load', onLoad)

  const onMessage = (event) => {
    if (disposed || !iframe.isConnected) {
      cleanup()
      return
    }
    if (!isValidSandboxMessage(event, iframe.contentWindow, channelToken)) return
    const msg = event.data
    if (msg.type === 'ep:resize') {
      if (typeof onResize === 'function') onResize(msg.height)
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
      if (disposed || !iframe.isConnected) {
        cleanup()
        return
      }
      try {
        const themeTokens = readEasyPaperThemeTokens()
        iframe.style.colorScheme = themeTokens['--ep-color-scheme'] || 'dark'
        iframe.contentWindow?.postMessage(
          { token: channelToken, type: 'ep:theme', tokens: themeTokens },
          '*',
        )
      } catch { /* ignore */ }
    })
    themeObserver.observe(document.body, {
      attributes: true,
      attributeFilter: ['data-theme-id', 'data-ui-layout', 'data-ui-style', 'class', 'style'],
    })
  }

  const cleanup = () => {
    if (disposed) return
    disposed = true
    iframe.removeEventListener('load', onLoad)
    window.removeEventListener('message', onMessage)
    if (themeObserver) {
      themeObserver.disconnect()
      themeObserver = null
    }
  }

  window.addEventListener('message', onMessage)
  mountSrcdoc()
  return { reset: mountSrcdoc, cleanup }
}

// `maxHeight` lets inline frames (e.g. Brief) grow without vertical clipping, while Expand still opens a full-viewport lightbox.
export function createSandboxVisualElement(component, { onAction, bridgeContext = {}, maxHeight, t: rawT } = {}) {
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
  const explicitTitle = String(component.title || '').trim()
  const fallbackBadge = t('chat:a2ui.sandboxBadge') || 'Interactive Visual'
  const displayTitle = explicitTitle || fallbackBadge
  titleEl.textContent = displayTitle
  titleGroup.append(titleEl)
  if (!explicitTitle) {
    const badgeEl = document.createElement('span')
    badgeEl.className = 'a2ui-sandbox-tag'
    badgeEl.textContent = fallbackBadge
    titleGroup.append(badgeEl)
  }

  const hasInteractiveScript = Boolean(String(component.js || '').trim())
  const controls = document.createElement('div')
  controls.className = 'a2ui-sandbox-controls'
  let resetBtn = null
  if (hasInteractiveScript) {
    resetBtn = document.createElement('button')
    resetBtn.type = 'button'
    resetBtn.className = 'a2ui-sandbox-btn'
    resetBtn.textContent = t('chat:a2ui.sandboxReset') || 'Reset'
    controls.append(resetBtn)
  }
  const expandBtn = document.createElement('button')
  expandBtn.type = 'button'
  expandBtn.className = 'a2ui-sandbox-btn'
  expandBtn.setAttribute('aria-expanded', 'false')
  expandBtn.textContent = t('chat:a2ui.sandboxExpand') || 'Expand'
  controls.append(expandBtn)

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
  iframe.setAttribute('title', displayTitle)

  let baseHeight = clampSandboxHeight(component.height, maxHeight)
  iframe.style.height = `${baseHeight}px`

  wrap.appendChild(iframe)

  const inlineController = mountSandboxFrameController(iframe, component, {
    expanded: false,
    errorBanner,
    bridgeContext,
    onAction,
    onResize: (rawHeight) => {
      baseHeight = clampSandboxHeight(rawHeight, maxHeight)
      iframe.style.height = `${baseHeight}px`
    },
    t,
  })

  if (component.caption) {
    const cap = document.createElement('div')
    cap.className = 'a2ui-sandbox-caption'
    cap.textContent = component.caption
    wrap.appendChild(cap)
  }

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      inlineController.reset()
    })
  }

  let activeModal = null

  const closeExpandModal = ({ restoreFocus = true } = {}) => {
    if (!activeModal) return
    const modal = activeModal
    activeModal = null
    document.removeEventListener('keydown', modal.onKeyDown, true)
    modal.controller.cleanup()
    modal.overlay.remove()
    expandBtn.setAttribute('aria-expanded', 'false')
    expandBtn.textContent = t('chat:a2ui.sandboxExpand') || 'Expand'
    if (restoreFocus && expandBtn.isConnected && typeof expandBtn.focus === 'function') {
      expandBtn.focus()
    }
  }

  const openExpandModal = () => {
    if (activeModal || !document.body) return

    const overlay = document.createElement('div')
    overlay.className = 'modal-overlay is-visible a2ui-expand-overlay'
    overlay.setAttribute('role', 'dialog')
    overlay.setAttribute('aria-modal', 'true')
    overlay.setAttribute('aria-label', displayTitle)

    const dialog = document.createElement('div')
    dialog.className = 'a2ui-expand-dialog'

    const modalHeader = document.createElement('div')
    modalHeader.className = 'a2ui-expand-header'

    const modalTitle = document.createElement('h3')
    modalTitle.className = 'a2ui-expand-title'
    modalTitle.textContent = displayTitle

    const modalControls = document.createElement('div')
    modalControls.className = 'a2ui-sandbox-controls'

    let modalResetBtn = null
    if (hasInteractiveScript) {
      modalResetBtn = document.createElement('button')
      modalResetBtn.type = 'button'
      modalResetBtn.className = 'a2ui-sandbox-btn'
      modalResetBtn.textContent = t('chat:a2ui.sandboxReset') || 'Reset'
      modalControls.append(modalResetBtn)
    }

    const closeBtn = document.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'a2ui-sandbox-btn a2ui-expand-close-btn'
    closeBtn.textContent = t('chat:a2ui.sandboxCollapse') || 'Compact'
    modalControls.append(closeBtn)

    modalHeader.append(modalTitle, modalControls)
    dialog.appendChild(modalHeader)

    const modalError = document.createElement('div')
    modalError.className = 'a2ui-sandbox-error hidden'
    dialog.appendChild(modalError)

    const modalBody = document.createElement('div')
    modalBody.className = 'a2ui-expand-body'

    const modalIframe = document.createElement('iframe')
    modalIframe.className = 'a2ui-sandbox-frame a2ui-sandbox-frame--expanded'
    modalIframe.setAttribute('sandbox', 'allow-scripts')
    modalIframe.setAttribute('referrerpolicy', 'no-referrer')
    modalIframe.setAttribute('loading', 'eager')
    modalIframe.setAttribute('title', displayTitle)
    modalBody.appendChild(modalIframe)
    dialog.appendChild(modalBody)

    if (component.caption) {
      const modalCap = document.createElement('div')
      modalCap.className = 'a2ui-sandbox-caption a2ui-expand-caption'
      modalCap.textContent = component.caption
      dialog.appendChild(modalCap)
    }

    overlay.appendChild(dialog)
    document.body.appendChild(overlay)

    const modalController = mountSandboxFrameController(modalIframe, component, {
      expanded: true,
      errorBanner: modalError,
      bridgeContext,
      onAction: (act) => {
        if (typeof onAction === 'function') onAction(act)
        if (act?.name === 'jump_page') {
          closeExpandModal({ restoreFocus: false })
        }
      },
      t,
    })

    if (modalResetBtn) {
      modalResetBtn.addEventListener('click', () => {
        modalController.reset()
      })
    }

    closeBtn.addEventListener('click', () => {
      closeExpandModal({ restoreFocus: true })
    })

    overlay.addEventListener('click', (ev) => {
      if (ev.target === overlay) {
        closeExpandModal({ restoreFocus: true })
      }
    })

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation()
        else if (typeof ev.stopPropagation === 'function') ev.stopPropagation()
        closeExpandModal({ restoreFocus: true })
      }
    }
    document.addEventListener('keydown', onKeyDown, true)

    activeModal = { overlay, controller: modalController, onKeyDown }
    expandBtn.setAttribute('aria-expanded', 'true')
    expandBtn.textContent = t('chat:a2ui.sandboxCollapse') || 'Compact'
    if (typeof closeBtn.focus === 'function') closeBtn.focus()
  }

  expandBtn.addEventListener('click', () => {
    if (activeModal) closeExpandModal({ restoreFocus: true })
    else openExpandModal()
  })

  const cleanup = () => {
    closeExpandModal({ restoreFocus: false })
    inlineController.cleanup()
  }

  wrap._a2uiContainsActiveElement = () => {
    const active = document.activeElement
    if (!active) return false
    return wrap.contains(active) || Boolean(activeModal?.overlay?.contains(active))
  }
  wrap._a2uiCleanup = cleanup
  return wrap
}
