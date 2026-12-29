import test from 'node:test'
import assert from 'node:assert/strict'
import { browserLocale, normalizeLocale, formatNumber, formatDate, errorMessage, parseApiError } from '../src/i18n.js'

test('navigator.languages maps ko, ja, Simplified Chinese, and falls back to en in preference order', () => {
  const cases = [
    [['ja-JP', 'en-US'], 'ja'],
    [['en-US', 'ja-JP'], 'en'],
    [['en-US', 'ko-KR'], 'en'],
    [['en', 'zh-CN'], 'en'],
    [['fr-FR', 'ja-JP'], 'ja'],
    [['fr-FR', 'ko-KR'], 'ko'],
    [['zh-CN'], 'zh-Hans'],
    [['zh'], 'zh-Hans'],
    [['zh-SG'], 'zh-Hans'],
    [['zh-Hans-CN'], 'zh-Hans'],
    [['zh-TW', 'zh-CN'], 'en'],
    [['zh-HK'], 'en'],
    [['zh-MO'], 'en'],
    [['zh-Hant-TW', 'zh-Hans'], 'en'],
    [['de-DE'], 'en'],
  ]
  for (const [languages, expected] of cases) {
    Object.defineProperty(globalThis, 'navigator', { value: { languages }, configurable: true })
    assert.equal(browserLocale(), expected, `Expected ${JSON.stringify(languages)} -> ${expected}`)
  }
})

test('legacy-unmapped-ui.json is empty', async () => {
  const { readFileSync } = await import('node:fs')
  const legacy = JSON.parse(readFileSync(new URL('../src/locales/legacy-unmapped-ui.json', import.meta.url), 'utf8'))
  assert.deepEqual(legacy, {})
})

test('validate-locales.mjs rejects Hangul in all non-ko locales and exempts only persisted chat quote wire markers', async () => {
  const { readFileSync } = await import('node:fs')
  const validator = readFileSync(new URL('../scripts/validate-locales.mjs', import.meta.url), 'utf8')
  assert.match(validator, /PROTOCOL_EXEMPTIONS/)
  assert.doesNotMatch(validator, /locale\s*===\s*['"]en['"]\s*&&\s*\/\[가-힣\]\//)
  const nonKoChecks = validator.match(/locale\s*!==\s*['"]ko['"][^\n]*\/\[가-힣\]\//g) || []
  assert.ok(nonKoChecks.length >= 2, 'validate-locales.mjs must check locale !== "ko" for Hangul in both bundle and uiSourceMap loops')
})
test('unsupported UI locale safely normalizes to English', () => { assert.equal(normalizeLocale('ko'), 'ko'); assert.equal(normalizeLocale('ar'), 'en') })

test('UI_LOCALES exposes en, ja, ko, zh-Hans and normalizeLocale routes supported vs unsupported codes', async () => {
  const { UI_LOCALES } = await import('../src/locales/manifest.js')
  assert.deepEqual(Object.keys(UI_LOCALES).sort(), ['en', 'ja', 'ko', 'zh-Hans'])
  assert.equal(normalizeLocale('ja'), 'ja')
  assert.equal(normalizeLocale('zh-Hans'), 'zh-Hans')
  assert.equal(normalizeLocale('zh-TW'), 'en')
  assert.equal(normalizeLocale('ar'), 'en')
})

test('every locale in UI_LOCALES has all 14 namespaces with identical leaf keys and placeholders matching en', async () => {
  const { readFileSync, readdirSync, existsSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { join } = await import('node:path')
  const { UI_LOCALES } = await import('../src/locales/manifest.js')

  const expectedNamespaces = [
    'chat',
    'common',
    'dashboard',
    'desktop',
    'errors',
    'library',
    'navigation',
    'onboarding',
    'paper2code',
    'settings',
    'updates',
    'viewer',
    'whiteboard',
    'writing',
  ]
  const localeRoot = fileURLToPath(new URL('../src/locales/', import.meta.url))
  const collectLeaves = (obj, prefix = '') => {
    const entries = []
    for (const [key, value] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${key}` : key
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        entries.push(...collectLeaves(value, path))
      } else {
        entries.push([path, value])
      }
    }
    return entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  }
  const extractPlaceholders = (value) =>
    [...String(value).matchAll(/{{\s*([\w.-]+)\s*}}/g)].map((m) => m[1]).sort()

  const enFiles = readdirSync(join(localeRoot, 'en')).filter((name) => name.endsWith('.json')).sort()
  assert.deepEqual(enFiles, expectedNamespaces.map((ns) => `${ns}.json`))

  const locales = Object.keys(UI_LOCALES).sort()
  assert.deepEqual(locales, ['en', 'ja', 'ko', 'zh-Hans'])

  for (const ns of expectedNamespaces) {
    const enData = JSON.parse(readFileSync(join(localeRoot, 'en', `${ns}.json`), 'utf8'))
    const enLeaves = collectLeaves(enData)
    const enKeys = enLeaves.map(([k]) => k)
    const enMap = new Map(enLeaves)

    for (const locale of locales) {
      const filePath = join(localeRoot, locale, `${ns}.json`)
      assert.ok(existsSync(filePath), `Missing namespace file ${locale}/${ns}.json`)
      const locData = JSON.parse(readFileSync(filePath, 'utf8'))
      const locLeaves = collectLeaves(locData)
      const locKeys = locLeaves.map(([k]) => k)
      assert.deepEqual(locKeys, enKeys, `Leaf key mismatch in ${locale}/${ns}.json`)
      for (const [key, value] of locLeaves) {
        assert.deepEqual(
          extractPlaceholders(value),
          extractPlaceholders(enMap.get(key)),
          `Placeholder mismatch in ${locale}/${ns}.json:${key}`,
        )
      }
    }
  }
})
test('Intl number and date helpers return localized values', () => { assert.equal(formatNumber(1234), '1,234'); assert.match(formatDate('2026-08-24T00:00:00Z', { year: 'numeric' }), /2026/) })


test('structured and SSE errors preserve safe fallback metadata', () => {
  const payload = { code: 'generation_failed', params: {}, fallback: 'Generation failed safely.' }
  assert.equal(errorMessage(payload), 'Generation failed safely.')
  assert.equal(errorMessage({ error: payload }.error), 'Generation failed safely.')
})

test('legacy localized API detail is not leaked into an English UI', () => {
  assert.equal(errorMessage({ detail: '한국어 서버 오류' }, 'Safe generic error.'), 'Safe generic error.')
  assert.equal(parseApiError({ detail: '한국어 서버 오류' }, 'Safe generic error.').message, 'Safe generic error.')
})

test('workspace pages load every namespace they translate with', async () => {
  const { readFileSync } = await import('node:fs')
  const { INITIAL_NAMESPACES, FEATURE_NAMESPACES } = await import('../src/locales/manifest.js')
  const pages = { dashboard: 'dashboardPage.js', history: 'readingHistoryPage.js', notes: 'notesPage.js' }
  for (const [pageId, file] of Object.entries(pages)) {
    const source = readFileSync(new URL('../src/pages/' + file, import.meta.url), 'utf8')
    const used = new Set([...source.matchAll(/\bt\('([a-zA-Z0-9]+):/g)].map((match) => match[1]))
    const loaded = new Set([...INITIAL_NAMESPACES, ...(FEATURE_NAMESPACES[pageId] || [])])
    for (const namespace of used) assert.ok(loaded.has(namespace), `${pageId} page uses unloaded namespace ${namespace}`)
  }
})

function makeMockElement({ withRemove = true } = {}) {
  const attrs = new Map()
  const el = {
    setAttribute(name, value) { attrs.set(name, String(value)) },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null },
    hasAttribute(name) { return attrs.has(name) },
  }
  if (withRemove) {
    el.removeAttribute = (name) => { attrs.delete(name) }
  }
  return el
}

function splitTopLevelSelectors(selectorText) {
  const parts = []
  let cur = ''
  let parenDepth = 0
  let bracketDepth = 0
  let quote = null
  for (let i = 0; i < selectorText.length; i += 1) {
    const ch = selectorText[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && i + 1 < selectorText.length) {
        cur += selectorText[++i]
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      cur += ch
    } else if (ch === '(') {
      parenDepth += 1
      cur += ch
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
      cur += ch
    } else if (ch === '[') {
      bracketDepth += 1
      cur += ch
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
      cur += ch
    } else if (ch === ',' && parenDepth === 0 && bracketDepth === 0) {
      if (cur.trim()) parts.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

function findUnscopedKeepAll(cssSource) {
  const violations = []
  const stack = []
  let buf = ''
  let quote = null
  let parenDepth = 0
  let line = 1
  let bufStartLine = 1

  for (let i = 0; i < cssSource.length; i += 1) {
    const ch = cssSource[i]
    const next = cssSource[i + 1]
    if (ch === '\n') line += 1

    if (quote) {
      buf += ch
      if (ch === '\\' && i + 1 < cssSource.length) {
        const escaped = cssSource[++i]
        if (escaped === '\n') line += 1
        buf += escaped
      } else if (ch === quote) {
        quote = null
      }
      continue
    }

    // Strip CSS /* ... */ comments outside strings
    if (ch === '/' && next === '*') {
      i += 2
      while (i < cssSource.length && !(cssSource[i] === '*' && cssSource[i + 1] === '/')) {
        if (cssSource[i] === '\n') line += 1
        i += 1
      }
      i += 1
      continue
    }

    if (ch === '"' || ch === "'") {
      if (!buf.trim()) bufStartLine = line
      quote = ch
      buf += ch
      continue
    }

    if (ch === '(') {
      parenDepth += 1
      buf += ch
      continue
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1)
      buf += ch
      continue
    }

    if (ch === '{' && parenDepth === 0) {
      stack.push({ selector: buf.trim(), startLine: bufStartLine, body: '' })
      buf = ''
      bufStartLine = line
      continue
    }

    if (ch === ';' && parenDepth === 0) {
      if (stack.length > 0) {
        stack[stack.length - 1].body += buf + ';'
      }
      buf = ''
      bufStartLine = line
      continue
    }

    if (ch === '}' && parenDepth === 0) {
      const block = stack.pop()
      if (block) {
        block.body += buf
        if (/\bword-break\s*:\s*keep-all\b/i.test(block.body)) {
          const selectors = splitTopLevelSelectors(block.selector)
          const hasAllKo = selectors.length > 0 && selectors.every((sel) => /:\s*lang\(\s*["']?ko["']?\s*\)/i.test(sel))
          if (!hasAllKo) {
            violations.push({ selector: block.selector, line: block.startLine })
          }
        }
      }
      buf = ''
      bufStartLine = line
      continue
    }

    if (!buf.trim() && ch.trim()) bufStartLine = line
    buf += ch
  }

  return violations
}

test('applyLanguageAttributes sets lang and ltr/rtl/auto', async () => {
  const mod = await import('../src/i18n.js')
  assert.equal(typeof mod.isRtlLanguage, 'function', 'i18n.js must export isRtlLanguage')
  assert.equal(typeof mod.applyLanguageAttributes, 'function', 'i18n.js must export applyLanguageAttributes')

  const { isRtlLanguage, applyLanguageAttributes } = mod
  assert.equal(isRtlLanguage('ar'), true)
  assert.equal(isRtlLanguage('ar-EG'), true)
  assert.equal(isRtlLanguage('he'), true)
  assert.equal(isRtlLanguage('fa'), true)
  assert.equal(isRtlLanguage('ur_PK'), true)
  assert.equal(isRtlLanguage('ja'), false)
  assert.equal(isRtlLanguage('ko'), false)
  assert.equal(isRtlLanguage(null), false)
  assert.equal(isRtlLanguage(undefined), false)

  const el = makeMockElement()
  applyLanguageAttributes(el, 'ar')
  assert.equal(el.getAttribute('lang'), 'ar')
  assert.equal(el.getAttribute('dir'), 'rtl')

  applyLanguageAttributes(el, 'ar-EG')
  assert.equal(el.getAttribute('lang'), 'ar-EG')
  assert.equal(el.getAttribute('dir'), 'rtl')

  applyLanguageAttributes(el, 'ja')
  assert.equal(el.getAttribute('lang'), 'ja')
  assert.equal(el.getAttribute('dir'), 'ltr')

  applyLanguageAttributes(el, 'ar', { autoDir: true })
  assert.equal(el.getAttribute('lang'), 'ar')
  assert.equal(el.getAttribute('dir'), 'auto')

  applyLanguageAttributes(el, null, { autoDir: true })
  assert.equal(el.getAttribute('lang'), null)
  assert.equal(el.getAttribute('dir'), 'auto')

  applyLanguageAttributes(el, null)
  assert.equal(el.getAttribute('lang'), null)
  assert.equal(el.getAttribute('dir'), null)

  // Must not throw on null element or minimal mock without removeAttribute
  applyLanguageAttributes(null, 'ar')
  const minimalEl = makeMockElement({ withRemove: false })
  applyLanguageAttributes(minimalEl, null)
  assert.equal(minimalEl.getAttribute('lang'), null)
})

test('CSS has no unscoped word-break: keep-all', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { join } = await import('node:path')

  // Verify the parser itself ignores comments and catches inline single-line rules
  assert.deepEqual(findUnscopedKeepAll('/* .fake { word-break: keep-all; } */ .ok:lang(ko) { word-break: keep-all; }'), [])
  assert.equal(findUnscopedKeepAll('.a{color:red}.bad{word-break:keep-all}').length, 1)

  const srcDir = fileURLToPath(new URL('../src/', import.meta.url))
  const stylesDir = join(srcDir, 'styles')
  const cssFiles = [
    join(srcDir, 'style.css'),
    ...readdirSync(stylesDir)
      .filter((name) => name.endsWith('.css'))
      .sort()
      .map((name) => join(stylesDir, name)),
  ]

  const allViolations = []
  for (const file of cssFiles) {
    const css = readFileSync(file, 'utf8')
    const violations = findUnscopedKeepAll(css)
    for (const v of violations) {
      allViolations.push(`${file.replace(srcDir, 'src/')}:${v.line} (${v.selector})`)
    }
  }
  assert.deepEqual(allViolations, [], `Found unscoped word-break: keep-all:\n${allViolations.join('\n')}`)
})

test('style.css binds font-family: var(--font-body) on nested [lang] elements with zero specificity', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const { join } = await import('node:path')

  const styleCssPath = join(fileURLToPath(new URL('../src/', import.meta.url)), 'style.css')
  const css = readFileSync(styleCssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

  const ruleMatch = css.match(/(:where\(\s*\[lang\][^{}]*\))\s*\{([^}]*)\}/)
  assert.ok(ruleMatch, 'style.css must define a zero-specificity :where([lang]...) rule so nested dynamic-lang containers re-evaluate --font-body')

  const [, selector, body] = ruleMatch
  assert.match(body, /\bfont-family\s*:\s*var\(\s*--font-body\s*\)/, 'nested [lang] rule must bind font-family: var(--font-body)')
  for (const excluded of ['code', 'pre', 'kbd', 'samp']) {
    assert.match(
      selector,
      new RegExp(`:not\\([^)]*\\b${excluded}\\b[^)]*\\)`),
      `nested [lang] rule selector must exclude <${excluded}> monospace elements`,
    )
  }
})

test('all 4 locales define translation_unit_localized_warning (with {{units}}) and unsupported_reading_mode', async () => {
  const { readFileSync } = await import('node:fs')
  for (const locale of ['en', 'ko', 'ja', 'zh-Hans']) {
    const errors = JSON.parse(readFileSync(new URL(`../src/locales/${locale}/errors.json`, import.meta.url), 'utf8'))
    assert.equal(typeof errors.translation_unit_localized_warning, 'string')
    assert.match(errors.translation_unit_localized_warning, /\{\{\s*units\s*\}\}/)
    assert.equal(typeof errors.unsupported_reading_mode, 'string')
    assert.ok(errors.unsupported_reading_mode.trim().length > 0)
    if (locale !== 'ko') {
      assert.doesNotMatch(errors.translation_unit_localized_warning, /[가-힣]/)
      assert.doesNotMatch(errors.unsupported_reading_mode, /[가-힣]/)
    }
  }
})
