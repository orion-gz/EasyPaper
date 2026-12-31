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

export async function loadOfflineKatexCss() {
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

export function resolveLayoutPrimitiveTokens(rawLayout, palette = {}) {
  const layout = rawLayout === 'arc' || rawLayout === 'classic' ? rawLayout : 'dock'
  const isLight = Boolean(palette.isLight)
  const surface = palette.surface || (isLight ? '#ffffff' : '#15171a')
  const elevated = palette.elevated || (isLight ? '#f6f6f3' : '#1d2025')
  const hover = palette.hover || (isLight ? '#eaeae4' : '#252930')
  const text = palette.text || (isLight ? '#17181a' : '#eceef0')
  const textSecondary = palette.textSecondary || (isLight ? '#52565e' : '#9ea4ae')
  const border = palette.border || `color-mix(in srgb, ${text} 14%, transparent)`
  const borderStrong = palette.borderStrong || `color-mix(in srgb, ${text} 20%, transparent)`
  const accent = palette.accent || (isLight ? '#264b8a' : '#6b96e6')
  const onAccent = palette.onAccent || '#ffffff'
  const inkBg = palette.inkBg || (isLight ? '#17181a' : '#eceef0')
  const inkFg = palette.inkFg || (isLight ? '#ffffff' : '#0e0f11')

  const fieldBg = `color-mix(in srgb, ${text} ${isLight ? '5%' : '6%'}, ${surface})`
  const fieldBgHover = `color-mix(in srgb, ${text} ${isLight ? '7.5%' : '9%'}, ${surface})`
  const fieldBgFocus = `color-mix(in srgb, ${text} ${isLight ? '9.5%' : '11.5%'}, ${surface})`

  if (layout === 'arc') {
    return {
      '--ep-layout': 'arc',
      '--ep-card-radius': '8px',
      '--ep-stage-radius': '8px',
      '--ep-btn-radius': '6px',
      '--ep-chip-radius': '5px',
      '--ep-seg-radius': '8px',
      '--ep-seg-item-radius': '6px',
      '--ep-seg-bg': elevated,
      '--ep-seg-border': border,
      '--ep-seg-active-bg': surface,
      '--ep-seg-active-border': borderStrong,
      '--ep-seg-active-fg': text,
      '--ep-btn-active-bg': `color-mix(in srgb, ${accent} 13%, transparent)`,
      '--ep-btn-active-border': `color-mix(in srgb, ${accent} 42%, ${border})`,
      '--ep-btn-active-fg': accent,
      '--ep-field-radius': '6px',
      '--ep-field-h': '30px',
      '--ep-control-h': '30px',
      '--ep-field-bg': fieldBg,
      '--ep-field-bg-hover': fieldBgHover,
      '--ep-field-bg-focus': fieldBgFocus,
      '--ep-check-radius': '4px',
      '--ep-check-active-bg': accent,
      '--ep-check-active-fg': onAccent,
      '--ep-slider-track-h': '4px',
      '--ep-slider-track-radius': '999px',
      '--ep-slider-track-bg': `color-mix(in srgb, ${text} 13%, transparent)`,
      '--ep-slider-fill-bg': accent,
      '--ep-slider-thumb-w': '11px',
      '--ep-slider-thumb-h': '16px',
      '--ep-slider-thumb-radius': '4px',
      '--ep-slider-thumb-bg': surface,
      '--ep-slider-thumb-border': `1.5px solid ${accent}`,
      '--ep-slider-thumb-shadow': isLight ? '0 1px 3px rgba(16, 17, 20, 0.16)' : '0 1px 4px rgba(0, 0, 0, 0.24)',
      '--ep-bar-radius': '999px',
    }
  }

  if (layout === 'classic') {
    return {
      '--ep-layout': 'classic',
      '--ep-card-radius': '5px',
      '--ep-stage-radius': '5px',
      '--ep-btn-radius': '4px',
      '--ep-chip-radius': '3px',
      '--ep-seg-radius': '5px',
      '--ep-seg-item-radius': '4px',
      '--ep-seg-bg': 'transparent',
      '--ep-seg-border': borderStrong,
      '--ep-seg-active-bg': hover,
      '--ep-seg-active-border': 'transparent',
      '--ep-seg-active-fg': text,
      '--ep-btn-active-bg': hover,
      '--ep-btn-active-border': borderStrong,
      '--ep-btn-active-fg': text,
      '--ep-field-radius': '4px',
      '--ep-field-h': '28px',
      '--ep-control-h': '28px',
      '--ep-field-bg': fieldBg,
      '--ep-field-bg-hover': fieldBgHover,
      '--ep-field-bg-focus': fieldBgFocus,
      '--ep-check-radius': '3px',
      '--ep-check-active-bg': accent,
      '--ep-check-active-fg': onAccent,
      '--ep-slider-track-h': '3px',
      '--ep-slider-track-radius': '2px',
      '--ep-slider-track-bg': `color-mix(in srgb, ${text} 14%, transparent)`,
      '--ep-slider-fill-bg': accent,
      '--ep-slider-thumb-w': '13px',
      '--ep-slider-thumb-h': '13px',
      '--ep-slider-thumb-radius': '3px',
      '--ep-slider-thumb-bg': surface,
      '--ep-slider-thumb-border': `1.5px solid ${textSecondary}`,
      '--ep-slider-thumb-shadow': '0 1px 2px rgba(0, 0, 0, 0.16)',
      '--ep-bar-radius': '2px',
    }
  }

  return {
    '--ep-layout': 'dock',
    '--ep-card-radius': '14px',
    '--ep-stage-radius': '14px',
    '--ep-btn-radius': '999px',
    '--ep-chip-radius': '999px',
    '--ep-seg-radius': '999px',
    '--ep-seg-item-radius': '999px',
    '--ep-seg-bg': `color-mix(in srgb, ${text} 5%, ${surface})`,
    '--ep-seg-border': border,
    '--ep-seg-active-bg': inkBg,
    '--ep-seg-active-border': 'transparent',
    '--ep-seg-active-fg': inkFg,
    '--ep-btn-active-bg': inkBg,
    '--ep-btn-active-border': 'transparent',
    '--ep-btn-active-fg': inkFg,
    '--ep-field-radius': '12px',
    '--ep-field-h': '32px',
    '--ep-control-h': '32px',
    '--ep-field-bg': fieldBg,
    '--ep-field-bg-hover': fieldBgHover,
    '--ep-field-bg-focus': fieldBgFocus,
    '--ep-check-radius': '6px',
    '--ep-check-active-bg': inkBg,
    '--ep-check-active-fg': inkFg,
    '--ep-slider-track-h': '5px',
    '--ep-slider-track-radius': '999px',
    '--ep-slider-track-bg': `color-mix(in srgb, ${text} ${isLight ? '11%' : '13%'}, transparent)`,
    '--ep-slider-fill-bg': inkBg,
    '--ep-slider-thumb-w': '16px',
    '--ep-slider-thumb-h': '16px',
    '--ep-slider-thumb-radius': '999px',
    '--ep-slider-thumb-bg': surface,
    '--ep-slider-thumb-border': `1.5px solid ${inkBg}`,
    '--ep-slider-thumb-shadow': isLight
      ? '0 2px 6px rgba(16, 17, 20, 0.16), 0 0 0 0.5px rgba(16, 17, 20, 0.08)'
      : '0 2px 6px rgba(0, 0, 0, 0.24)',
    '--ep-bar-radius': '999px',
  }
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
  const surface = pick('--bg-surface', isLight ? '#ffffff' : '#15171a')
  const elevated = pick('--bg-elevated', isLight ? '#f6f6f3' : '#1d2025')
  const hover = pick('--bg-hover', `color-mix(in srgb, ${text} 8%, transparent)`)
  const textSecondary = pick('--text-secondary', isLight ? '#52565e' : '#9ea4ae')
  const border = `color-mix(in srgb, ${text} 14%, transparent)`
  const borderStrong = pick('--border-strong', `color-mix(in srgb, ${text} 20%, transparent)`)
  const accent = pick('--control-accent', pick('--accent', isLight ? '#264b8a' : '#6b96e6'))
  const onAccent = pick('--on-accent', '#ffffff')
  const inkBg = pick('--ink-btn-bg', isLight ? '#17181a' : '#eceef0')
  const inkFg = pick('--ink-btn-fg', isLight ? '#ffffff' : '#0e0f11')
  const rawLayout = body?.classList?.contains('minimal-ui')
    ? 'arc'
    : (body?.dataset?.uiLayout || document.documentElement?.dataset?.uiLayout || 'dock')
  const layoutTokens = resolveLayoutPrimitiveTokens(rawLayout, {
    isLight, surface, elevated, hover, text, textSecondary, border, borderStrong, accent, onAccent, inkBg, inkFg,
  })
  return {
    '--ep-color-scheme': isLight ? 'light' : 'dark',
    '--ep-bg': bg,
    '--ep-surface': surface,
    '--ep-elevated': elevated,
    '--ep-well': `color-mix(in srgb, ${text} 5%, transparent)`,
    '--ep-hover': hover,
    '--ep-text': text,
    '--ep-text-secondary': textSecondary,
    '--ep-text-muted': pick('--text-muted', isLight ? '#6e737d' : '#848b96'),
    '--ep-border': border,
    '--ep-border-subtle': `color-mix(in srgb, ${text} 8%, transparent)`,
    '--ep-border-strong': borderStrong,
    '--ep-accent': accent,
    '--ep-on-accent': onAccent,
    '--ep-ink-bg': inkBg,
    '--ep-ink-fg': inkFg,
    '--ep-info': pick('--info', '#0ea5e9'),
    '--ep-success': pick('--success', '#10b981'),
    '--ep-warning': pick('--warning', '#f59e0b'),
    '--ep-error': pick('--error', '#ef4444'),
    ...layoutTokens,
    '--ep-font-reading': pick('--font-reading', pick('--font-body', 'system-ui, -apple-system, sans-serif')),
    '--ep-font': pick('--font-body', pick('--font-sans', 'system-ui, -apple-system, sans-serif')),
    '--ep-mono': pick('--font-mono', 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'),
  }
}

export function buildSandboxSrcdoc({
  html = '',
  css = '',
  js = '',
  extraCss = '',
  themeTokens = {},
  channelToken = '',
  expanded = false,
  standalone = false,
  title = '',
}) {
  const varsCss = serializeThemeVars(themeTokens)
  const safeExtraCss = escapeStyleClose(extraCss)
  const safeCss = escapeStyleClose(css)
  const safeJs = escapeScriptClose(js)
  const tokenJson = JSON.stringify(String(channelToken || ''))
  const isExpanded = Boolean(expanded)
  const isStandalone = Boolean(standalone)
  const safeTitle = String(title || '').trim()
  const titleTag = isStandalone || safeTitle
    ? `\n<title>${escapeHtml(safeTitle || 'Interactive Visual')}</title>`
    : ''

  return `<!doctype html>
<html${isExpanded ? ' data-ep-expanded="true"' : ''}${isStandalone ? ' data-ep-standalone="true"' : ''}>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />${titleTag}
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
  scrollbar-width: thin;
  scrollbar-color: var(--ep-border, rgba(148, 163, 184, 0.24)) transparent;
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
  line-height: 1.58;
  font-variant-numeric: tabular-nums;
  word-break: keep-all;
  overflow-wrap: anywhere;
  overflow-x: hidden;
  -webkit-font-smoothing: antialiased;
}
::selection {
  background: color-mix(in srgb, var(--ep-accent, #264b8a) 22%, transparent);
  color: var(--ep-text, inherit);
}
#__ep_root__ {
  padding: 12px 16px;
  display: flow-root;
}
html[data-ep-expanded="true"] #__ep_root__ {
  padding: 18px 22px;
}
html[data-ep-standalone="true"] body {
  background: var(--ep-bg, #15171a);
  min-height: 100vh;
}
html[data-ep-standalone="true"] #__ep_root__ {
  max-width: 1120px;
  margin: 0 auto;
  padding: 24px;
  background: var(--ep-surface, transparent);
  min-height: 100vh;
}
h1, h2, h3, h4, p { margin: 0; }
h1, h2, h3 {
  font-family: var(--ep-font-reading, var(--ep-font, system-ui, -apple-system, sans-serif));
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.35;
  text-wrap: balance;
}
p { color: var(--ep-text-secondary, inherit); }
code, pre {
  font-family: var(--ep-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
}
svg { font-family: var(--ep-font, system-ui, -apple-system, sans-serif); max-width: 100%; }
button, input, select, textarea {
  font: inherit;
  color: inherit;
}
input, textarea { caret-color: var(--ep-accent, #264b8a); }

/* ── EasyPaper 3-Design Native Controls (dock / arc / classic) ── */
input[type="range"] {
  -webkit-appearance: none;
  appearance: none;
  display: block;
  width: 100%;
  min-width: 0;
  height: 22px;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  touch-action: pan-y;
}
input[type="range"]:disabled { opacity: 0.42; cursor: not-allowed; }
input[type="range"]::-webkit-slider-runnable-track {
  height: var(--ep-slider-track-h, 4px);
  border: 0;
  border-radius: var(--ep-slider-track-radius, 999px);
  background: linear-gradient(
    to right,
    var(--ep-slider-fill-bg, var(--ep-accent, #264b8a)) 0%,
    var(--ep-slider-fill-bg, var(--ep-accent, #264b8a)) var(--range-pct, 50%),
    var(--ep-slider-track-bg, color-mix(in srgb, var(--ep-text, #94a3b8) 13%, transparent)) var(--range-pct, 50%),
    var(--ep-slider-track-bg, color-mix(in srgb, var(--ep-text, #94a3b8) 13%, transparent)) 100%
  );
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  box-sizing: border-box;
  width: var(--ep-slider-thumb-w, 15px);
  height: var(--ep-slider-thumb-h, 15px);
  margin-top: calc((var(--ep-slider-track-h, 4px) - var(--ep-slider-thumb-h, 15px)) / 2);
  border-radius: var(--ep-slider-thumb-radius, 999px);
  background: var(--ep-slider-thumb-bg, var(--ep-surface, #ffffff));
  border: var(--ep-slider-thumb-border, 1.5px solid var(--ep-accent, #264b8a));
  box-shadow: var(--ep-slider-thumb-shadow, 0 1px 4px rgba(0, 0, 0, 0.24));
  transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
input[type="range"]:not(:disabled):hover::-webkit-slider-thumb {
  transform: scale(1.1);
  border-color: var(--ep-slider-fill-bg, var(--ep-accent, #264b8a));
}
input[type="range"]:not(:disabled):active::-webkit-slider-thumb { transform: scale(0.96); }
input[type="range"]:focus-visible { outline: none; }
input[type="range"]:focus-visible::-webkit-slider-thumb {
  box-shadow: var(--ep-slider-thumb-shadow, 0 1px 4px rgba(0, 0, 0, 0.24)), 0 0 0 3px color-mix(in srgb, var(--ep-accent, #264b8a) 26%, transparent);
}
input[type="range"]::-moz-range-track {
  height: var(--ep-slider-track-h, 4px);
  border: 0;
  border-radius: var(--ep-slider-track-radius, 999px);
  background: var(--ep-slider-track-bg, color-mix(in srgb, var(--ep-text, #94a3b8) 13%, transparent));
}
input[type="range"]::-moz-range-progress {
  height: var(--ep-slider-track-h, 4px);
  border: 0;
  border-radius: var(--ep-slider-track-radius, 999px);
  background: var(--ep-slider-fill-bg, var(--ep-accent, #264b8a));
}
input[type="range"]::-moz-range-thumb {
  box-sizing: border-box;
  width: var(--ep-slider-thumb-w, 15px);
  height: var(--ep-slider-thumb-h, 15px);
  border-radius: var(--ep-slider-thumb-radius, 999px);
  background: var(--ep-slider-thumb-bg, var(--ep-surface, #ffffff));
  border: var(--ep-slider-thumb-border, 1.5px solid var(--ep-accent, #264b8a));
  box-shadow: var(--ep-slider-thumb-shadow, 0 1px 4px rgba(0, 0, 0, 0.24));
  transition: transform 140ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
input[type="range"]:not(:disabled):hover::-moz-range-thumb {
  transform: scale(1.1);
  border-color: var(--ep-slider-fill-bg, var(--ep-accent, #264b8a));
}
input[type="range"]:not(:disabled):active::-moz-range-thumb { transform: scale(0.96); }

input[type="checkbox"] {
  -webkit-appearance: none;
  appearance: none;
  position: relative;
  display: inline-grid;
  place-content: center;
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  margin: 0;
  padding: 0;
  border: 1.5px solid var(--ep-border-strong, var(--ep-border, rgba(148, 163, 184, 0.36)));
  border-radius: var(--ep-check-radius, 4px);
  background: var(--ep-surface, transparent);
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), transform 80ms cubic-bezier(0.22, 1, 0.36, 1);
}
input[type="checkbox"]:hover:not(:disabled) { border-color: var(--ep-text-secondary, inherit); }
input[type="checkbox"]:checked {
  background: var(--ep-check-active-bg, var(--ep-accent, #264b8a));
  border-color: var(--ep-check-active-bg, var(--ep-accent, #264b8a));
}
input[type="checkbox"]::after {
  content: '';
  width: 4px;
  height: 7.5px;
  margin-top: -1.5px;
  border-right: 1.8px solid var(--ep-check-active-fg, #ffffff);
  border-bottom: 1.8px solid var(--ep-check-active-fg, #ffffff);
  transform: rotate(42deg) scale(0);
  opacity: 0;
  transition: transform 140ms cubic-bezier(0.16, 1, 0.3, 1), opacity 100ms ease;
}
input[type="checkbox"]:checked::after { transform: rotate(42deg) scale(1); opacity: 1; }
input[type="checkbox"]:disabled { opacity: 0.42; cursor: not-allowed; }
input[type="checkbox"]:focus-visible { outline: 2px solid var(--ep-accent, #264b8a); outline-offset: 2px; }

input[type="radio"] {
  -webkit-appearance: none;
  appearance: none;
  position: relative;
  display: inline-grid;
  place-content: center;
  flex-shrink: 0;
  width: 15px;
  height: 15px;
  margin: 0;
  padding: 0;
  border: 1.5px solid var(--ep-border-strong, var(--ep-border, rgba(148, 163, 184, 0.36)));
  border-radius: 999px;
  background: var(--ep-surface, transparent);
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
input[type="radio"]:hover:not(:disabled) { border-color: var(--ep-text-secondary, inherit); }
input[type="radio"]:checked {
  border-color: var(--ep-check-active-bg, var(--ep-accent, #264b8a));
  background: var(--ep-check-active-bg, var(--ep-accent, #264b8a));
}
input[type="radio"]::after {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--ep-check-active-fg, #ffffff);
  transform: scale(0);
  opacity: 0;
  transition: transform 140ms cubic-bezier(0.16, 1, 0.3, 1), opacity 100ms ease;
}
input[type="radio"]:checked::after { transform: scale(1); opacity: 1; }
input[type="radio"]:disabled { opacity: 0.42; cursor: not-allowed; }
input[type="radio"]:focus-visible { outline: 2px solid var(--ep-accent, #264b8a); outline-offset: 2px; }

.ep-stack { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.ep-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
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
  border-radius: var(--ep-card-radius, 8px);
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
  padding: 12px;
  min-width: 0;
}
.ep-kv {
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: var(--ep-card-radius, 8px);
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ep-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--ep-chip-radius, 999px);
  border: 1px solid var(--ep-border, rgba(148, 163, 184, 0.28));
  background: var(--ep-well, rgba(148, 163, 184, 0.06));
  color: var(--ep-text-secondary, inherit);
  font-size: 11px;
  font-weight: 550;
  line-height: 1.35;
  white-space: nowrap;
}
.ep-badge--accent {
  border-color: color-mix(in srgb, var(--ep-accent, #264b8a) 32%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-accent, #264b8a) 10%, transparent);
  color: var(--ep-accent, #264b8a);
}
.ep-badge--info {
  border-color: color-mix(in srgb, var(--ep-info, #0ea5e9) 32%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-info, #0ea5e9) 10%, transparent);
  color: var(--ep-info, #0ea5e9);
}
.ep-badge--success {
  border-color: color-mix(in srgb, var(--ep-success, #10b981) 32%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-success, #10b981) 10%, transparent);
  color: var(--ep-success, #10b981);
}
.ep-badge--warning {
  border-color: color-mix(in srgb, var(--ep-warning, #f59e0b) 34%, var(--ep-border, transparent));
  background: color-mix(in srgb, var(--ep-warning, #f59e0b) 10%, transparent);
  color: var(--ep-warning, #f59e0b);
}
.ep-cite {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  padding: 2px 8px;
  border-radius: var(--ep-chip-radius, 5px);
  border: 1px solid var(--ep-border, rgba(148, 163, 184, 0.28));
  background: transparent;
  color: var(--ep-text-secondary, inherit);
  font-family: var(--ep-mono, ui-monospace, monospace);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1.3;
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1), transform 80ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ep-cite:hover {
  background: var(--ep-hover, rgba(148, 163, 184, 0.1));
  border-color: color-mix(in srgb, var(--ep-accent, #264b8a) 42%, var(--ep-border, transparent));
  color: var(--ep-text, inherit);
}
.ep-cite:active { transform: scale(0.97); }
.ep-cite:focus-visible {
  outline: 2px solid var(--ep-accent, #264b8a);
  outline-offset: 2px;
}
.ep-stage {
  position: relative;
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: var(--ep-stage-radius, 8px);
  background: var(--ep-well, rgba(148, 163, 184, 0.045));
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
  gap: 8px;
  min-width: 0;
}
.ep-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--ep-control-h, 30px);
  padding: 0 12px;
  border-radius: var(--ep-btn-radius, 6px);
  border: 1px solid var(--ep-border, rgba(148, 163, 184, 0.3));
  background: var(--ep-surface, transparent);
  color: var(--ep-text-secondary, inherit);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), border-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1), transform 80ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ep-btn:hover:not(:disabled) {
  background: var(--ep-hover, rgba(148, 163, 184, 0.1));
  color: var(--ep-text, inherit);
}
.ep-btn:active:not(:disabled) { transform: scale(0.975); }
.ep-btn:disabled { opacity: 0.42; cursor: not-allowed; }
.ep-btn.is-active {
  border-color: var(--ep-btn-active-border, color-mix(in srgb, var(--ep-accent, #264b8a) 44%, var(--ep-border, transparent)));
  background: var(--ep-btn-active-bg, color-mix(in srgb, var(--ep-accent, #264b8a) 13%, transparent));
  color: var(--ep-btn-active-fg, var(--ep-accent, #264b8a));
  font-weight: 550;
}
.ep-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px;
  padding: 2px;
  min-height: var(--ep-control-h, 30px);
  border-radius: var(--ep-seg-radius, 8px);
  border: 1px solid var(--ep-seg-border, var(--ep-border, rgba(148, 163, 184, 0.24)));
  background: var(--ep-seg-bg, var(--ep-well, rgba(148, 163, 184, 0.05)));
}
.ep-segmented .ep-btn {
  min-height: calc(var(--ep-control-h, 30px) - 6px);
  border-radius: var(--ep-seg-item-radius, 6px);
  border-color: transparent;
  background: transparent;
  padding: 0 10px;
}
.ep-segmented .ep-btn:hover:not(.is-active):not(:disabled) {
  background: var(--ep-hover, rgba(148, 163, 184, 0.1));
  color: var(--ep-text, inherit);
}
.ep-segmented .ep-btn.is-active {
  border-color: var(--ep-seg-active-border, var(--ep-border, transparent));
  background: var(--ep-seg-active-bg, var(--ep-surface, rgba(148, 163, 184, 0.14)));
  color: var(--ep-seg-active-fg, var(--ep-text, inherit));
  font-weight: 550;
}
.ep-select, .ep-input {
  height: var(--ep-field-h, 30px);
  padding: 0 12px;
  border-radius: var(--ep-field-radius, 6px);
  border: 0;
  background: var(--ep-field-bg, var(--ep-well, rgba(148, 163, 184, 0.08)));
  color: var(--ep-text, inherit);
  font-size: 12px;
  line-height: 1.35;
  min-width: 0;
  max-width: 100%;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
textarea.ep-input { height: auto; padding: 8px 12px; min-height: 56px; line-height: 1.5; }
.ep-select { cursor: pointer; padding-right: 10px; }
.ep-select:hover:not(:disabled), .ep-input:hover:not(:disabled) {
  background: var(--ep-field-bg-hover, var(--ep-hover, rgba(148, 163, 184, 0.12)));
}
.ep-select:focus, .ep-input:focus {
  outline: none;
  background: var(--ep-field-bg-focus, var(--ep-hover, rgba(148, 163, 184, 0.16)));
}
.ep-select:focus-visible, .ep-btn:focus-visible {
  outline: 2px solid var(--ep-accent, #264b8a);
  outline-offset: 2px;
}
.ep-input:focus-visible {
  outline: none;
  background: var(--ep-field-bg-focus, var(--ep-hover, rgba(148, 163, 184, 0.16)));
}
.ep-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: var(--ep-control-h, 30px);
  padding: 0 8px;
  border-radius: var(--ep-btn-radius, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--ep-text-secondary, inherit);
  font-size: 12px;
  line-height: 1.25;
  cursor: pointer;
  user-select: none;
  transition: background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ep-check:has(:checked) {
  color: var(--ep-text, inherit);
}
.ep-check:hover {
  background: var(--ep-hover, rgba(148, 163, 184, 0.1));
  color: var(--ep-text, inherit);
}
.ep-kpi {
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: var(--ep-card-radius, 8px);
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.ep-kpi-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--ep-text-muted, var(--ep-text-secondary, inherit));
}
.ep-kpi-value {
  font-family: var(--ep-mono, ui-monospace, monospace);
  font-size: 14px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--ep-text, inherit);
}
.ep-bar {
  width: 100%;
  height: 6px;
  border-radius: var(--ep-bar-radius, 999px);
  background: var(--ep-border-subtle, rgba(148, 163, 184, 0.18));
  overflow: hidden;
}
.ep-bar-fill {
  height: 100%;
  border-radius: var(--ep-bar-radius, 999px);
  background: var(--ep-accent, #264b8a);
  transition: width 220ms cubic-bezier(0.22, 1, 0.36, 1);
}
.ep-bar-fill--success { background: var(--ep-success, #10b981); }
.ep-bar-fill--warning { background: var(--ep-warning, #f59e0b); }
.ep-bar-fill--info { background: var(--ep-info, #0ea5e9); }
.ep-bar-fill--error { background: var(--ep-error, #ef4444); }
.ep-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.ep-table th, .ep-table td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--ep-border-subtle, rgba(148, 163, 184, 0.18));
  text-align: left;
}
.ep-table th {
  font-size: 11px;
  font-weight: 600;
  color: var(--ep-text-secondary, inherit);
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
}
.ep-table tbody tr:hover { background: var(--ep-hover, rgba(148, 163, 184, 0.06)); }
.ep-log {
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: var(--ep-card-radius, 8px);
  background: var(--ep-well, rgba(148, 163, 184, 0.05));
  padding: 8px 12px;
  font-family: var(--ep-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1.55;
  max-height: 144px;
  overflow-y: auto;
  color: var(--ep-text-secondary, inherit);
}
.ep-slider-row {
  display: grid;
  grid-template-columns: minmax(48px, auto) 1fr minmax(40px, auto);
  align-items: center;
  gap: 10px;
  font-size: 12px;
}
.ep-slider-val {
  font-family: var(--ep-mono, ui-monospace, monospace);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: right;
  color: var(--ep-text, inherit);
}
.ep-inspector {
  border: 1px solid var(--ep-border-subtle, var(--ep-border, rgba(148, 163, 184, 0.24)));
  border-radius: var(--ep-card-radius, 8px);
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
  input[type="range"]::-webkit-slider-thumb,
  input[type="range"]::-moz-range-thumb,
  input[type="checkbox"],
  input[type="checkbox"]::after,
  input[type="radio"],
  input[type="radio"]::after,
  .ep-btn,
  .ep-cite,
  .ep-bar-fill { transition: none !important; }
  input[type="range"]:not(:disabled):hover::-webkit-slider-thumb,
  input[type="range"]:not(:disabled):active::-webkit-slider-thumb,
  .ep-btn:active:not(:disabled),
  .ep-cite:active { transform: none !important; }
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
  var IS_STANDALONE = ${isStandalone ? 'true' : 'false'};
  var lastReported = 0;
  function post(payload) {
    if (IS_STANDALONE || !window.parent || window.parent === window) return;
    try {
      window.parent.postMessage(Object.assign({ token: TOKEN }, payload), '*');
    } catch (_) {}
  }
  function wrapCdata(cssText) {
    return '<![CDATA[' + String(cssText || '').replace(/\\]\\]>/g, ']]]]><![CDATA[>') + ']]>';
  }
  function resolveCaptureBg() {
    var bodyBg = '';
    var htmlBg = '';
    try { bodyBg = getComputedStyle(document.body).backgroundColor || ''; } catch (_) {}
    try { htmlBg = getComputedStyle(document.documentElement).backgroundColor || ''; } catch (_) {}
    function isOpaque(c) {
      return c && c !== 'transparent'
        && !/^rgba\\([^,]+,[^,]+,[^,]+,\\s*0(?:\\.0+)?%?\\s*\\)$/i.test(c)
        && !/\\/\\s*0(?:\\.0+)?%?\\s*\\)$/i.test(c);
    }
    if (isOpaque(bodyBg)) return bodyBg;
    if (isOpaque(htmlBg)) return htmlBg;
    var scheme = 'dark';
    try { scheme = getComputedStyle(document.documentElement).getPropertyValue('--ep-color-scheme').trim() || 'dark'; } catch (_) {}
    var fallback = scheme === 'light' ? '#ffffff' : '#15171a';
    try {
      return getComputedStyle(document.documentElement).getPropertyValue('--ep-surface').trim()
        || getComputedStyle(document.documentElement).getPropertyValue('--ep-bg').trim()
        || fallback;
    } catch (_) {
      return fallback;
    }
  }
  function capturePng(requestId, rawScale) {
    function run() {
      try {
        var root = document.getElementById('__ep_root__');
        if (!root) throw new Error('Missing sandbox root');
        var rect = root.getBoundingClientRect();
        var w = Math.max(1, Math.ceil(Math.max(rect.width || 0, root.scrollWidth || 0)));
        var h = Math.max(1, Math.ceil(Math.max(rect.height || 0, root.scrollHeight || 0)));
        var reqScale = rawScale === '' || rawScale == null ? NaN : Number(rawScale);
        var scale = isFinite(reqScale) ? Math.max(1, Math.min(3, reqScale)) : 2;
        var maxEdge = 8192;
        if (w * scale > maxEdge) scale = Math.max(1, maxEdge / w);
        if (h * scale > maxEdge) scale = Math.min(scale, Math.max(1, maxEdge / h));

        var clone = root.cloneNode(true);
        try {
          var rootPad = getComputedStyle(root).padding;
          if (rootPad) clone.style.padding = rootPad;
        } catch (_) {}
        var liveCanvases = root.querySelectorAll('canvas');
        var cloneCanvases = clone.querySelectorAll('canvas');
        for (var cIdx = 0; cIdx < liveCanvases.length && cIdx < cloneCanvases.length; cIdx++) {
          var liveC = liveCanvases[cIdx];
          var cloneC = cloneCanvases[cIdx];
          try {
            if (liveC.width > 0 && liveC.height > 0) {
              var cRect = liveC.getBoundingClientRect();
              var imgEl = document.createElement('img');
              imgEl.setAttribute('src', liveC.toDataURL('image/png'));
              imgEl.style.display = 'block';
              imgEl.style.width = (cRect.width ? cRect.width + 'px' : (cloneC.style.width || '100%'));
              imgEl.style.height = (cRect.height ? cRect.height + 'px' : (cloneC.style.height || 'auto'));
              if (cloneC.parentNode) cloneC.parentNode.replaceChild(imgEl, cloneC);
            }
          } catch (_) {}
        }

        var liveInputs = root.querySelectorAll('input');
        var cloneInputs = clone.querySelectorAll('input');
        for (var iIdx = 0; iIdx < liveInputs.length && iIdx < cloneInputs.length; iIdx++) {
          var lIn = liveInputs[iIdx];
          var cIn = cloneInputs[iIdx];
          cIn.setAttribute('value', lIn.value || '');
          if (lIn.type === 'checkbox' || lIn.type === 'radio') {
            if (lIn.checked) cIn.setAttribute('checked', 'checked');
            else cIn.removeAttribute('checked');
          }
          if (lIn.type === 'range') {
            var pct = lIn.style.getPropertyValue('--range-pct');
            if (pct) cIn.style.setProperty('--range-pct', pct);
          }
        }

        var liveSelects = root.querySelectorAll('select');
        var cloneSelects = clone.querySelectorAll('select');
        for (var sIdx = 0; sIdx < liveSelects.length && sIdx < cloneSelects.length; sIdx++) {
          var lOpts = liveSelects[sIdx].options;
          var cOpts = cloneSelects[sIdx].options;
          for (var oIdx = 0; oIdx < lOpts.length && oIdx < cOpts.length; oIdx++) {
            if (lOpts[oIdx].selected) cOpts[oIdx].setAttribute('selected', 'selected');
            else cOpts[oIdx].removeAttribute('selected');
          }
        }

        var liveAreas = root.querySelectorAll('textarea');
        var cloneAreas = clone.querySelectorAll('textarea');
        for (var tIdx = 0; tIdx < liveAreas.length && tIdx < cloneAreas.length; tIdx++) {
          cloneAreas[tIdx].textContent = liveAreas[tIdx].value || '';
        }

        var bg = resolveCaptureBg();
        var bodyStyle = getComputedStyle(document.body);
        var wrapper = document.createElement('div');
        wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        wrapper.style.boxSizing = 'border-box';
        wrapper.style.width = w + 'px';
        wrapper.style.height = h + 'px';
        wrapper.style.margin = '0';
        wrapper.style.padding = '0';
        wrapper.style.background = bg;
        wrapper.style.color = bodyStyle.color || 'inherit';
        wrapper.style.fontFamily = bodyStyle.fontFamily || 'system-ui, sans-serif';
        wrapper.style.fontSize = bodyStyle.fontSize || '13px';
        wrapper.style.lineHeight = bodyStyle.lineHeight || '1.58';
        wrapper.style.fontVariantNumeric = 'tabular-nums';
        if (document.documentElement.getAttribute('data-ep-expanded') === 'true') {
          wrapper.setAttribute('data-ep-expanded', 'true');
        }
        wrapper.appendChild(clone);

        var cssParts = [];
        var styles = document.querySelectorAll('style');
        for (var stIdx = 0; stIdx < styles.length; stIdx++) {
          cssParts.push(styles[stIdx].textContent || '');
        }
        var inlineRootVars = [];
        var docStyle = document.documentElement.style;
        for (var vIdx = 0; vIdx < docStyle.length; vIdx++) {
          var prop = docStyle[vIdx];
          if (/^--ep-[a-z0-9-]+$/i.test(prop)) {
            inlineRootVars.push(prop + ':' + docStyle.getPropertyValue(prop) + ';');
          }
        }
        if (inlineRootVars.length) {
          cssParts.push(':root{' + inlineRootVars.join('') + '}');
        }

        var serialized = new XMLSerializer().serializeToString(wrapper);
        var svgMarkup =
          '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '">' +
          '<style type="text/css">' + wrapCdata(cssParts.join('\\n')) + '</style>' +
          '<foreignObject x="0" y="0" width="' + w + '" height="' + h + '">' +
          serialized +
          '</foreignObject>' +
          '</svg>';
        var svgUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgMarkup);
        var img = new Image();
        img.onload = function () {
          try {
            var outCanvas = document.createElement('canvas');
            outCanvas.width = Math.max(1, Math.round(w * scale));
            outCanvas.height = Math.max(1, Math.round(h * scale));
            var ctx = outCanvas.getContext('2d');
            if (!ctx) throw new Error('Canvas 2D unavailable');
            ctx.scale(scale, scale);
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            post({
              type: 'ep:png',
              requestId: requestId,
              dataUrl: outCanvas.toDataURL('image/png'),
              width: w,
              height: h
            });
          } catch (err) {
            post({ type: 'ep:png', requestId: requestId, error: String((err && err.message) || err) });
          }
        };
        img.onerror = function () {
          post({ type: 'ep:png', requestId: requestId, error: 'Failed to rasterize SVG snapshot' });
        };
        img.src = svgUri;
      } catch (err) {
        post({ type: 'ep:png', requestId: requestId, error: String((err && err.message) || err) });
      }
    }
    if (document.fonts && document.fonts.ready && typeof document.fonts.ready.then === 'function') {
      document.fonts.ready.then(run, run);
    } else {
      run();
    }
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
    if (IS_STANDALONE) return;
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

    function theme() {
      var scheme = cssVar('--ep-color-scheme', 'dark');
      return {
        isLight: scheme === 'light',
        bg: cssVar('--ep-bg', scheme === 'light' ? '#f1f1ee' : '#0e0f11'),
        surface: cssVar('--ep-surface', scheme === 'light' ? '#ffffff' : '#15171a'),
        well: cssVar('--ep-well', 'rgba(148, 163, 184, 0.06)'),
        text: cssVar('--ep-text', scheme === 'light' ? '#17181a' : '#eceef0'),
        textSecondary: cssVar('--ep-text-secondary', scheme === 'light' ? '#52565e' : '#9ea4ae'),
        textMuted: cssVar('--ep-text-muted', scheme === 'light' ? '#6e737d' : '#848b96'),
        border: cssVar('--ep-border', 'rgba(148, 163, 184, 0.22)'),
        accent: cssVar('--ep-accent', scheme === 'light' ? '#264b8a' : '#6b96e6'),
        info: cssVar('--ep-info', '#0ea5e9'),
        success: cssVar('--ep-success', '#10b981'),
        warning: cssVar('--ep-warning', '#f59e0b'),
        error: cssVar('--ep-error', '#ef4444'),
        font: cssVar('--ep-font', 'system-ui, -apple-system, sans-serif'),
        mono: cssVar('--ep-mono', 'ui-monospace, SFMono-Regular, Menlo, monospace')
      };
    }

    function setupCanvas(canvas, initialDraw) {
      var ctx = canvas && canvas.getContext ? canvas.getContext('2d') : null;
      var width = 360;
      var height = 220;
      var rafId = 0;
      var startTs = 0;
      var lastT = 0;
      var currentDraw = typeof initialDraw === 'function' ? initialDraw : null;

      function syncSize() {
        if (!canvas || !ctx) return { width: width, height: height };
        var rect = canvas.getBoundingClientRect();
        var nextW = Math.max(200, Math.round(rect.width || canvas.clientWidth || 360));
        var nextH = Math.max(120, Math.round(rect.height || canvas.clientHeight || 220));
        var dpr = Math.min(2, window.devicePixelRatio || 1);
        if (canvas.width !== Math.round(nextW * dpr) || canvas.height !== Math.round(nextH * dpr)) {
          canvas.width = Math.round(nextW * dpr);
          canvas.height = Math.round(nextH * dpr);
        }
        width = nextW;
        height = nextH;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        return { width: width, height: height };
      }

      function renderFrame(tSec) {
        if (!ctx || typeof currentDraw !== 'function') return;
        syncSize();
        lastT = typeof tSec === 'number' ? tSec : lastT;
        ctx.save();
        try {
          currentDraw(ctx, { width: width, height: height, t: lastT, theme: theme() });
        } finally {
          ctx.restore();
        }
      }

      if (canvas && typeof ResizeObserver !== 'undefined') {
        try {
          new ResizeObserver(function () { renderFrame(lastT); }).observe(canvas);
        } catch (_) {}
      }
      window.addEventListener('ep:themechange', function () {
        if (canvas && canvas.isConnected) renderFrame(lastT);
      });

      function startLoop(cb) {
        if (typeof cb === 'function') currentDraw = cb;
        if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
        startTs = 0;
        if (reducedMotion || typeof requestAnimationFrame !== 'function') {
          renderFrame(0);
          return function () {};
        }
        function step(ts) {
          if (!canvas || !canvas.isConnected) return;
          if (!startTs) startTs = ts;
          if (!document.hidden) renderFrame((ts - startTs) / 1000);
          rafId = requestAnimationFrame(step);
        }
        rafId = requestAnimationFrame(step);
        return function () {
          if (rafId && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
        };
      }

      if (currentDraw) renderFrame(0);

      return {
        ctx: ctx,
        syncSize: syncSize,
        render: renderFrame,
        startLoop: startLoop
      };
    }

    function animateSvgFlow(svgEl, opts) {
      opts = opts || {};
      var speed = typeof opts.speed === 'number' ? opts.speed : 0.36;
      var playing = !reducedMotion;
      var dots = [];
      var rafId = 0;
      var ns = 'http://www.w3.org/2000/svg';
      var defaultColor = theme().accent;
      if (svgEl && svgEl.querySelectorAll) {
        var paths = svgEl.querySelectorAll('path[data-ep-flow]');
        for (var i = 0; i < paths.length; i++) {
          var p = paths[i];
          var dot = document.createElementNS(ns, 'circle');
          dot.setAttribute('r', String(opts.radius || 3.2));
          dot.setAttribute('fill', p.getAttribute('data-ep-flow-color') || defaultColor);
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
      theme: theme,
      setupCanvas: setupCanvas,
      animateSvgFlow: animateSvgFlow
    });
  }
  window.easypaper = Object.freeze({
    expanded: ${isExpanded ? 'true' : 'false'},
    resize: function () { lastReported = 0; reportHeight(); },
    emitAction: function (action) {
      if (IS_STANDALONE || !action || typeof action !== 'object') return;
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
    if (!d || d.token !== TOKEN) return;
    if (d.type === 'ep:theme' && d.tokens) {
      var root = document.documentElement;
      Object.keys(d.tokens).forEach(function (k) {
        if (/^--ep-[a-z0-9-]+$/i.test(k)) root.style.setProperty(k, String(d.tokens[k]));
      });
      try { window.dispatchEvent(new Event('ep:themechange')); } catch (_) {}
    } else if (d.type === 'ep:capture-png' && d.requestId) {
      capturePng(String(d.requestId), d.scale);
    }
  });
  window.addEventListener('error', function (ev) {
    post({ type: 'ep:error', message: String((ev && ev.message) || 'Visual script error') });
  });
  window.addEventListener('unhandledrejection', function (ev) {
    var msg = ev && ev.reason ? (ev.reason.message || String(ev.reason)) : 'Visual error';
    post({ type: 'ep:error', message: String(msg) });
  });
  function syncRange(el) {
    if (!el || el.type !== 'range' || !el.style) return;
    var min = el.min !== '' && isFinite(Number(el.min)) ? Number(el.min) : 0;
    var max = el.max !== '' && isFinite(Number(el.max)) ? Number(el.max) : 100;
    var raw = Number(el.value);
    var val = isFinite(raw) ? raw : min;
    var pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    el.style.setProperty('--range-pct', pct + '%');
  }
  function syncAllRanges(scope) {
    if (!scope || !scope.querySelectorAll) return;
    var list = scope.querySelectorAll('input[type="range"]');
    for (var i = 0; i < list.length; i++) syncRange(list[i]);
  }
  function onRangeEvent(ev) {
    var t = ev && ev.target;
    if (t && t.tagName === 'INPUT' && t.type === 'range') syncRange(t);
  }
  document.addEventListener('input', onRangeEvent, true);
  document.addEventListener('change', onRangeEvent, true);
  post({ type: 'ep:ready' });
  function attachObserver() {
    var root = document.getElementById('__ep_root__');
    syncAllRanges(document);
    if (typeof ResizeObserver !== 'undefined' && root) {
      try {
        new ResizeObserver(reportHeight).observe(root);
      } catch (_) {}
    }
    if (typeof MutationObserver !== 'undefined' && root) {
      try {
        new MutationObserver(function () { syncAllRanges(root); }).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['value', 'min', 'max'] });
      } catch (_) {}
    }
    reportHeight();
    setTimeout(function () { syncAllRanges(document); reportHeight(); }, 80);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attachObserver, { once: true });
  } else {
    attachObserver();
  }
  window.addEventListener('load', function () {
    syncAllRanges(document);
    reportHeight();
    post({ type: 'ep:loaded' });
  });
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
  let hasMountedSrcdoc = false
  let allowNextLoad = false
  let expectingKillResetLoad = false
  let sawReadyForMount = false
  let consumedPreReadyLoad = false
  let hasBeenConnected = Boolean(iframe.isConnected)
  let pendingMountRaf = 0
  let rearmExpireTimer = 0
  let lastAgentDispatchAt = 0
  let mountSeq = 0
  let pngReqSeq = 0
  let mountHasMath = false
  let loadedForCurrentMount = false
  let disposed = false
  const pendingPngs = new Map()
  const loadedWaiters = new Set()

  const settleLoadedWaiters = (error = null) => {
    for (const waiter of Array.from(loadedWaiters)) {
      loadedWaiters.delete(waiter)
      clearTimeout(waiter.timer)
      if (error) waiter.reject(error)
      else waiter.resolve()
    }
  }

  const rejectPendingPngs = (reason = 'Sandbox frame reset or disposed') => {
    settleLoadedWaiters(new Error(reason))
    for (const [, pending] of pendingPngs) {
      clearTimeout(pending.timer)
      pending.reject(new Error(reason))
    }
    pendingPngs.clear()
  }

  const cancelPendingMount = () => {
    if (pendingMountRaf && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingMountRaf)
    }
    pendingMountRaf = 0
  }

  const clearRearmExpireTimer = () => {
    if (rearmExpireTimer) {
      clearTimeout(rearmExpireTimer)
      rearmExpireTimer = 0
    }
  }

  const showError = (msg) => {
    if (!errorBanner) return
    errorBanner.textContent = msg || component.fallbackText || t('chat:a2ui.sandboxError') || 'Visual failed to render.'
    errorBanner.classList.remove('hidden')
  }

  const mountSrcdoc = () => {
    if (disposed) return
    rejectPendingPngs('Sandbox frame reloaded')
    cancelPendingMount()
    clearRearmExpireTimer()
    if (iframe.isConnected) hasBeenConnected = true
    const seq = ++mountSeq
    const rawHtml = component.html || ''
    const { html: mathHtml, hasMath } = renderSandboxHtmlMath(rawHtml)
    mountHasMath = hasMath
    loadedForCurrentMount = false

    const applySrcdoc = (finalHtml, extraCss = '') => {
      if (disposed || seq !== mountSeq) return
      clearRearmExpireTimer()
      if (iframe.isConnected) hasBeenConnected = true
      channelToken = generateChannelToken()
      hasMountedSrcdoc = true
      allowNextLoad = true
      expectingKillResetLoad = false
      sawReadyForMount = false
      consumedPreReadyLoad = false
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

  // Defer initial srcdoc assignment until the iframe is connected to the live DOM so WebKit/Chromium
  // never discard or stall an off-DOM srcdoc initialization.
  const scheduleInitialMount = (remainingFrames = 120) => {
    if (disposed || pendingMountRaf) return
    if (iframe.isConnected) {
      hasBeenConnected = true
      mountSrcdoc()
      return
    }
    if (remainingFrames <= 0) return
    pendingMountRaf = requestAnimationFrame(() => {
      pendingMountRaf = 0
      if (disposed) return
      if (iframe.isConnected) {
        hasBeenConnected = true
        mountSrcdoc()
        return
      }
      scheduleInitialMount(remainingFrames - 1)
    })
  }

  // Kill-switch against unexpected iframe self-navigation (any load not initiated by mountSrcdoc)
  const onLoad = () => {
    if (disposed || !hasMountedSrcdoc) return
    if (expectingKillResetLoad) {
      expectingKillResetLoad = false
      return
    }
    if (allowNextLoad) {
      allowNextLoad = false
      clearRearmExpireTimer()
      if (!sawReadyForMount) {
        consumedPreReadyLoad = true
      }
      return
    }
    channelToken = generateChannelToken()
    expectingKillResetLoad = true
    allowNextLoad = false
    sawReadyForMount = false
    consumedPreReadyLoad = false
    clearRearmExpireTimer()
    iframe.srcdoc = ''
    showError()
  }
  iframe.addEventListener('load', onLoad)

  const onMessage = (event) => {
    if (disposed) return
    if (!iframe.isConnected) {
      if (hasBeenConnected) cleanup()
      return
    }
    hasBeenConnected = true
    if (!isValidSandboxMessage(event, iframe.contentWindow, channelToken)) return
    const msg = event.data
    if (msg.type === 'ep:ready') {
      if (!sawReadyForMount) {
        sawReadyForMount = true
        if (consumedPreReadyLoad) {
          // A stale pre-srcdoc about:blank load fired after applySrcdoc but before our srcdoc ran;
          // re-arm one load allowance for the real srcdoc load completing next.
          consumedPreReadyLoad = false
          allowNextLoad = true
        }
      }
      return
    }
    if (msg.type === 'ep:loaded') {
      loadedForCurrentMount = true
      settleLoadedWaiters()
      if (allowNextLoad) {
        const expectedSeq = mountSeq
        clearRearmExpireTimer()
        rearmExpireTimer = setTimeout(() => {
          rearmExpireTimer = 0
          if (!disposed && expectedSeq === mountSeq) allowNextLoad = false
        }, 50)
      }
      return
    }
    if (msg.type === 'ep:resize') {
      if (typeof onResize === 'function') onResize(msg.height)
    } else if (msg.type === 'ep:png' && msg.requestId) {
      const pending = pendingPngs.get(msg.requestId)
      if (!pending) return
      pendingPngs.delete(msg.requestId)
      clearTimeout(pending.timer)
      if (typeof msg.dataUrl === 'string' && msg.dataUrl.startsWith('data:image/png;base64,')) {
        pending.resolve(msg.dataUrl)
      } else {
        pending.reject(new Error(msg.error || 'Invalid PNG data URL'))
      }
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
      if (disposed) return
      if (!iframe.isConnected) {
        if (hasBeenConnected) cleanup()
        return
      }
      hasBeenConnected = true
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

  const capturePng = ({ scale = 2, timeoutMs = 12000 } = {}) => {
    if (disposed || !iframe.contentWindow) {
      return Promise.reject(new Error('Sandbox frame is not available'))
    }
    const totalTimeout = Math.max(50, Number(timeoutMs) || 12000)
    const deadline = Date.now() + totalTimeout
    const sendCapture = () => {
      if (disposed || !iframe.contentWindow) {
        return Promise.reject(new Error('Sandbox frame is not available'))
      }
      const requestId = `ep_png_${++pngReqSeq}_${Date.now()}`
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          if (pendingPngs.delete(requestId)) {
            reject(new Error('Timed out waiting for PNG capture'))
          }
        }, Math.max(50, deadline - Date.now()))
        pendingPngs.set(requestId, { resolve, reject, timer })
        try {
          iframe.contentWindow.postMessage(
            { token: channelToken, type: 'ep:capture-png', requestId, scale },
            '*',
          )
        } catch (err) {
          pendingPngs.delete(requestId)
          clearTimeout(timer)
          reject(err)
        }
      })
    }
    if (mountHasMath && !loadedForCurrentMount) {
      return new Promise((resolve, reject) => {
        const waitMs = Math.max(50, Math.min(2000, totalTimeout))
        const waiter = {
          timer: null,
          resolve: () => {
            sendCapture().then(resolve, reject)
          },
          reject,
        }
        waiter.timer = setTimeout(() => {
          if (loadedWaiters.delete(waiter)) {
            sendCapture().then(resolve, reject)
          }
        }, waitMs)
        loadedWaiters.add(waiter)
      })
    }
    return sendCapture()
  }

  const cleanup = () => {
    if (disposed) return
    disposed = true
    rejectPendingPngs('Sandbox frame disposed')
    cancelPendingMount()
    clearRearmExpireTimer()
    iframe.removeEventListener('load', onLoad)
    window.removeEventListener('message', onMessage)
    if (themeObserver) {
      themeObserver.disconnect()
      themeObserver = null
    }
  }

  window.addEventListener('message', onMessage)
  if (iframe.isConnected || typeof requestAnimationFrame !== 'function') {
    mountSrcdoc()
  } else {
    scheduleInitialMount()
  }
  return { reset: mountSrcdoc, capturePng, cleanup }
}

// `maxHeight` lets inline frames (e.g. Brief) grow without vertical clipping, while Expand still opens a full-viewport lightbox.
export function createSandboxVisualElement(component, {
  onAction,
  bridgeContext = {},
  maxHeight,
  artifactId = '',
  surfacePayload = null,
  onOpenArtifact = null,
  onExportPng = null,
  onExportHtml = null,
  showExportControls = true,
  t: rawT,
} = {}) {
  const t = typeof rawT === 'function' ? rawT : () => ''
  const resolveLabel = (val, key, fallback) => {
    const bare = key.includes(':') ? key.split(':').slice(1).join(':') : key
    return val && val !== key && val !== bare ? val : fallback
  }
  const resolvedArtifactId = String(artifactId || surfacePayload?.artifactId || '').trim()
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

  const buildExportSurface = () => {
    if (showExportControls && surfacePayload && typeof surfacePayload === 'object' && Array.isArray(surfacePayload.components)) {
      return surfacePayload
    }
    const compId = component.id || 'root'
    return {
      version: '1.0',
      surfaceId: compId,
      rootId: compId,
      dataModel: {},
      components: [{ ...component, id: compId, type: 'SandboxVisual' }],
    }
  }

  const appendExportButtons = (targetControls) => {
    const makeExportBtn = (label, onClick) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'a2ui-sandbox-export-btn'
      btn.textContent = label
      btn.addEventListener('click', async () => {
        if (btn.disabled) return
        btn.disabled = true
        try {
          await onClick()
        } catch (err) {
          console.error('Artifact export action failed:', err)
        } finally {
          btn.disabled = false
        }
      })
      return btn
    }

    targetControls.append(
      makeExportBtn(resolveLabel(t('chat:artifacts.exportPng'), 'chat:artifacts.exportPng', 'PNG'), async () => {
        if (typeof onExportPng === 'function') {
          await onExportPng({ surface: buildExportSurface(), title: displayTitle, rootEl: wrap })
        } else {
          const { exportArtifactPng } = await import('./artifactExport.js')
          await exportArtifactPng({ surface: buildExportSurface(), title: displayTitle, rootEl: wrap })
        }
      }),
      makeExportBtn(resolveLabel(t('chat:artifacts.exportHtml'), 'chat:artifacts.exportHtml', 'HTML'), async () => {
        if (typeof onExportHtml === 'function') {
          await onExportHtml({ surface: buildExportSurface(), title: displayTitle, rootEl: wrap })
        } else {
          const { exportArtifactHtml } = await import('./artifactExport.js')
          await exportArtifactHtml({ surface: buildExportSurface(), title: displayTitle, rootEl: wrap })
        }
      }),
    )

    if (resolvedArtifactId && onOpenArtifact !== false) {
      targetControls.append(
        makeExportBtn(resolveLabel(t('chat:artifacts.openInVault'), 'chat:artifacts.openInVault', 'Artifacts'), () => {
          if (typeof onOpenArtifact === 'function') {
            return onOpenArtifact(resolvedArtifactId)
          }
          if (typeof window !== 'undefined' && window.location) {
            window.location.hash = `#chats?artifact=${encodeURIComponent(resolvedArtifactId)}`
          }
          return undefined
        }),
      )
    }
  }

  const hasInteractiveScript = Boolean(String(component.js || '').trim())
  const controls = document.createElement('div')
  controls.className = 'a2ui-sandbox-controls'
  if (showExportControls) {
    appendExportButtons(controls)
  }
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
  iframe.setAttribute('loading', 'eager')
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
    appendExportButtons(modalControls)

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
  wrap._a2uiCapturePng = (opts) => (activeModal?.controller || inlineController).capturePng(opts)
  wrap._a2uiCleanup = cleanup
  return wrap
}
