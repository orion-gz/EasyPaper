import { PRESETS } from './presets.js'
import { getModeSetting } from '../modeSettings.js'
export { PRESETS } from './presets.js'
export const THEME_STORAGE_KEY = 'easypaper_custom_themes_v1'
const regions = ['sidebar', 'topbar', 'card', 'viewer', 'translation', 'chat']
export const COLOR_GROUPS = {
  background: ['bg-base', 'bg-surface', 'bg-elevated', 'bg-panel', 'bg-hover'],
  text: ['text-primary', 'text-secondary', 'text-tertiary', 'text-muted', 'link'],
  border: ['border', 'border-strong', 'focus-ring', 'selection-bg', 'selection-text'],
  accent: ['accent-mid', 'accent-from', 'accent-to', 'on-accent', 'control-accent-soft', 'control-accent-text'],
  status: ['success', 'warning', 'error', 'info'],
  ...Object.fromEntries(regions.map(region => [region, [`${region}-bg`, `${region}-text`, `${region}-border`, `${region}-selected`]])),
}
export const EDITABLE_TOKENS = Object.values(COLOR_GROUPS).flat()
const allowed = new Set(EDITABLE_TOKENS)
export const isColor = value => typeof value === 'string' && /^#[\da-f]{6}([\da-f]{2})?$/i.test(value)
const rgba = (hex, alpha) => hex.slice(0, 7) + Math.round(alpha * 255).toString(16).padStart(2, '0')
function mix(a, b, weight) {
  return '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - weight) + parseInt(b.slice(i, i + 2), 16) * weight).toString(16).padStart(2, '0')).join('')
}
export function contrast(a, b, backdrop = '#ffffff') {
  const composite = (front, back) => mix(back, front, front.length === 9 ? parseInt(front.slice(7), 16) / 255 : 1)
  b = composite(b, backdrop)
  a = composite(a, b)
  const luminance = color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0)
  const x = luminance(a), y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
function hexToRgb(hex) {
  const n = parseInt(hex.slice(1, 7), 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}
function rgbToHex(r, g, b) {
  const clamp = v => Math.max(0, Math.min(255, Math.round(v)))
  return '#' + [r, g, b].map(v => clamp(v).toString(16).padStart(2, '0')).join('')
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  let h = 0, s = 0
  const l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0)
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h /= 6
  }
  return { h, s, l }
}
function hslToRgb(h, s, l) {
  if (s === 0) return { r: l * 255, g: l * 255, b: l * 255 }
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return {
    r: hue2rgb(p, q, h + 1 / 3) * 255,
    g: hue2rgb(p, q, h) * 255,
    b: hue2rgb(p, q, h - 1 / 3) * 255,
  }
}
// 기준 색상의 명도(lightness)만 delta만큼 옮긴 색상 반환 (그라데이션/텍스트 톤 파생용)
function shadeHex(hex, lightnessDelta) {
  const { r, g, b } = hexToRgb(hex)
  const hsl = rgbToHsl(r, g, b)
  hsl.l = Math.max(0.08, Math.min(0.92, hsl.l + lightnessDelta))
  const rgb = hslToRgb(hsl.h, hsl.s, hsl.l)
  return rgbToHex(rgb.r, rgb.g, rgb.b)
}

function compositeHex(front, back) {
  return mix(back.slice(0, 7), front.slice(0, 7), front.length === 9 ? parseInt(front.slice(7), 16) / 255 : 1)
}
function ensureContrast(initialHex, backgrounds, minRatio, targetHex, extremePole) {
  const start = initialHex.slice(0, 7), goal = targetHex.slice(0, 7)
  if (backgrounds.every(bg => contrast(start, bg) >= minRatio)) return start
  for (let step = 1; step <= 40; step++) {
    const candidate = mix(start, goal, step / 40)
    if (backgrounds.every(bg => contrast(candidate, bg) >= minRatio)) return candidate
  }
  if (extremePole) {
    const pole = extremePole.slice(0, 7)
    for (let step = 1; step <= 40; step++) {
      const candidate = mix(goal, pole, step / 40)
      if (backgrounds.every(bg => contrast(candidate, bg) >= minRatio)) return candidate
    }
    return pole
  }
  return goal
}
function cleanOverrides(value, strict = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { if (strict) throw new Error('invalidTheme'); return {} }
  const result = {}
  for (const [key, color] of Object.entries(value)) {
    if (!allowed.has(key) || !isColor(color)) { if (strict) throw new Error('invalidTheme'); continue }
    result[key] = color.toLowerCase()
  }
  return result
}
export function resolveTheme(id, state, draft) {
  const custom = draft || state?.themes?.find(theme => theme.id === id)
  const preset = PRESETS.find(theme => theme.id === (custom?.basePresetId || id)) || PRESETS.find(theme => theme.id === `easypaper-${custom?.scheme === 'light' ? 'light' : 'dark'}`)
  const { base, surface, elevated, text, secondary, accent } = preset.colors
  const light = preset.scheme === 'light'
  const o = cleanOverrides(custom?.overrides)
  const legacy = preset.id.startsWith('easypaper-')
  const legacyBase = legacy ? (light ? {
    'bg-surface': '#ffffff', 'bg-elevated': '#f6f6f3', 'bg-panel': '#ffffff', 'bg-hover': '#eaeae4',
    border: '#17181a14', 'border-strong': '#17181a24', 'text-tertiary': '#6e737d', 'text-muted': '#6e737d',
    success: '#15803d', error: '#dc2626', warning: '#b45309', info: '#264b8a',
  } : {
    'bg-surface': '#15171a', 'bg-elevated': '#1d2025', 'bg-panel': '#191c20', 'bg-hover': '#252930',
    border: '#eceef014', 'border-strong': '#eceef024', 'text-tertiary': '#808792', 'text-muted': '#848b96',
    success: '#4cc38a', error: '#e55353', warning: '#e5a93c', info: '#6b96e6',
  }) : {}
  const tokens = {
    'bg-base': base, 'bg-surface': surface, 'bg-elevated': elevated, 'bg-panel': surface,
    'bg-hover': mix(elevated, text, 0.08), 'text-primary': text, 'text-secondary': secondary,
    'text-tertiary': secondary, 'text-muted': secondary, border: rgba(text, 0.12), 'border-strong': rgba(text, 0.24),
    'accent-mid': accent, success: preset.colors.success || '#10b981', warning: preset.colors.warning || '#f59e0b',
    error: preset.colors.error || '#ef4444', info: preset.colors.info || (light ? '#0969da' : '#75beff'), ...legacyBase, ...o,
  }
  const a = tokens['accent-mid'], fg = tokens['text-primary']
  // A custom accent regenerates selection colors unless explicitly overridden.
  const selection = !o['accent-mid'] && preset.colors.selection
  Object.assign(tokens, {
    'accent-from': legacy ? shadeHex(a, -0.16) : mix(a, '#000000', 0.2), 'accent-to': legacy ? shadeHex(a, 0.18) : mix(a, '#ffffff', 0.25),
    'accent-glow': rgba(a, 0.14), 'control-accent': a, 'control-accent-soft': selection || rgba(a, light ? 0.1 : 0.14),
    'control-accent-text': legacy ? shadeHex(a, light ? -0.14 : 0.14) : mix(a, light ? '#000000' : '#ffffff', 0.25),
    'on-accent': contrast(a, '#ffffff') >= contrast(a, '#000000') ? '#ffffff' : '#000000',
    'border-glow': rgba(a, 0.16), 'focus-ring': a, 'selection-bg': selection || (legacy ? rgba(a, light ? 0.18 : 0.28) : a),
    'selection-text': (selection || legacy) ? fg : (contrast(a, '#ffffff') >= contrast(a, '#000000') ? '#ffffff' : '#000000'), link: a,
    ...o,
  })
  const inherited = {}
  for (const region of regions) {
    inherited[`${region}-bg`] = tokens[region === 'viewer' ? 'bg-base' : region === 'card' ? 'bg-elevated' : 'bg-panel']
    inherited[`${region}-text`] = fg
    inherited[`${region}-border`] = tokens.border
    inherited[`${region}-selected`] = tokens['control-accent-soft']
  }
  Object.assign(tokens, inherited)
  if (legacy) {
    Object.assign(tokens, light ? {
      'sidebar-bg': o['bg-base'] || '#f1f1ee',
      'topbar-bg': o['bg-base'] || '#f1f1ee',
      'sidebar-selected': o['bg-surface'] || '#ffffff',
      'topbar-selected': o['bg-surface'] || '#ffffff',
      'card-bg': o['bg-elevated'] || '#f6f6f3',
      'viewer-bg': o['bg-base'] || '#f1f1ee',
      'translation-bg': o['bg-surface'] || '#ffffff',
      'chat-bg': o['bg-surface'] || '#ffffff',
      'chat-selected': o['bg-elevated'] || '#f1f1ee',
    } : {
      'sidebar-bg': o['bg-base'] || '#0e0f11',
      'topbar-bg': o['bg-base'] || '#0e0f11',
      'sidebar-selected': o['bg-elevated'] || '#1d2025',
      'topbar-selected': o['bg-elevated'] || '#1d2025',
      'card-bg': o['bg-elevated'] || '#1b1e23',
      'viewer-bg': o['bg-base'] || '#0e0f11',
      'translation-bg': o['bg-surface'] || '#15171a',
      'chat-bg': o['bg-surface'] || '#15171a',
      'chat-selected': o['bg-elevated'] || '#1d2025',
    })
  }
  // Region colors that the user picked. The layouts paint some regions in their own way, but not over these (themes.css).
  // An imported theme lists every region color, so the ones that a theme gets by itself do not count.
  const unpicked = [inherited, tokens, custom ? resolveTheme(preset.id).tokens : tokens]
  const picked = Object.keys(inherited).filter(key => o[key] && unpicked.every(colors => colors[key] !== o[key]))
  Object.assign(tokens, o)
  const baseSolid = tokens['bg-base'].slice(0, 7)
  const panelSolid = compositeHex(tokens['bg-panel'], baseSolid)
  const surfaceSolid = compositeHex(tokens['bg-surface'], panelSolid)
  const elevatedSolid = compositeHex(tokens['bg-elevated'], panelSolid)
  const readableSurfaces = [panelSolid, surfaceSolid, elevatedSolid]
  const fgSolid = fg.slice(0, 7)
  const contrastPole = light ? '#0f172a' : '#f8fafc'
  Object.assign(tokens, {
    'bg-primary': tokens['bg-base'], danger: tokens.error,
    'border-control': ensureContrast(compositeHex(tokens['border-strong'], elevatedSolid), readableSurfaces, 3.1, fgSolid, contrastPole),
    'control-accent-border': ensureContrast(a, readableSurfaces, 3.1, fgSolid, contrastPole),
    'text-subtle-readable': ensureContrast(tokens['text-secondary'], readableSurfaces, 4.6, fgSolid, contrastPole),
    'danger-text': ensureContrast(tokens.error, readableSurfaces, 4.6, light ? '#450a0a' : '#fee2e2', contrastPole),
    'bg-topbar': tokens['topbar-bg'], 'bg-card': tokens['card-bg'], 'bg-card-hover': tokens['bg-hover'],
    'bg-trans-label': rgba(fg, 0.02), 'bg-page-pair': tokens['viewer-bg'], 'bg-page-pair-hover': tokens['bg-hover'],
    'bg-dropzone': tokens['bg-surface'], 'bg-page-block': tokens['translation-bg'],
  })
  return { id, name: custom?.name || preset.name, scheme: preset.scheme, tokens, picked }
}
export const THEME_TOKEN_NAMES = Object.keys(resolveTheme('easypaper-dark').tokens)
export function applyTheme(target, theme) {
  for (const name of THEME_TOKEN_NAMES) target.style.removeProperty(`--${name}`)
  for (const [name, color] of Object.entries(theme.tokens)) target.style.setProperty(`--${name}`, color)
  target.style.colorScheme = theme.scheme
  target.classList.toggle('light-theme', theme.scheme === 'light')
  target.dataset.themeId = theme.id
  target.dataset.themePicked = (theme.picked || []).join(' ')
  if (target === target.ownerDocument.body) {
    const root = target.ownerDocument.documentElement
    for (const name of THEME_TOKEN_NAMES) root.style.removeProperty(`--${name}`)
    root.style.setProperty('--bg-base', theme.tokens['bg-base'])
    root.style.colorScheme = theme.scheme
    target.ownerDocument.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme.tokens['bg-base'])
  }
}
export function createThemeState(storage) {
  const state = { version: 1, selections: {}, themes: [] }
  for (const mode of ['research', 'general']) {
    state.selections[mode] = {}
    const accent = getModeSetting('accentColor', mode, storage)
    for (const scheme of ['light', 'dark']) {
      const presetId = `easypaper-${scheme}`
      const id = isColor(accent) && accent.toLowerCase() !== '#2563eb' ? `legacy-${mode}-${scheme}` : presetId
      if (id !== presetId) state.themes.push({ id, name: `EasyPaper ${mode} ${scheme}`, scheme, basePresetId: presetId, overrides: { 'accent-mid': accent } })
      state.selections[mode][scheme] = id
    }
  }
  return state
}
export function loadThemes(storage = localStorage) {
  let raw
  try { raw = JSON.parse(storage.getItem(THEME_STORAGE_KEY)) } catch { /* recover below */ }
  if (!raw || raw.version !== 1 || !Array.isArray(raw.themes)) return createThemeState(storage)
  const themes = [], ids = new Set(PRESETS.map(p => p.id))
  for (const theme of raw.themes) {
    if (!theme || typeof theme.id !== 'string' || ids.has(theme.id) || !theme.id || typeof theme.name !== 'string' || !theme.name.trim()) continue
    if (!PRESETS.some(p => p.id === theme.basePresetId && p.scheme === theme.scheme)) continue
    ids.add(theme.id)
    themes.push({ id: theme.id, name: theme.name.slice(0, 80), scheme: theme.scheme, basePresetId: theme.basePresetId, overrides: cleanOverrides(theme.overrides) })
  }
  const selections = {}
  for (const mode of ['research', 'general']) {
    selections[mode] = {}
    for (const scheme of ['light', 'dark']) {
      const id = raw.selections?.[mode]?.[scheme]
      selections[mode][scheme] = [...PRESETS, ...themes].some(t => t.id === id && t.scheme === scheme) ? id : `easypaper-${scheme}`
    }
  }
  return { version: 1, selections, themes }
}
export function saveThemes(state, storage = localStorage) { storage.setItem(THEME_STORAGE_KEY, JSON.stringify(state)) }
export function selectedTheme(mode, scheme, state) { return resolveTheme(state.selections[mode]?.[scheme] || `easypaper-${scheme}`, state) }
export function deleteTheme(state, id) {
  const next = structuredClone(state)
  next.themes = next.themes.filter(theme => theme.id !== id)
  for (const selection of Object.values(next.selections)) for (const scheme of ['light', 'dark']) if (selection[scheme] === id) selection[scheme] = `easypaper-${scheme}`
  return next
}
export function exportTheme(theme) {
  return JSON.stringify({ version: 1, name: theme.name, scheme: theme.scheme, colors: Object.fromEntries(EDITABLE_TOKENS.map(key => [key, theme.tokens[key]])) }, null, 2)
}
export function importTheme(text, id = globalThis.crypto.randomUUID()) {
  if (text.length > 100000) throw new Error('invalidTheme')
  let value
  try { value = JSON.parse(text) } catch { throw new Error('invalidTheme') }
  if (!value || value.version !== 1 || !['light', 'dark'].includes(value.scheme) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 80) throw new Error('invalidTheme')
  const overrides = cleanOverrides(value.colors, true)
  if (EDITABLE_TOKENS.some(key => !overrides[key])) throw new Error('invalidTheme')
  return { id, name: value.name.trim(), scheme: value.scheme, basePresetId: `easypaper-${value.scheme}`, overrides }
}
