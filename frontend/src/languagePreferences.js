export const DOCUMENT_LANGUAGE_CODES = Object.freeze([
  'ko', 'en', 'ja', 'zh-Hans', 'zh-Hant',
  'es', 'fr', 'de', 'pt-BR', 'pt-PT',
  'it', 'nl', 'ru', 'uk', 'pl', 'cs',
  'sk', 'bg', 'hr', 'sr', 'sl', 'sv',
  'da', 'no', 'fi', 'et', 'lv', 'lt',
  'el', 'tr', 'ar', 'he', 'hi', 'bn',
  'id', 'vi', 'th', 'sw',
])

const TRADITIONAL_CHINESE_SUBTAGS = new Set(['hant', 'tw', 'hk', 'mo'])
const PRIMARY_LANGUAGE_ALIASES = Object.freeze({
  nb: 'no',
  nn: 'no',
  iw: 'he',
  in: 'id',
})

export function browserTargetLanguage(languages, supportedCodes = DOCUMENT_LANGUAGE_CODES) {
  const candidates = languages !== undefined
    ? languages
    : (typeof navigator === 'undefined'
      ? []
      : (navigator.languages?.length ? navigator.languages : (navigator.language ? [navigator.language] : [])))
  const codes = Array.isArray(supportedCodes) && supportedCodes.length
    ? supportedCodes
    : DOCUMENT_LANGUAGE_CODES
  const canonicalByLower = new Map(codes.map(code => [String(code).toLowerCase(), code]))

  for (const raw of candidates || []) {
    const cleaned = String(raw || '').trim().replace(/_/g, '-')
    if (!cleaned) continue
    const parts = cleaned.split('-').filter(Boolean)
    if (!parts.length) continue

    const lowerFull = parts.join('-').toLowerCase()
    if (canonicalByLower.has(lowerFull)) return canonicalByLower.get(lowerFull)

    const primary = PRIMARY_LANGUAGE_ALIASES[parts[0].toLowerCase()] || parts[0].toLowerCase()
    const restLower = parts.slice(1).map(part => part.toLowerCase())

    if (primary === 'zh') {
      const isTraditional = restLower.some(subtag => TRADITIONAL_CHINESE_SUBTAGS.has(subtag))
      const preferred = isTraditional ? 'zh-hant' : 'zh-hans'
      const alternate = isTraditional ? 'zh-hans' : 'zh-hant'
      if (canonicalByLower.has(preferred)) return canonicalByLower.get(preferred)
      if (canonicalByLower.has(alternate)) return canonicalByLower.get(alternate)
      continue
    }

    if (primary === 'pt') {
      const isBrazil = restLower.includes('br')
      const preferred = isBrazil ? 'pt-br' : 'pt-pt'
      const alternate = isBrazil ? 'pt-pt' : 'pt-br'
      if (canonicalByLower.has(preferred)) return canonicalByLower.get(preferred)
      if (canonicalByLower.has(alternate)) return canonicalByLower.get(alternate)
      continue
    }

    if (parts.length >= 2) {
      const primaryRegion = `${primary}-${restLower[restLower.length - 1]}`
      if (canonicalByLower.has(primaryRegion)) return canonicalByLower.get(primaryRegion)
    }

    if (canonicalByLower.has(primary)) return canonicalByLower.get(primary)
  }

  return canonicalByLower.get('en') || 'en'
}

export function resolveEffectiveReadingMode({
  docEffectiveReadingMode,
  readingModeOverride,
  defaultReadingMode = 'bilingual',
  resolvedSourceLanguage,
  targetLanguage,
} = {}) {
  if (readingModeOverride === 'source_only' || readingModeOverride === 'bilingual') {
    return readingModeOverride
  }
  if (defaultReadingMode === 'source_only') {
    return 'source_only'
  }
  const src = typeof resolvedSourceLanguage === 'string' ? resolvedSourceLanguage.trim().toLowerCase() : ''
  const tgt = typeof targetLanguage === 'string' ? targetLanguage.trim().toLowerCase() : ''
  if (src && tgt && src !== 'auto' && src !== 'und' && src !== 'mul' && src === tgt) {
    return 'source_only'
  }
  if (docEffectiveReadingMode === 'source_only' || docEffectiveReadingMode === 'bilingual') {
    return docEffectiveReadingMode
  }
  return 'bilingual'
}

export async function saveUserLanguagePreferences(
  { uiLocale, sourceLanguage, targetLanguage, defaultReadingMode },
  { saveSettings, storage, setTarget },
) {
  storage.setItem('easypaper_default_source_language', sourceLanguage)
  if (defaultReadingMode !== undefined) {
    storage.setItem('easypaper_default_reading_mode', defaultReadingMode)
  }
  setTarget?.(targetLanguage)
  const payload = {
    ui_locale: uiLocale,
    default_source_language: sourceLanguage,
    target_language: targetLanguage,
  }
  if (defaultReadingMode !== undefined) {
    payload.default_reading_mode = defaultReadingMode
  }
  return saveSettings(payload)
}

export async function saveDocumentLanguageOverride(
  docId,
  { sourceLanguage, targetLanguage, readingMode },
  patchDocument,
) {
  if (!docId) throw new Error('A document must be open to save its language override.')
  const payload = {}
  if (sourceLanguage !== undefined) payload.source_language = sourceLanguage
  if (targetLanguage !== undefined) payload.preferred_target_language = targetLanguage
  if (readingMode !== undefined) payload.reading_mode = readingMode
  return patchDocument(docId, payload)
}
