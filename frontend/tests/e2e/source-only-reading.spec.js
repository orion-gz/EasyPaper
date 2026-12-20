import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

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

  // Re-expanding via Easy English removes .is-source-only and shows Easy English tab
  await reader.locator('#source-only-easy-english-btn').click()
  await expect(reader.locator('.article-viewer')).not.toHaveClass(/is-source-only/)
  await expect(reader.locator('#easy-english-content-1')).toBeVisible()
  await expect(reader.locator('#trans-tab-1-translation')).toBeHidden()

  // Switching target language to Korean switches to Bilingual and starts translation polling
  await reader.locator('#trans-block-1 .trans-target-switcher').selectOption('ko')
  await expect.poll(() => patchPayload?.preferred_target_language).toBe('ko')
  await expect(reader.locator('.article-viewer')).not.toHaveClass(/is-source-only/)
  await expect.poll(() => jobPageRequests.length).toBeGreaterThan(0)
})

test('first-launch target_language=null derives from navigator.languages and Settings persists default_reading_mode', async ({ page }) => {
  let savedSettingsPayload = null
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', { value: ['ja-JP', 'en-US'], configurable: true })
  })
  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: null, default_reading_mode: 'bilingual' },
  })
  await page.route('**/api/settings/language', route => {
    if (route.request().method() === 'PUT') {
      savedSettingsPayload = route.request().postDataJSON()
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(savedSettingsPayload) })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ui_locale: 'en', default_source_language: 'auto', target_language: null, default_reading_mode: 'bilingual' }),
    })
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-translation').click()
  await expect(page.locator('#setting-target-lang')).toHaveValue('ja')
  await expect(page.locator('#setting-default-reading-mode')).toHaveValue('bilingual')

  await page.locator('#setting-default-reading-mode').selectOption('source_only')
  await expect.poll(() => savedSettingsPayload).toMatchObject({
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
