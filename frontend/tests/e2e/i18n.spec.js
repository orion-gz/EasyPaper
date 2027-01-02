import { test, expect } from '@playwright/test'
import { openReaderTools, activeReader, evaluateReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

test('stored locale is applied on the unauthenticated login screen', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('easypaper_ui_locale', 'en'))
  await mockBaseRoutes(page)
  await page.route('**/api/auth/check', route => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ detail: '인증이 필요합니다.' }) }))
  await page.goto('/index.html')
  await expect(page.locator('#login-screen')).toHaveClass(/active/)
  await expect(page.locator('#login-ui-locale')).toHaveValue('en')
  await expect(page.locator('#login-form button[type="submit"]')).toHaveText('Sign in')
  const localeBox = await page.locator('.login-language-selector').boundingBox()
  const themeBox = await page.locator('#global-theme-toggle-btn').boundingBox()
  expect(localeBox).not.toBeNull()
  expect(themeBox).not.toBeNull()
  expect(Math.abs(localeBox.y - themeBox.y)).toBeLessThanOrEqual(1)
  expect(localeBox.x + localeBox.width).toBeLessThan(themeBox.x)
  await expect.poll(() => visibleKoreanUi(page)).toEqual([])
})

test('server locale wins and navigation renders in English', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('easypaper_ui_locale', 'ko'))
  await mockBaseRoutes(page, { languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'fr' } })
  await page.goto('/index.html')
  await expect(page.locator('#library-screen')).toHaveClass(/active/)
  await expect(page.locator('.sidebar-nav-item[data-page="library"] .sidebar-nav-label')).toHaveText('Paper library')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
})

test('locale selector updates onboarding immediately without reload', async ({ page }) => {
  await mockBaseRoutes(page, { workspaceSettings: { onboarding_version: 0 }, languageSettings: { ui_locale: 'ko', default_source_language: 'auto', target_language: 'ko' } })
  await page.goto('/index.html')
  await expect(page.locator('#onboarding-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('.onboarding-header-actions > .onboarding-locale-label + #onboarding-close-btn')).toBeVisible()
  await expect(page.locator('#onboarding-purpose h3')).toHaveText('EasyPaper를 어떤 용도로 사용하시나요?')
  await page.selectOption('#onboarding-ui-locale', 'en')
  await expect(page.locator('#onboarding-purpose h3')).toHaveText('How will you use EasyPaper?')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
})

async function visibleKoreanUi(page, reader = false) {
  const evaluate = reader ? (fn => evaluateReader(page, fn)) : (fn => page.evaluate(fn))
  return evaluate(() => {
    const excluded = '[dir="auto"], [data-i18n-skip], .pdf-page, .translation-content, .chat-message-content, .memo-content'
    const visible = element => {
      const style = getComputedStyle(element)
      return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
    }
    const findings = []
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const parent = node.parentElement
      const value = node.nodeValue.replace(/\s+/g, ' ').trim()
      if (parent && visible(parent) && !parent.closest(excluded) && /[가-힣]/.test(value) && value !== '한국어') findings.push(value)
    }
    for (const element of document.querySelectorAll('[title], [placeholder], [aria-label]')) {
      if (!visible(element) || element.closest(excluded)) continue
      for (const attribute of ['title', 'placeholder', 'aria-label']) {
        const value = element.getAttribute(attribute) || ''
        if (/[가-힣]/.test(value)) findings.push(attribute + ': ' + value)
      }
    }
    return [...new Set(findings)]
  })
}

test('English locale has no visible Korean UI across workspace routes', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [], languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' } })
  await page.goto('/index.html')
  for (const pageId of ['library', 'dashboard', 'history', 'chats', 'notes', 'graph']) {
    await page.click(`.sidebar-nav-item[data-page="${pageId}"]`)
    await expect(page.locator(`#page-${pageId}`)).toHaveClass(/active/)
    await expect.poll(() => visibleKoreanUi(page)).toEqual([])
    if (pageId === 'library') {
      await page.click('#lib-upload-btn')
      await expect.poll(() => visibleKoreanUi(page)).toEqual([])
    }
  }
  await page.click('#sidebar-settings-btn')
  await expect(page.locator('#settings-modal')).not.toHaveClass(/hidden/)
  await expect.poll(() => visibleKoreanUi(page)).toEqual([])
})


test('English locale has no visible Korean UI in the PDF viewer', async ({ page }) => {
  const doc = { id: 'doc-i18n-viewer', filename: 'Viewer.pdf', total_pages: 1, source_language: 'en', detected_source_language: 'en', preferred_target_language: 'fr', metadata: { title: 'Viewer document' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc], languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'fr' } })
  await page.route('**/api/library/doc-i18n-viewer/pdf', route => route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-i18n-viewer' })
  await expect(activeReader(page).locator('#viewer-screen')).toHaveClass(/active/)
  await expect(activeReader(page).locator('#viewer-scroll-container')).toBeVisible()
  await expect.poll(() => visibleKoreanUi(page, true)).toEqual([])
  await expect(activeReader(page).locator('#document-find')).toBeVisible()
  await openReaderTools(activeReader(page))
  await expect(activeReader(page).locator('#chat-sidebar')).not.toHaveClass(/hidden/)
  await expect.poll(() => visibleKoreanUi(page, true)).toEqual([])
  await evaluateReader(page, () => {
    document.querySelector('#primer-modal').classList.remove('hidden')
    document.querySelector('#primer-loading').classList.add('hidden')
    document.querySelector('#primer-body').classList.remove('hidden')
  })
  await expect(activeReader(page).locator('#primer-modal')).not.toHaveClass(/hidden/)
  await expect.poll(() => visibleKoreanUi(page, true)).toEqual([])
})

// "초록" is both a paper's abstract and the name of a highlight colour in the screen texts.
test('translated text and AI answers keep words that are also screen texts', async ({ page }) => {
  const doc = { id: 'doc-abstract', filename: 'Abstract.pdf', total_pages: 1, document_mode: 'research', metadata: { title: 'Abstract', primer_shown: true }, translated_pages: [1] }
  await mockBaseRoutes(page, { documents: [doc], languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'ko' } })
  await page.route('**/api/library/doc-abstract/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/doc-abstract/translation/1*', route => route.fulfill({ json: { page: 1, translation: '초록\n\n본문입니다.', sentences: [] } }))
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [] } }))
  await page.route('**/api/chat/stream', route => route.fulfill({ contentType: 'text/event-stream', body: [
    ['conversation', { id: 'c1', kind: 'document', target: 'doc-abstract', title: 'q' }], ['answer', { delta: '**초록**' }], ['done', {}],
  ].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('') }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-abstract' })
  const reader = activeReader(page)
  await expect(reader.locator('.cached-badge')).toHaveText('Cache', { timeout: 20000 })
  await expect(reader.locator('.trans-text')).toContainText('본문입니다.')
  await expect(reader.locator('.trans-text')).toContainText('초록')

  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-input').fill('q')
  await page.locator('#ai-panel-input').press('Enter')
  await expect(page.locator('#ai-panel-messages .chat-message.assistant .message-actions').last()).toBeVisible()
  await expect(page.locator('#ai-panel-messages .chat-message.assistant .message-bubble').last()).toHaveText('초록')
})

test('viewer language pickers share the model picker grid and persist custom selections', async ({ page }) => {
  const doc = {
    id: 'doc-language-picker', filename: 'Languages.pdf', total_pages: 1,
    source_language: 'auto', detected_source_language: 'mul', preferred_target_language: 'fr',
    metadata: { title: 'Language picker document' }, translated_pages: [],
  }
  let languagePayload = null
  await mockBaseRoutes(page, {
    documents: [doc],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'fr' },
  })
  await page.route('**/api/library/doc-language-picker/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/library/doc-language-picker/languages', route => {
    languagePayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source_language: languagePayload.source_language,
        preferred_target_language: languagePayload.preferred_target_language,
      }),
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-language-picker' })
  await expect(activeReader(page).locator('#viewer-screen')).toHaveClass(/active/)
  await activeReader(page).locator('#toolbar-kebab-btn').click()

  const buttons = [
    activeReader(page).locator('#document-source-lang').locator('..').locator('.provider-picker-btn'),
    activeReader(page).locator('#document-target-lang').locator('..').locator('.provider-picker-btn'),
    activeReader(page).locator('#viewer-trans-provider .provider-picker-btn'),
  ]
  // The menu grows while it opens, so measure it at rest
  const menu = activeReader(page).locator('#toolbar-kebab-menu')
  await expect(menu).toBeVisible()
  await menu.evaluate(el => Promise.allSettled(el.getAnimations().map(animation => animation.finished)))
  const boxes = await Promise.all(buttons.map(button => button.boundingBox()))
  expect(boxes.every(Boolean)).toBe(true)
  expect(Math.max(...boxes.map(box => box.width)) - Math.min(...boxes.map(box => box.width))).toBeLessThan(1)
  expect(Math.max(...boxes.map(box => box.x)) - Math.min(...boxes.map(box => box.x))).toBeLessThan(1)
  expect(Math.abs((boxes[1].y - boxes[0].y) - (boxes[2].y - boxes[1].y))).toBeLessThan(1)
  const labelColumn = await activeReader(page).locator('.kebab-translation-grid').evaluate(grid => {
    const firstTrack = parseFloat(getComputedStyle(grid).gridTemplateColumns)
    const widestLabel = Math.max(...[...grid.querySelectorAll('.kebab-menu-label')]
      .map(label => label.getBoundingClientRect().width))
    return { firstTrack, widestLabel }
  })
  expect(labelColumn.firstTrack - labelColumn.widestLabel).toBeLessThan(1)
  await expect(activeReader(page).locator('#document-language-status')).toContainText('Multiple source languages detected')
  const statusStyle = await activeReader(page).locator('#document-language-status').evaluate(status => {
    const style = getComputedStyle(status)
    return {
      bodyColor: getComputedStyle(document.body).color,
      color: style.color,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
    }
  })
  expect(statusStyle.fontSize).toBe('12px')
  expect(Number(statusStyle.fontWeight)).toBeGreaterThanOrEqual(700)
  expect(statusStyle.color).not.toBe(statusStyle.bodyColor)

  // The panels are position: fixed here, so a percentage width would follow the viewport.
  const panelWidths = []
  for (const button of [buttons[2], buttons[1], buttons[0]]) {
    await button.click()
    const panel = button.locator('xpath=following-sibling::*[contains(@class, "provider-picker-panel")]')
    await expect(panel).toBeVisible()
    panelWidths.push((await panel.boundingBox()).width)
  }
  expect(Math.max(...panelWidths) - Math.min(...panelWidths)).toBeLessThan(1)

  await expect(buttons[0]).toHaveAttribute('aria-expanded', 'true')
  await activeReader(page).locator('#document-source-lang-picker-panel [data-value="ja"]').click()
  await expect(buttons[0]).toContainText('Japanese')
  await expect(buttons[0]).toHaveAttribute('aria-expanded', 'false')
  await expect.poll(() => languagePayload).toEqual({
    source_language: 'ja',
    preferred_target_language: 'fr',
  })
})


test('Korean locale renders every workspace route in Korean', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('easypaper_ui_locale', 'en'))
  await mockBaseRoutes(page, { documents: [], languageSettings: { ui_locale: 'ko', default_source_language: 'auto', target_language: 'ko' } })
  await page.goto('/index.html')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
  await expect(page.locator('.sidebar-nav-item[data-page="library"] .sidebar-nav-label')).toHaveText('논문 라이브러리')
  for (const pageId of ['library', 'dashboard', 'history', 'chats', 'notes', 'graph']) {
    await page.click(`.sidebar-nav-item[data-page="${pageId}"]`)
    const screen = page.locator(`#page-${pageId}`)
    await expect(screen).toHaveClass(/active/)
    await expect(screen).toContainText(/[가-힣]/)
  }
  await page.click('#sidebar-settings-btn')
  await expect(page.locator('#settings-modal')).toContainText('설정')
})

test('live locale switch updates persistent viewer memo toggle and cached export format menu', async ({ page }) => {
  const doc = {
    id: 'doc-i18n-live-switch', filename: 'LiveSwitch.pdf', total_pages: 1,
    source_language: 'en', detected_source_language: 'en', preferred_target_language: 'fr',
    metadata: { title: 'Live switch document' }, translated_pages: [],
  }
  await mockBaseRoutes(page, {
    documents: [doc],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'fr' },
  })
  await page.route('**/api/library/doc-i18n-live-switch/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-i18n-live-switch' })
  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen')).toHaveClass(/active/)

  // Open kebab menu, verify English labels, toggle hide-all memos, and instantiate export format menu singleton.
  await reader.locator('#toolbar-kebab-btn').click()
  const hideBtn = reader.locator('#memos-hide-all-btn')
  await expect(hideBtn.locator('span')).toHaveText('Hide memos')
  await expect(hideBtn).toHaveAttribute('title', 'Hide all memos (keep highlights visible)')
  await hideBtn.click()
  await expect(hideBtn.locator('span')).toHaveText('Show all hidden memos')
  await expect(hideBtn).toHaveAttribute('title', 'Show all hidden memos')

  await reader.locator('#export-btn').click()
  const exportMenu = reader.locator('#export-format-menu')
  await expect(exportMenu).not.toHaveClass(/hidden/)
  await expect(exportMenu.locator('[data-format="md"]')).toContainText('Markdown (.md)')
  await expect(exportMenu.locator('[data-format="pdf"]')).toContainText('PDF (with translations & notes)')

  // Switch UI locale live from English -> Korean without reloading.
  await page.locator('#setting-ui-locale').evaluate(el => {
    el.value = 'ko'
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(hideBtn.locator('span')).toHaveText('숨긴 메모 모두 표시')
  await expect(hideBtn).toHaveAttribute('title', '숨긴 메모 모두 표시')
  await expect(exportMenu.locator('[data-format="md"]')).toContainText('마크다운 (.md)')
  await expect(exportMenu.locator('[data-format="pdf"]')).toContainText('PDF (번역·주석 포함)')

  // Switch back live from Korean -> English without reloading and toggle back.
  await page.locator('#setting-ui-locale').evaluate(el => {
    el.value = 'en'
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(hideBtn.locator('span')).toHaveText('Show all hidden memos')
  await expect(hideBtn).toHaveAttribute('title', 'Show all hidden memos')
  await expect(exportMenu.locator('[data-format="md"]')).toContainText('Markdown (.md)')
  await expect(exportMenu.locator('[data-format="pdf"]')).toContainText('PDF (with translations & notes)')
})

test('Japanese and Simplified Chinese locales switch live and render workspace without Korean UI', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [], languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' } })
  await page.goto('/index.html')
  await expect(page.locator('#library-screen')).toHaveClass(/active/)

  // Verify all 4 locales are present in the settings selector
  await page.click('#sidebar-settings-btn')
  await expect(page.locator('#settings-modal')).not.toHaveClass(/hidden/)
  const options = await page.locator('#setting-ui-locale option').evaluateAll(els => els.map(el => el.value))
  expect(options).toEqual(['en', 'ko', 'ja', 'zh-Hans'])

  // Switch live to Japanese
  await page.selectOption('#setting-ui-locale', 'ja')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja')
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
  await expect(page.locator('.sidebar-nav-item[data-page="library"] .sidebar-nav-label')).toHaveText('論文ライブラリ')
  await expect.poll(() => visibleKoreanUi(page)).toEqual([])

  // Switch live to Simplified Chinese
  await page.selectOption('#setting-ui-locale', 'zh-Hans')
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans')
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
  await expect(page.locator('.sidebar-nav-item[data-page="library"] .sidebar-nav-label')).toHaveText('论文库')
  await expect.poll(() => visibleKoreanUi(page)).toEqual([])

  // Close settings and verify workspace routes render cleanly in zh-Hans with zero Korean leakage
  await page.click('#close-settings-btn')
  await expect(page.locator('#settings-modal')).toHaveClass(/hidden/)
  for (const pageId of ['library', 'dashboard', 'history', 'chats', 'notes', 'graph']) {
    await page.click(`.sidebar-nav-item[data-page="${pageId}"]`)
    await expect(page.locator(`#page-${pageId}`)).toHaveClass(/active/)
    await expect.poll(() => visibleKoreanUi(page)).toEqual([])
  }
})
