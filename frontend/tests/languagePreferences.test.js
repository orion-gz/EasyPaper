import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DOCUMENT_LANGUAGE_CODES,
  browserTargetLanguage,
  resolveEffectiveReadingMode,
  saveUserLanguagePreferences,
  saveDocumentLanguageOverride,
} from '../src/languagePreferences.js'
import { parseContentDispositionFilename, fetchLibraryReferences } from '../src/library.js'

test('user defaults do not patch the open document override', async () => {
  const calls = { settings: [], documents: [] }
  const storage = { setItem: (key, value) => calls.storage = [key, value] }
  await saveUserLanguagePreferences({ uiLocale: 'en', sourceLanguage: 'de', targetLanguage: 'fr' }, { storage, saveSettings: async payload => calls.settings.push(payload) })
  assert.deepEqual(calls.settings, [{ ui_locale: 'en', default_source_language: 'de', target_language: 'fr' }])
  assert.deepEqual(calls.documents, [])
})

test('user defaults include default_reading_mode when provided', async () => {
  const calls = { settings: [], storage: {} }
  const storage = { setItem: (key, value) => { calls.storage[key] = value } }
  await saveUserLanguagePreferences(
    { uiLocale: 'en', sourceLanguage: 'auto', targetLanguage: 'en', defaultReadingMode: 'source_only' },
    { storage, saveSettings: async payload => calls.settings.push(payload) },
  )
  assert.deepEqual(calls.settings, [{
    ui_locale: 'en',
    default_source_language: 'auto',
    target_language: 'en',
    default_reading_mode: 'source_only',
  }])
  assert.equal(calls.storage.easypaper_default_reading_mode, 'source_only')
})

test('document override does not mutate user defaults', async () => {
  const calls = []
  const result = await saveDocumentLanguageOverride('doc-1', { sourceLanguage: 'ja', targetLanguage: 'ko' }, async (id, payload) => { calls.push([id, payload]); return payload })
  assert.deepEqual(calls, [['doc-1', { source_language: 'ja', preferred_target_language: 'ko' }]])
  assert.equal(result.source_language, 'ja')
})

test('saveDocumentLanguageOverride forwards reading_mode only when provided', async () => {
  const calls = []
  const patch = async (id, payload) => { calls.push([id, payload]); return payload }

  await saveDocumentLanguageOverride('doc-1', { sourceLanguage: 'en', targetLanguage: 'ja' }, patch)
  assert.equal('reading_mode' in calls[0][1], false)

  await saveDocumentLanguageOverride('doc-1', { sourceLanguage: 'en', targetLanguage: 'en', readingMode: 'source_only' }, patch)
  assert.deepEqual(calls[1], ['doc-1', { source_language: 'en', preferred_target_language: 'en', reading_mode: 'source_only' }])

  await saveDocumentLanguageOverride('doc-1', { sourceLanguage: 'en', targetLanguage: 'ko', readingMode: null }, patch)
  assert.deepEqual(calls[2], ['doc-1', { source_language: 'en', preferred_target_language: 'ko', reading_mode: null }])

  await saveDocumentLanguageOverride('doc-1', { readingMode: 'bilingual' }, patch)
  assert.deepEqual(calls[3], ['doc-1', { reading_mode: 'bilingual' }])
})

test('browserTargetLanguage maps all 38 supported document languages', () => {
  assert.equal(DOCUMENT_LANGUAGE_CODES.length, 38)

  assert.equal(browserTargetLanguage(['zh-TW']), 'zh-Hant')
  assert.equal(browserTargetLanguage(['zh-HK']), 'zh-Hant')
  assert.equal(browserTargetLanguage(['zh-MO']), 'zh-Hant')
  assert.equal(browserTargetLanguage(['zh-Hant']), 'zh-Hant')
  assert.equal(browserTargetLanguage(['zh-Hant-TW']), 'zh-Hant')
  assert.equal(browserTargetLanguage(['zh-CN']), 'zh-Hans')
  assert.equal(browserTargetLanguage(['zh-SG']), 'zh-Hans')
  assert.equal(browserTargetLanguage(['zh-Hans']), 'zh-Hans')
  assert.equal(browserTargetLanguage(['zh']), 'zh-Hans')
  assert.equal(browserTargetLanguage(['hi-IN', 'en-IN']), 'hi')
  assert.equal(browserTargetLanguage(['bn-BD']), 'bn')
  assert.equal(browserTargetLanguage(['bn-IN']), 'bn')
  assert.equal(browserTargetLanguage(['pt-BR']), 'pt-BR')
  assert.equal(browserTargetLanguage(['pt-PT']), 'pt-PT')
  assert.equal(browserTargetLanguage(['pt']), 'pt-PT')
  assert.equal(browserTargetLanguage(['de-DE']), 'de')
  assert.equal(browserTargetLanguage(['en-US']), 'en')
  assert.equal(browserTargetLanguage(['xx-ZZ']), 'en')
  assert.equal(browserTargetLanguage(['nb-NO']), 'no')
  assert.equal(browserTargetLanguage(['xx-ZZ', 'fr-CA']), 'fr')

  // Every single one of the 38 supported document language codes maps to itself
  for (const code of DOCUMENT_LANGUAGE_CODES) {
    assert.equal(browserTargetLanguage([code]), code, `direct tag ${code}`)
    assert.equal(browserTargetLanguage([code.toLowerCase()]), code, `lowercased tag ${code}`)
    if (!code.includes('-')) {
      assert.equal(browserTargetLanguage([`${code}-ZZ`]), code, `regional tag ${code}-ZZ`)
    }
  }

  // Respects a custom supportedCodes subset
  assert.equal(browserTargetLanguage(['ja-JP', 'ko-KR'], ['en', 'ko']), 'ko')
  assert.equal(browserTargetLanguage(['ja-JP'], ['en', 'ko']), 'en')
})

test('resolveEffectiveReadingMode enforces precedence order', () => {
  // Explicit document override wins over everything
  assert.equal(resolveEffectiveReadingMode({
    readingModeOverride: 'bilingual',
    defaultReadingMode: 'source_only',
    resolvedSourceLanguage: 'en',
    targetLanguage: 'en',
  }), 'bilingual')
  assert.equal(resolveEffectiveReadingMode({
    readingModeOverride: 'source_only',
    defaultReadingMode: 'bilingual',
    resolvedSourceLanguage: 'en',
    targetLanguage: 'ja',
  }), 'source_only')

  // User default source_only applies when document has no override
  assert.equal(resolveEffectiveReadingMode({
    readingModeOverride: null,
    defaultReadingMode: 'source_only',
    resolvedSourceLanguage: 'en',
    targetLanguage: 'ja',
  }), 'source_only')

  // Same source & target automatically resolves to source_only
  assert.equal(resolveEffectiveReadingMode({
    readingModeOverride: null,
    defaultReadingMode: 'bilingual',
    resolvedSourceLanguage: 'en',
    targetLanguage: 'en',
  }), 'source_only')

  // Undetermined source with bilingual default stays bilingual
  assert.equal(resolveEffectiveReadingMode({
    readingModeOverride: null,
    defaultReadingMode: 'bilingual',
    resolvedSourceLanguage: 'und',
    targetLanguage: 'en',
  }), 'bilingual')

  // Falls back to server effective_reading_mode when no local rule forces source_only
  assert.equal(resolveEffectiveReadingMode({
    docEffectiveReadingMode: 'source_only',
    readingModeOverride: null,
    defaultReadingMode: 'bilingual',
    resolvedSourceLanguage: 'en',
    targetLanguage: 'ja',
  }), 'source_only')
})

test('parseContentDispositionFilename decodes UTF-8 filename* and ignores fallback ASCII filename', () => {
  assert.equal(
    parseContentDispositionFilename(`attachment; filename="export.pdf"; filename*=UTF-8''Paper_%E7%BF%BB%E8%A8%B3_%E6%B3%A8%E9%87%88.pdf`),
    'Paper_翻訳_注釈.pdf',
  )
  assert.equal(parseContentDispositionFilename('attachment; filename="export.pdf"'), null)
  assert.equal(parseContentDispositionFilename(null), null)
})

test('fetchLibraryReferences uses parseApiError without leaking Korean into English locale', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      json: async () => ({ code: 'reference_fetch_failed', fallback: 'Could not load references.' }),
    })
    await assert.rejects(
      () => fetchLibraryReferences('doc-1'),
      err => err.status === 500 && err.message === 'Could not load references.' && !/[가-힣]/.test(err.message),
    )

    globalThis.fetch = async () => ({
      ok: false,
      status: 502,
      json: async () => ({ detail: '참고문헌 목록 조회 실패' }),
    })
    await assert.rejects(
      () => fetchLibraryReferences('doc-1'),
      err => err.status === 502 && !/[가-힣]/.test(err.message),
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})
