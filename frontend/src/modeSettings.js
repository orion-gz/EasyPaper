const MODE_DEFAULTS = {
  research: {
    theme: 'dark',
    accentColor: '#2563eb',
    targetLang: 'ko',
    style: 'academic',
    translationMode: 'auto',
    easyEnglishMode: 'manual',
    ignoreMath: false,
    ignoreTable: true,
    ignoreRefs: false,
    keywordMode: 'manual',
    summaryMode: 'manual',
    figureExplanationMode: 'manual',
    disableInsights: false,
    disableCitationOverlay: false,
    disableFigureOverlay: false,
    figureOverlayTrigger: 'hover',
    figureAutoExplain: false,
    referenceAutoAnalysis: false,
    disablePrimer: false,
    disableSuggestedQuestions: false,
    disableInteractiveChatWidgets: false,
    disableSandboxChatVisuals: false,
    focusModeEnabled: false,
    focusBlurStrength: 6,
    focusDimOpacity: 20,
    focusScale: 104,
    focusHideOverlays: false,
  },
  general: {
    theme: 'dark',
    accentColor: '#2563eb',
    targetLang: 'ko',
    style: 'natural',
    translationMode: 'scroll',
    easyEnglishMode: 'manual',
    ignoreMath: false,
    ignoreTable: false,
    ignoreRefs: false,
    keywordMode: 'manual',
    summaryMode: 'manual',
    figureExplanationMode: 'manual',
    disableInsights: false,
    disableCitationOverlay: true,
    disableFigureOverlay: false,
    figureOverlayTrigger: 'hover',
    figureAutoExplain: false,
    referenceAutoAnalysis: false,
    disablePrimer: true,
    disableSuggestedQuestions: false,
    disableInteractiveChatWidgets: false,
    disableSandboxChatVisuals: false,
    focusModeEnabled: false,
    focusBlurStrength: 6,
    focusDimOpacity: 20,
    focusScale: 104,
    focusHideOverlays: false,
  },
}

const LEGACY_KEYS = {
  theme: 'theme',
  accentColor: 'easypaper_accent_color',
  targetLang: 'easypaper_target_lang',
  style: 'easypaper_style',
  translationMode: 'easypaper_translation_mode',
  ignoreMath: 'easypaper_ignore_math',
  ignoreTable: 'easypaper_ignore_table',
  ignoreRefs: 'easypaper_ignore_refs',
  keywordMode: 'easypaper_keyword_mode',
  summaryMode: 'easypaper_summary_mode',
  disableInsights: 'easypaper_disable_insights',
  disableCitationOverlay: 'easypaper_disable_citation_overlay',
  disableFigureOverlay: 'easypaper_disable_figure_overlay',
  disablePrimer: 'easypaper_disable_primer',
  disableSuggestedQuestions: 'easypaper_disable_suggested_questions',
}

const SHARED_LEGACY_PREFERENCES = new Set(['theme', 'accentColor', 'targetLang'])

const BOOLEAN_SETTINGS = new Set([
  'ignoreMath', 'ignoreTable', 'ignoreRefs', 'disableInsights',
  'disableCitationOverlay', 'disableFigureOverlay', 'disablePrimer', 'disableSuggestedQuestions',
  'disableInteractiveChatWidgets', 'disableSandboxChatVisuals',
  'focusModeEnabled', 'focusHideOverlays', 'figureAutoExplain', 'referenceAutoAnalysis',
])
const NUMBER_SETTINGS = {
  focusBlurStrength: { min: 0, max: 16, step: 1 },
  focusDimOpacity: { min: 0, max: 60, step: 5 },
  focusScale: { min: 100, max: 150, step: 1 },
}

const LEGACY_LANGUAGE_VALUES = {
  '한국어': 'ko', '영어': 'en', '일본어': 'ja', '중국어': 'zh-Hans',
}

export function migrateTargetLanguage(value) {
  return LEGACY_LANGUAGE_VALUES[value] || value
}


export function normalizeSettingsMode(mode) {
  return mode === 'general' ? 'general' : 'research'
}

export function modeSettingStorageKey(name, mode) {
  const normalizedMode = normalizeSettingsMode(mode)
  const snakeName = name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)
  return `easypaper_${snakeName}_${normalizedMode}`
}

export function getModeSetting(name, mode, storage = localStorage) {
  const normalizedMode = normalizeSettingsMode(mode)
  const fallback = MODE_DEFAULTS[normalizedMode][name]
  if (fallback === undefined) throw new Error(`Unknown mode setting: ${name}`)

  let raw = storage.getItem(modeSettingStorageKey(name, normalizedMode))
  // 기존 전역 설정은 연구 모드의 값으로 승계한다. 테마와 번역 대상 언어는
  // 사용자의 기본 선호도라 일반 문서도 첫 사용 시 기존 값을 승계한다.
  if (raw === null && (normalizedMode === 'research' || SHARED_LEGACY_PREFERENCES.has(name))) {
    raw = LEGACY_KEYS[name] ? storage.getItem(LEGACY_KEYS[name]) : null
  }
  if (raw === null) return fallback
  if (name === 'figureOverlayTrigger') return raw === 'click' ? 'click' : 'hover'
  if (name === 'easyEnglishMode' || name === 'figureExplanationMode') return raw === 'auto' ? 'auto' : 'manual'
  if (name === "targetLang") {
    const migrated = migrateTargetLanguage(raw)
    if (migrated !== raw) storage.setItem(modeSettingStorageKey(name, normalizedMode), migrated)
    return migrated
  }
  if (BOOLEAN_SETTINGS.has(name)) return raw === 'true'
  if (NUMBER_SETTINGS[name]) {
    const { min, max, step } = NUMBER_SETTINGS[name]
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return fallback
    return Math.min(max, Math.max(min, Math.round(parsed / step) * step))
  }
  return raw
}

export function setModeSetting(name, mode, value, storage = localStorage) {
  const key = modeSettingStorageKey(name, mode)
  storage.setItem(key, String(value))
  return value
}

export function getModeDefaults(mode) {
  return { ...MODE_DEFAULTS[normalizeSettingsMode(mode)] }
}
