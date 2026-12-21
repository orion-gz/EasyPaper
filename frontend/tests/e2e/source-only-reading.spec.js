import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const THREE_PAGES_PDF = fs.readFileSync(path.join(__dirname, 'fixtures/three-pages.pdf'))

const ENGLISH_DOC = {
  id: 'doc-so-en',
  filename: 'EnglishPaper.pdf',
  total_pages: 1,
  source_language: 'auto',
  detected_source_language: 'en',
  preferred_target_language: 'en',
  reading_mode_override: null,
  effective_reading_mode: 'source_only',
  metadata: { title: 'English Research Paper', primer_shown: true },
  translated_pages: [],
  document_mode: 'research',
  document_type: 'research_paper',
  classification_status: 'confirmed',
}

const ARTICLE_DOC = {
  id: 'web-so-en',
  filename: 'EnglishArticle.html',
  total_pages: 2,
  total_units: 2,
  content_kind: 'html_article',
  source_origin: 'web',
  source_url: 'https://example.test/en-article',
  source_language: 'auto',
  detected_source_language: 'en',
  preferred_target_language: 'en',
  reading_mode_override: null,
  effective_reading_mode: 'source_only',
  metadata: { title: 'English Web Article', primer_shown: true },
  translated_pages: [],
  document_mode: 'general',
  document_type: 'article',
  classification_status: 'confirmed',
}

const ARTICLE_MANIFEST = {
  schema_version: 1,
  title: 'English Web Article',
  source_url: 'https://example.test/en-article',
  embed_allowed: false,
  toc: [
    { unit_id: 'section-1', index: 1, title: 'Introduction' },
    { unit_id: 'section-2', index: 2, title: 'Discussion' },
  ],
  blocks: [
    { id: 'block-1', type: 'p', text: 'First English paragraph for source-only reading.', html: '<p data-block-id="block-1">First English paragraph for source-only reading.</p>' },
    { id: 'block-2', type: 'p', text: 'Second section content.', html: '<p data-block-id="block-2">Second section content.</p>' },
  ],
  units: [
    { index: 1, id: 'section-1', title: 'Introduction', block_ids: ['block-1'], text: 'First English paragraph for source-only reading.' },
    { index: 2, id: 'section-2', title: 'Discussion', block_ids: ['block-2'], text: 'Second section content.' },
  ],
}

test('opening en PDF with target=en enters Source-Only mode without /api/translate/ and re-expands on Easy English', async ({ page }) => {
  const translateRequests = []
  let patchPayload = null

  await mockBaseRoutes(page, {
    documents: [ENGLISH_DOC],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/library/doc-so-en/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/translate/**', route => {
    translateRequests.push(route.request().url())
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ detail: { code: 'same_source_and_target_language' } }) })
  })
  await page.route('**/api/easy-english/doc-so-en/*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      page: 1,
      sentences: [{ paragraph: 0, source_sentence_id: 's0', source_text: 'Sample A.', easy_sentences: ['This is simple sample A.'] }],
    }),
  }))
  await page.route('**/api/library/doc-so-en/languages', route => {
    patchPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source_language: patchPayload.source_language || 'auto',
        preferred_target_language: patchPayload.preferred_target_language || 'ja',
        reading_mode: patchPayload.reading_mode ?? null,
        effective_reading_mode: patchPayload.reading_mode || 'bilingual',
      }),
    })
  })
  await page.route('**/api/jobs/doc-so-en/restart', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ job: { status: 'running', total_pages: 1, completed_pages: [] } }),
  }))

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'scroll')
    location.hash = '#viewer?id=doc-so-en'
  })

  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await expect(reader.locator('body')).toHaveClass(/collapse-translation/)
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)

  // Toolbar controls are rendered in English with zero error banners
  await expect(reader.locator('#source-only-toolbar')).toBeVisible()
  await expect(reader.locator('#reading-mode-toggle-btn')).toContainText('Original mode · Translate')
  await expect(reader.locator('#source-only-easy-english-btn')).toBeVisible()
  await expect(reader.locator('#source-only-summary-btn')).toBeVisible()
  await expect(reader.locator('#source-only-keywords-btn')).toBeVisible()
  await expect(reader.locator('.trans-error')).toHaveCount(0)
  expect(translateRequests).toEqual([])

  // Clicking Easy English re-expands .trans-page-block onto Easy English with empty Translation tab hidden and target switcher visible
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(reader.locator('body')).not.toHaveClass(/collapse-translation/)
  await expect(reader.locator('#trans-tab-1-easy-english')).toHaveAttribute('aria-selected', 'true')
  await expect(reader.locator('#easy-english-content-1')).toBeVisible()
  await expect(reader.locator('#trans-tab-1-translation')).toBeHidden()
  const switcher = reader.locator('#trans-block-1 .trans-target-switcher')
  await expect(switcher).toBeVisible()
  expect(translateRequests).toEqual([])

  // Collapsing companion pane returns to centered Source-Only view
  await reader.locator('#trans-block-1 .trans-collapse-btn').click()
  await expect(reader.locator('body')).toHaveClass(/collapse-translation/)
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)

  // Re-open via Easy English and switch target language to Japanese -> persists bilingual override & shows Translation tab
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(switcher).toBeVisible()
  await switcher.selectOption('ja')
  await expect.poll(() => patchPayload).toEqual({
    source_language: 'auto',
    preferred_target_language: 'ja',
    reading_mode: 'bilingual',
  })
  await expect(reader.locator('body')).not.toHaveClass(/source-only-mode/)
  await expect(reader.locator('body')).not.toHaveClass(/collapse-translation/)
  await expect(reader.locator('#trans-tab-1-translation')).toBeVisible()
  await expect(switcher).toBeHidden()
})

test('postponed document shows classification gate modal and enters Source-Only mode after confirming research', async ({ page }) => {
  const translateRequests = []
  const postponedDoc = {
    ...ENGLISH_DOC,
    id: 'doc-later-so',
    classification_status: 'pending',
  }

  await mockBaseRoutes(page, {
    documents: [postponedDoc],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/library/doc-later-so/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/library/doc-later-so/classification', route => route.fulfill({
    json: {
      status: 'needs_confirmation',
      recommendation: { document_mode: 'research', document_type: 'research_paper', reason: 'Academic paper structure.' },
      current: { document_mode: 'research', document_type: 'research_paper' },
      types: [
        { value: 'research_paper', mode: 'research', label: 'Research paper', description: '' },
        { value: 'manual', mode: 'general', label: 'Manual', description: '' },
      ],
    },
  }))
  await page.route('**/api/library/doc-later-so/classification/confirm', route => {
    const payload = route.request().postDataJSON()
    Object.assign(postponedDoc, payload, { classification_status: 'confirmed' })
    return route.fulfill({ json: { status: 'confirmed', ...payload } })
  })
  await page.route('**/api/translate/**', route => {
    translateRequests.push(route.request().url())
    return route.fulfill({ status: 409, json: { detail: { code: 'same_source_and_target_language' } } })
  })

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'scroll')
    location.hash = '#viewer?id=doc-later-so'
  })

  const reader = activeReader(page)
  const confirmBtn = reader.locator('#classification-confirmation-modal .confirm-btn')
  await expect(confirmBtn).toBeEnabled({ timeout: 20000 })
  await confirmBtn.click()

  await expect(reader.locator('#classification-confirmation-modal')).toBeHidden()
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/)
  await expect(reader.locator('body')).toHaveClass(/collapse-translation/)
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)
  await expect(reader.locator('#source-only-toolbar')).toBeVisible()
  expect(translateRequests).toEqual([])
})

test('HTML article in Source-Only mode adds .is-source-only and skips translation polling until re-expanded or switched to Bilingual', async ({ page }) => {
  const jobPageRequests = []
  let patchPayload = null

  await mockBaseRoutes(page, {
    documents: [ARTICLE_DOC],
    workspaceSettings: { preferred_workspace_mode: 'general' },
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/library/web-so-en/article', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(ARTICLE_MANIFEST),
  }))
  await page.route('**/api/jobs/web-so-en/page/**', route => {
    jobPageRequests.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translation: 'Translated intro' }) })
  })
  await page.route('**/api/easy-english/web-so-en/*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ page: 1, sentences: [] }),
  }))
  await page.route('**/api/library/web-so-en/languages', route => {
    patchPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source_language: patchPayload.source_language || 'auto',
        preferred_target_language: patchPayload.preferred_target_language || 'ko',
        reading_mode: patchPayload.reading_mode ?? 'bilingual',
        effective_reading_mode: 'bilingual',
      }),
    })
  })

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_hydrated_web-so-en', '1')
    location.hash = '#viewer?id=web-so-en'
  })

  const reader = activeReader(page)
  await expect(reader.locator('.article-viewer')).toBeVisible({ timeout: 20000 })
  await expect(reader.locator('.article-viewer')).toHaveClass(/is-source-only/)
  await expect(reader.locator('.article-translation').first()).toBeHidden()
  await page.waitForTimeout(400)
  expect(jobPageRequests).toEqual([])

  // Re-expanding via Easy English removes .is-source-only and shows Easy English tab across sections (never blank)
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(reader.locator('.article-viewer')).not.toHaveClass(/is-source-only/)
  await expect(reader.locator('#easy-english-content-1')).toBeVisible()
  await expect(reader.locator('#trans-tab-1-translation')).toBeHidden()
  await expect(reader.locator('#trans-tab-2-easy-english')).toHaveAttribute('aria-selected', 'true')
  await expect(reader.locator('#easy-english-content-2')).not.toHaveClass(/hidden/)
  await expect(reader.locator('#trans-tab-2-translation')).toBeHidden()

  // Switching target language to Korean switches to Bilingual and starts translation polling
  await reader.locator('#trans-block-1 .trans-target-switcher').selectOption('ko')
  await expect.poll(() => patchPayload?.preferred_target_language).toBe('ko')
  await expect(reader.locator('.article-viewer')).not.toHaveClass(/is-source-only/)
  await expect.poll(() => jobPageRequests.length).toBeGreaterThan(0)
})

test('first-launch target_language=null derives from navigator.languages and Settings persists default_reading_mode', async ({ page }) => {
  const savedPayloads = []
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', { value: ['ja-JP', 'en-US'], configurable: true })
  })
  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: null, default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/settings/language', route => {
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON()
      savedPayloads.push(payload)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ui_locale: 'en', default_source_language: 'auto', target_language: null, default_reading_mode: 'bilingual' }),
    })
  })

  await gotoApp(page)
  // First-launch browser-derived target language is immediately persisted to server
  await expect.poll(() => savedPayloads[0]).toMatchObject({
    ui_locale: 'en',
    default_source_language: 'auto',
    target_language: 'ja',
    default_reading_mode: 'bilingual',
  })

  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-translation').click()
  await expect(page.locator('#setting-target-lang')).toHaveValue('ja')
  await expect(page.locator('#setting-default-reading-mode')).toHaveValue('bilingual')

  await page.locator('#setting-default-reading-mode').selectOption('source_only')
  await expect.poll(() => savedPayloads[savedPayloads.length - 1]).toMatchObject({
    target_language: 'ja',
    default_reading_mode: 'source_only',
  })
})

test('PDF export sends ui_locale and uses localized filename suffix in English UI', async ({ page }) => {
  const docEn = {
    id: 'doc-export-en', filename: 'Attention.pdf', total_pages: 1,
    source_language: 'en', detected_source_language: 'en', preferred_target_language: 'ja',
    effective_reading_mode: 'bilingual', metadata: { title: 'Attention', primer_shown: true }, translated_pages: [1],
  }
  let exportPayload = null
  await mockBaseRoutes(page, {
    documents: [docEn],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ja', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/library/doc-export-en/pdf', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/doc-export-en/translation/1*', route => route.fulfill({ json: { page: 1, translation: 'Translated', sentences: [] } }))
  await page.route('**/api/library/doc-export-en/export-pdf', route => {
    exportPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/pdf',
      headers: { 'Content-Disposition': 'attachment; filename="export.pdf"' },
      body: Buffer.from('%PDF-1.4 fake'),
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-export-en' })
  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#export-btn').click()

  const downloadPromise = page.waitForEvent('download')
  await reader.locator('.export-format-item[data-format="pdf"]').click()
  const download = await downloadPromise

  expect(exportPayload.ui_locale).toBe('en')
  expect(download.suggestedFilename()).toBe('Attention_translated_annotated.pdf')
})

test('PDF export honors UTF-8 Content-Disposition filename* when server returns it', async ({ page }) => {
  const docJa = {
    id: 'doc-export-ja', filename: 'Attention.pdf', total_pages: 1,
    source_language: 'en', detected_source_language: 'en', preferred_target_language: 'ja',
    effective_reading_mode: 'bilingual', metadata: { title: 'Attention', primer_shown: true }, translated_pages: [1],
  }
  await mockBaseRoutes(page, {
    documents: [docJa],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ja', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/library/doc-export-ja/pdf', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/doc-export-ja/translation/1*', route => route.fulfill({ json: { page: 1, translation: 'Translated', sentences: [] } }))
  await page.route('**/api/library/doc-export-ja/export-pdf', route => route.fulfill({
    status: 200,
    contentType: 'application/pdf',
    headers: {
      'Content-Disposition': `attachment; filename="export.pdf"; filename*=UTF-8''${encodeURIComponent('Attention_翻訳_注釈.pdf')}`,
    },
    body: Buffer.from('%PDF-1.4 fake'),
  }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-export-ja' })
  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#export-btn').click()

  const downloadPromise = page.waitForEvent('download')
  await reader.locator('.export-format-item[data-format="pdf"]').click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('Attention_翻訳_注釈.pdf')
})

test('Whiteboard Auto-Build sends active user target_language rather than UI locale', async ({ page }) => {
  let candidatesPayload = null
  let autoBuildPayload = null
  const docs = [
    { id: 'wb_doc_1', filename: 'p1.pdf', total_pages: 1, content_kind: 'pdf', metadata: { title: 'Paper One' } },
  ]
  const board = {
    id: 'wb_lang_1',
    title: 'Board 1',
    version: 1,
    viewport: { x: 80, y: 60, zoom: 1 },
    state: { schemaVersion: 1, gridStyle: 'dots', groups: {}, items: {}, frames: {}, connectors: {}, strokes: [], savedViews: [] },
    created_at: '2026-12-18T00:00:00Z',
    updated_at: '2026-12-18T00:00:00Z',
  }

  await mockBaseRoutes(page, {
    documents: docs,
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ja', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/whiteboards', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ whiteboards: [{ id: board.id, title: board.title, version: 1, paper_count: 0, item_count: 0, created_at: board.created_at, updated_at: board.updated_at }] }),
  }))
  await page.route('**/api/whiteboards/wb_lang_1', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(board),
  }))
  await page.route('**/api/whiteboards/ai-auto-build/candidates', route => {
    candidatesPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ total_papers: 1, max_papers_limit: 10, default_max_papers: 8, papers: [], recommended_groups: [], board_related_doc_ids: [], seed_related: null }),
    })
  })
  await page.route('**/api/whiteboards/ai-auto-build', route => {
    autoBuildPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: `data: ${JSON.stringify({ type: 'done', summary: { zones: 0, papers: 0, notes: 0, connectors: 0 } })}\n\n`,
    })
  })

  await gotoApp(page, { navigateToLibrary: false })
  await page.locator('.sidebar-nav-item[data-page="whiteboard"]').click()
  await expect(page.locator('#page-whiteboard')).toHaveClass(/active/)
  await page.locator('#page-whiteboard .wb-home-card[data-board-id]').first().click()
  await page.locator('.wb-empty-ai-build-btn').click()
  await expect(page.locator('.wb-ai-build-modal')).toBeVisible()
  await expect.poll(() => candidatesPayload?.language).toBe('ja')

  await page.locator('.wb-ab-run-btn').click()
  await expect.poll(() => autoBuildPayload?.language).toBe('ja')
})

test('default_reading_mode=source_only (en -> ko) in auto mode starts translation job on Bilingual toggle and hides Translation tab while in Source-Only', async ({ page }) => {
  const docEnKo = {
    id: 'doc-so-default-auto',
    filename: 'AutoModePaper.pdf',
    total_pages: 1,
    source_language: 'auto',
    detected_source_language: 'en',
    preferred_target_language: 'ko',
    reading_mode_override: null,
    effective_reading_mode: 'source_only',
    metadata: { title: 'Auto Mode Paper', primer_shown: true },
    translated_pages: [],
    document_mode: 'research',
    document_type: 'research_paper',
    classification_status: 'confirmed',
  }
  const restartRequests = []
  const translateRequests = []
  let patchPayload = null
  let jobRestarted = false

  await mockBaseRoutes(page, {
    documents: [docEnKo],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ko', default_reading_mode: 'source_only' },
  })
  await page.route('**/api/library/doc-so-default-auto/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/translate/**', route => {
    translateRequests.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' })
  })
  await page.route('**/api/easy-english/doc-so-default-auto/*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      page: 1,
      sentences: [{ paragraph: 0, source_sentence_id: 's0', source_text: 'Sample A.', easy_sentences: ['Simple sample A.'] }],
    }),
  }))
  await page.route('**/api/library/doc-so-default-auto/languages', route => {
    patchPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source_language: 'auto',
        preferred_target_language: 'ko',
        reading_mode: patchPayload.reading_mode,
        effective_reading_mode: patchPayload.reading_mode || 'bilingual',
      }),
    })
  })
  await page.route('**/api/jobs/doc-so-default-auto/restart', route => {
    jobRestarted = true
    restartRequests.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ job: { status: 'completed', total_pages: 1, completed_pages: [1] } }),
    })
  })
  await page.route('**/api/jobs/doc-so-default-auto/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(jobRestarted
      ? { status: 'completed', total_pages: 1, completed_pages: [1] }
      : { status: 'idle', total_pages: 1, completed_pages: [] }),
  }))
  await page.route('**/api/jobs/doc-so-default-auto/page/1**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ page: 1, translation: '자동 번역 결과입니다.', sentences: [] }),
  }))

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'auto')
    location.hash = '#viewer?id=doc-so-default-auto'
  })

  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)
  await expect(reader.locator('body')).toHaveClass(/collapse-translation/)
  expect(restartRequests).toEqual([])
  expect(translateRequests).toEqual([])

  // Expanding Easy English in non-same-language Source-Only hides Translation tab (no dead translate button) and starts no job
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(reader.locator('#easy-english-content-1')).toBeVisible()
  await expect(reader.locator('#trans-tab-1-translation')).toBeHidden()
  expect(restartRequests).toEqual([])

  // Clicking "Original mode · Translate" switches to Bilingual, calls restartJobAPI in auto mode, and renders translation
  await reader.locator('#reading-mode-toggle-btn').click()
  await expect.poll(() => patchPayload).toEqual({ reading_mode: 'bilingual' })
  await expect.poll(() => restartRequests.length).toBe(1)
  await expect(reader.locator('body')).not.toHaveClass(/source-only-mode/)
  await expect(reader.locator('body')).not.toHaveClass(/collapse-translation/)
  await expect(reader.locator('#trans-tab-1-translation')).toBeVisible()
  await expect(reader.locator('#trans-content-1')).toContainText('자동 번역 결과입니다.')
})

test('non-same-language HTML article in Source-Only skips translation polling while companion tab is open and starts on Bilingual toggle', async ({ page }) => {
  const articleEnKo = {
    ...ARTICLE_DOC,
    id: 'web-so-enko',
    preferred_target_language: 'ko',
    effective_reading_mode: 'source_only',
  }
  const jobPageRequests = []
  const restartRequests = []

  await mockBaseRoutes(page, {
    documents: [articleEnKo],
    workspaceSettings: { preferred_workspace_mode: 'general' },
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ko', default_reading_mode: 'source_only' },
  })
  await page.route('**/api/library/web-so-enko/article', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify(ARTICLE_MANIFEST),
  }))
  await page.route('**/api/easy-english/web-so-enko/*', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ page: 1, sentences: [] }),
  }))
  await page.route('**/api/jobs/web-so-enko/page/**', route => {
    jobPageRequests.push(route.request().url())
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translation: '한국어 기사 번역' }) })
  })
  await page.route('**/api/jobs/web-so-enko/restart', route => {
    restartRequests.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ job: { status: 'running', total_pages: 2, completed_pages: [1] } }) })
  })
  await page.route('**/api/library/web-so-enko/languages', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      source_language: 'auto',
      preferred_target_language: 'ko',
      reading_mode: 'bilingual',
      effective_reading_mode: 'bilingual',
    }),
  }))

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_general', 'auto')
    localStorage.setItem('easypaper_hydrated_web-so-enko', '1')
    location.hash = '#viewer?id=web-so-enko'
  })

  const reader = activeReader(page)
  await expect(reader.locator('.article-viewer')).toBeVisible({ timeout: 20000 })
  await expect(reader.locator('.article-viewer')).toHaveClass(/is-source-only/)

  // Opening Easy English in non-same-language Source-Only must NOT leak translation polling
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(reader.locator('.article-viewer')).not.toHaveClass(/is-source-only/)
  await expect(reader.locator('#easy-english-content-1')).toBeVisible()
  await expect(reader.locator('#trans-tab-1-translation')).toBeHidden()
  await page.waitForTimeout(450)
  expect(jobPageRequests).toEqual([])
  expect(restartRequests).toEqual([])

  // Switching to Bilingual starts restartJobAPI and translation polling
  await reader.locator('#reading-mode-toggle-btn').click()
  await expect.poll(() => restartRequests.length).toBe(1)
  await expect.poll(() => jobPageRequests.length).toBeGreaterThan(0)
  await expect(reader.locator('#trans-content-1')).toContainText('한국어 기사 번역')
})

test('multi-page PDF and multi-section HTML article sync companion tab across pages/units without blank blocks or eager offscreen fetches', async ({ page }) => {
  const multiPagePdf = {
    ...ENGLISH_DOC,
    id: 'doc-so-multi',
    filename: 'ThreePages.pdf',
    total_pages: 3,
    metadata: { title: 'Three Page English Paper', primer_shown: true },
  }
  const easyEnglishFetchedPages = []

  await mockBaseRoutes(page, {
    documents: [multiPagePdf],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/library/doc-so-multi/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: THREE_PAGES_PDF,
  }))
  await page.route('**/api/easy-english/doc-so-multi/*', route => {
    const pageNum = Number(route.request().url().split('/').pop())
    easyEnglishFetchedPages.push(pageNum)
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        page: pageNum,
        sentences: [{ paragraph: 0, source_sentence_id: `p${pageNum}s0`, source_text: `Page ${pageNum}`, easy_sentences: [`Easy page ${pageNum} sentence.`] }],
      }),
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-so-multi' })
  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await expect(reader.locator('#trans-block-2')).toBeAttached()

  // Opening Easy English on page 1 visually activates Easy English on page 2 too (no blank block), without eager page 2 fetch
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(reader.locator('#trans-tab-1-easy-english')).toHaveAttribute('aria-selected', 'true')
  await expect(reader.locator('#easy-english-content-1')).toContainText('Easy page 1 sentence.')
  await expect(reader.locator('#trans-tab-2-easy-english')).toHaveAttribute('aria-selected', 'true')
  await expect(reader.locator('#easy-english-content-2')).not.toHaveClass(/hidden/)
  expect(easyEnglishFetchedPages).toEqual([1])

  // Navigate to page 2 -> automatically loads page 2's Easy English content
  await reader.locator('#page-input').fill('2')
  await reader.locator('#page-input').press('Enter')
  await expect.poll(() => easyEnglishFetchedPages.includes(2)).toBe(true)
  await expect(reader.locator('#easy-english-content-2')).toContainText('Easy page 2 sentence.')

  // Clicking Easy English toolbar button while page 2 already shows Easy English collapses back to Source-Only
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(reader.locator('body')).toHaveClass(/collapse-translation/)
})

test('kebab target-language override and Settings default_reading_mode sync transition Source-Only to Bilingual and start translation in auto mode', async ({ page }) => {
  const docInherit = {
    id: 'doc-so-settings-sync',
    filename: 'SyncPaper.pdf',
    total_pages: 1,
    source_language: 'auto',
    detected_source_language: 'en',
    preferred_target_language: 'ko',
    reading_mode_override: null,
    effective_reading_mode: 'source_only',
    metadata: { title: 'Settings Sync Paper', primer_shown: true },
    translated_pages: [],
    document_mode: 'research',
    document_type: 'research_paper',
    classification_status: 'confirmed',
  }
  const restartRequests = []
  let savedDefaultMode = 'source_only'

  await mockBaseRoutes(page, {
    documents: [docInherit],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ko', default_reading_mode: 'source_only' },
  })
  await page.route('**/api/settings/language', route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON()
      savedDefaultMode = body.default_reading_mode || 'bilingual'
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ui_locale: 'en', default_source_language: 'auto', target_language: 'ko', default_reading_mode: savedDefaultMode }),
    })
  })
  await page.route('**/api/library/doc-so-settings-sync/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/jobs/doc-so-settings-sync/restart', route => {
    restartRequests.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ job: { status: 'completed', total_pages: 1, completed_pages: [1] } }),
    })
  })
  await page.route('**/api/jobs/doc-so-settings-sync/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'completed', total_pages: 1, completed_pages: [1] }),
  }))
  await page.route('**/api/jobs/doc-so-settings-sync/page/1**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ page: 1, translation: '설정 변경으로 시작된 번역', sentences: [] }),
  }))

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'auto')
    location.hash = '#viewer?id=doc-so-settings-sync'
  })

  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)
  expect(restartRequests).toEqual([])

  // Change Settings -> Default reading mode from source_only to bilingual in shell -> live-syncs to document tab and starts job
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-translation').click()
  await page.locator('#setting-default-reading-mode').selectOption('bilingual')
  await page.locator('#close-settings-btn').click()

  await expect.poll(() => restartRequests.length).toBe(1)
  await expect(reader.locator('body')).not.toHaveClass(/source-only-mode/)
  await expect(reader.locator('body')).not.toHaveClass(/collapse-translation/)
  await expect(reader.locator('#trans-content-1')).toContainText('설정 변경으로 시작된 번역')
})

test('kebab target-language change from same-language Source-Only to Bilingual resets cache and restarts auto translation job', async ({ page }) => {
  const docSameLang = {
    ...ENGLISH_DOC,
    id: 'doc-so-kebab-auto',
    preferred_target_language: 'en',
  }
  const restartRequests = []
  let patchPayload = null
  let jobRestarted = false

  await mockBaseRoutes(page, {
    documents: [docSameLang],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/library/doc-so-kebab-auto/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/library/doc-so-kebab-auto/languages', route => {
    patchPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source_language: patchPayload.source_language,
        preferred_target_language: patchPayload.preferred_target_language,
        reading_mode: null,
        effective_reading_mode: patchPayload.preferred_target_language === 'en' ? 'source_only' : 'bilingual',
      }),
    })
  })
  await page.route('**/api/jobs/doc-so-kebab-auto/restart', route => {
    jobRestarted = true
    restartRequests.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify({ job: { status: 'completed', total_pages: 1, completed_pages: [1] } }),
    })
  })
  await page.route('**/api/jobs/doc-so-kebab-auto/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(jobRestarted
      ? { status: 'completed', total_pages: 1, completed_pages: [1] }
      : { status: 'idle', total_pages: 1, completed_pages: [] }),
  }))
  await page.route('**/api/jobs/doc-so-kebab-auto/page/1**', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ page: 1, translation: '日本語の自動翻訳結果', sentences: [] }),
  }))

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'auto')
    location.hash = '#viewer?id=doc-so-kebab-auto'
  })

  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)
  expect(restartRequests).toEqual([])

  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#document-target-lang').locator('..').locator('.provider-picker-btn').click()
  await reader.locator('#document-target-lang-picker-panel [data-value="ja"]').click()

  await expect.poll(() => patchPayload).toEqual({
    source_language: 'auto',
    preferred_target_language: 'ja',
  })
  await expect.poll(() => restartRequests.length).toBe(1)
  await expect(reader.locator('body')).not.toHaveClass(/source-only-mode/)
  await expect(reader.locator('body')).not.toHaveClass(/collapse-translation/)
  await expect(reader.locator('#trans-content-1')).toContainText('日本語の自動翻訳結果')
})

for (const translationMode of ['auto', 'scroll', 'pane']) {
  test(`toggling a previously translated PDF from Source-Only back to Bilingual renders cached translations instead of sticking on Waiting (${translationMode} mode)`, async ({ page }) => {
    const docId = `doc-so-cached-${translationMode}`
    const cachedDoc = {
      id: docId,
      filename: `Cached_${translationMode}.pdf`,
      total_pages: 1,
      source_language: 'auto',
      detected_source_language: 'en',
      preferred_target_language: 'ja',
      reading_mode_override: null,
      effective_reading_mode: 'source_only',
      metadata: { title: `Cached ${translationMode}`, primer_shown: true },
      translated_pages: [1],
      document_mode: 'research',
      document_type: 'research_paper',
      classification_status: 'confirmed',
    }
    const fetchedPages = []
    const restartCalls = []

    await mockBaseRoutes(page, {
      documents: [cachedDoc],
      languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ja', default_reading_mode: 'source_only' },
    })
    await page.route(`**/api/library/${docId}/pdf`, route => route.fulfill({
      status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
    }))
    await page.route(`**/api/library/${docId}/translation/1**`, route => {
      fetchedPages.push(1)
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ page: 1, translation: `キャッシュ済み翻訳 (${translationMode})`, sentences: [] }),
      })
    })
    await page.route(`**/api/library/${docId}/languages`, route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source_language: 'auto',
        preferred_target_language: 'ja',
        reading_mode: 'bilingual',
        effective_reading_mode: 'bilingual',
      }),
    }))
    await page.route(`**/api/jobs/${docId}/status`, route => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'completed', total_pages: 1, completed_pages: [1] }),
    }))
    await page.route(`**/api/jobs/${docId}/restart`, route => {
      restartCalls.push(route.request().postDataJSON())
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ job: { status: 'completed', total_pages: 1, completed_pages: [1] } }) })
    })

    await gotoApp(page)
    await page.evaluate(({ id, mode }) => {
      localStorage.setItem('easypaper_translation_mode_research', mode)
      location.hash = `#viewer?id=${id}`
    }, { id: docId, mode: translationMode })

    const reader = activeReader(page)
    await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
    await expect(reader.locator('body')).toHaveClass(/source-only-mode/)
    expect(fetchedPages).toEqual([])

    await reader.locator('#reading-mode-toggle-btn').click()
    await expect(reader.locator('body')).not.toHaveClass(/source-only-mode/)
    await expect(reader.locator('body')).not.toHaveClass(/collapse-translation/)
    await expect(reader.locator('#trans-content-1')).toContainText(`キャッシュ済み翻訳 (${translationMode})`)
    expect(fetchedPages).toEqual([1])
    expect(restartCalls).toEqual([])
  })
}

test('changing #setting-target-lang from same-language Source-Only activates Bilingual translation exactly once', async ({ page }) => {
  const docInheritSame = {
    id: 'doc-so-target-once',
    filename: 'SameLangInherit.pdf',
    total_pages: 1,
    source_language: 'auto',
    detected_source_language: 'en',
    preferred_target_language: null,
    reading_mode_override: null,
    effective_reading_mode: 'source_only',
    metadata: { title: 'Same Language Inherit Paper', primer_shown: true },
    translated_pages: [],
    document_mode: 'research',
    document_type: 'research_paper',
    classification_status: 'confirmed',
  }
  const restartRequests = []
  let putCompleted = false

  await mockBaseRoutes(page, {
    documents: [docInheritSame],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en', default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/settings/language', async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON()
      await new Promise(resolve => setTimeout(resolve, 100))
      putCompleted = true
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ui_locale: 'en', default_source_language: 'auto', target_language: 'en', default_reading_mode: 'bilingual' }),
    })
  })
  await page.route('**/api/library/doc-so-target-once/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/jobs/doc-so-target-once/restart', route => {
    restartRequests.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ job: { status: 'completed', total_pages: 1, completed_pages: [1] } }),
    })
  })
  await page.route('**/api/jobs/doc-so-target-once/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'completed', total_pages: 1, completed_pages: [1] }),
  }))
  await page.route('**/api/jobs/doc-so-target-once/page/1**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ page: 1, translation: '一度だけ開始された翻訳', sentences: [] }),
  }))

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'auto')
    location.hash = '#viewer?id=doc-so-target-once'
  })

  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)
  expect(restartRequests).toEqual([])

  // Dispatch #setting-target-lang change inside the active document runtime (where both listeners are attached)
  await reader.locator('#setting-target-lang').evaluate(el => {
    el.value = 'ja'
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })

  await expect.poll(() => putCompleted).toBe(true)
  await page.waitForTimeout(200)
  expect(restartRequests).toHaveLength(1)
  await expect(reader.locator('body')).not.toHaveClass(/source-only-mode/)
  await expect(reader.locator('#trans-content-1')).toContainText('一度だけ開始された翻訳')
})

test('toggling Source-Only -> Bilingual -> Source-Only -> Bilingual mid-prefetch does not wedge translation cache', async ({ page }) => {
  const docMidPrefetch = {
    id: 'doc-so-mid-prefetch',
    filename: 'MidPrefetch.pdf',
    total_pages: 1,
    source_language: 'auto',
    detected_source_language: 'en',
    preferred_target_language: 'ja',
    reading_mode_override: 'source_only',
    effective_reading_mode: 'source_only',
    metadata: { title: 'Mid Prefetch Paper', primer_shown: true, reading_mode: 'source_only' },
    translated_pages: [1],
    document_mode: 'research',
    document_type: 'research_paper',
    classification_status: 'confirmed',
  }
  let page1FetchCount = 0
  let releaseFirstPage1Fetch = null
  const firstPage1FetchStarted = new Promise(resolve => {
    page.on('request', req => {
      if (req.url().includes('/api/library/doc-so-mid-prefetch/translation/1')) resolve()
    })
  })

  await mockBaseRoutes(page, {
    documents: [docMidPrefetch],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ja', default_reading_mode: 'source_only' },
  })
  await page.route('**/api/library/doc-so-mid-prefetch/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/library/doc-so-mid-prefetch/languages', route => {
    const body = route.request().postDataJSON() || {}
    const mode = body.reading_mode || 'bilingual'
    docMidPrefetch.reading_mode_override = mode
    docMidPrefetch.effective_reading_mode = mode
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source_language: 'auto',
        preferred_target_language: 'ja',
        reading_mode: mode,
        effective_reading_mode: mode,
      }),
    })
  })
  await page.route('**/api/library/doc-so-mid-prefetch/translation/1**', async route => {
    page1FetchCount += 1
    if (page1FetchCount === 1) {
      await new Promise(resolve => { releaseFirstPage1Fetch = resolve })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ page: 1, translation: 'プリフェッチ復帰翻訳', sentences: [] }),
    })
  })
  await page.route('**/api/jobs/doc-so-mid-prefetch/status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'completed', total_pages: 1, completed_pages: [1] }),
  }))

  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'auto')
    location.hash = '#viewer?id=doc-so-mid-prefetch'
  })

  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/, { timeout: 20000 })
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)
  expect(page1FetchCount).toBe(0)

  // Switch Source-Only -> Bilingual so activateBilingualTranslation() starts prefetchCompletedTranslations()
  await reader.locator('#reading-mode-toggle-btn').click()
  await firstPage1FetchStarted

  // Immediately toggle back to Source-Only while page 1's prefetch is still in flight
  await reader.locator('#toolbar-kebab-btn').click()
  await reader.locator('#viewer-reading-mode-btn').click()
  await expect(reader.locator('body')).toHaveClass(/source-only-mode/)

  // Let the aborted prefetch resolve while in Source-Only mode (must clear '__fetching__' sentinel)
  releaseFirstPage1Fetch()
  await page.waitForTimeout(100)

  // Toggle back to Bilingual: page 1 must re-fetch and render (not stay wedged on '__fetching__')
  await reader.locator('#reading-mode-toggle-btn').click()
  await expect(reader.locator('body')).not.toHaveClass(/source-only-mode/)
  await expect(reader.locator('#trans-content-1')).toContainText('プリフェッチ復帰翻訳')
  expect(page1FetchCount).toBeGreaterThanOrEqual(2)
})
