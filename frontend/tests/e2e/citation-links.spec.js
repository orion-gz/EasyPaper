import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, mockBaseRoutes, multipagePdf, gotoApp, SAMPLE_PDF_CITATION, waitForReaderReady } from './helpers.js'

test('Focus reference preview follows its sentence and is hidden only in Focus mode when configured', async ({ page }) => {
  test.setTimeout(60000)
  const doc = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-C/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_CITATION }))
  await page.route('**/api/library/doc-C/references', route => route.fulfill({ json: { references: { '1': 'Vaswani et al. Attention Is All You Need. 2017.' } } }))
  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_focus_mode_enabled_research', 'true')
    localStorage.setItem('easypaper_focus_scale_research', '150')
    location.hash = '#viewer?id=doc-C'
  })
  const marker = activeReader(page).locator('.citation-marker-box').first()
  await expect(marker).toBeVisible({ timeout: 15000 })
  await marker.hover()
  // Focus magnifies and moves the real citation control on the next frame.
  // Follow the relocated marker before checking its hover preview.
  await expect(marker).toHaveCSS('transform', /matrix/)
  await marker.hover()
  const tooltip = activeReader(page).locator('.citation-tooltip')
  await expect(tooltip).toBeVisible()
  await expect(activeReader(page).locator('.focus-mode-layer')).toBeVisible()
  await expect(tooltip).toHaveCSS('filter', 'none')
  await expect.poll(() => evaluateReader(page, () => {
    const preview = document.querySelector('.citation-tooltip').getBoundingClientRect()
    return [...document.querySelectorAll('.focus-mode-magnification')].flatMap(e => e.focusRects).every(r =>
      preview.right <= r.left || preview.left >= r.left + r.width || preview.bottom <= r.top || preview.top >= r.top + r.height)
  })).toBe(true)
  await page.mouse.move(10, 10)
  await page.evaluate(() => { location.hash = '#library' })
  await expect(page.locator('.workspace-document-frame:not([hidden])')).toHaveCount(0)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-viewer"]').click()
  await page.locator('#setting-focus-hide-overlays').locator('..').click()
  await page.locator('#close-settings-btn').click()
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  await marker.hover()
  await expect(tooltip).toBeHidden()
  await activeReader(page).locator('#viewer-focus-toggle').click()
  await marker.hover()
  await expect(tooltip).toBeVisible()
})

test('참고문헌 목록에 있는 번호의 본문 인용 표기만 클릭 가능한 오버레이가 생기고, 클릭하면 원문 텍스트와 함께 툴팁이 뜬다', async ({ page }) => {
  const docC = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation Sample Paper' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docC] })
  await page.route('**/api/library/doc-C/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_CITATION }))
  // [2]는 참고문헌 목록에서 의도적으로 제외 - 목록에 없는 번호는 클릭 불가능해야 한다
  await page.route('**/api/library/doc-C/references', route =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ references: { '1': 'Vaswani et al. Attention Is All You Need. 2017.' } }),
    }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  await page.waitForTimeout(1500)

  const markerBoxes = activeReader(page).locator('.citation-marker-box')
  await expect(markerBoxes).toHaveCount(1)
  await expect(markerBoxes.first()).toHaveAttribute('data-ref-num', '1')

  await markerBoxes.first().click()
  await expect(activeReader(page).locator('.citation-tooltip')).not.toHaveClass(/hidden/)
  await expect(activeReader(page).locator('.citation-tooltip-text')).toHaveText('Vaswani et al. Attention Is All You Need. 2017.')
  await expect(activeReader(page).locator('.citation-card-title')).not.toBeEmpty()
  await activeReader(page).locator('.citation-card-close').click()
  await expect(activeReader(page).locator('.citation-tooltip')).toHaveClass(/hidden/)
  await expect(markerBoxes.first()).toBeFocused()
})

test('툴팁에서 원문 링크 찾기를 누르면 결과 링크가 표시되고, 클릭하면 새 탭으로 열린다', async ({ page, context }) => {
  const docC = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation Sample Paper' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docC] })
  await page.route('**/api/library/doc-C/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_CITATION }))
  await page.route('**/api/library/doc-C/references', route =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ references: { '1': 'Vaswani et al. Attention Is All You Need. 2017.' } }),
    }))
  await page.route('**/api/library/doc-C/references/1', route =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ title: 'Attention Is All You Need', url: 'https://arxiv.org/abs/1706.03762', year: 2017 }),
    }))
  await context.route('https://arxiv.org/**', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  await page.waitForTimeout(1500)

  await activeReader(page).locator('.citation-marker-box').first().click()
  await activeReader(page).locator('.citation-tooltip-resolve-btn').click()
  await expect(activeReader(page).locator('.citation-tooltip-result a')).toContainText('Attention Is All You Need (2017)')

  const [popup] = await Promise.all([
    context.waitForEvent('page'),
    activeReader(page).locator('.citation-tooltip-result a').click(),
  ])
  await popup.waitForLoadState('domcontentloaded')
  expect(popup.url()).toBe('https://arxiv.org/abs/1706.03762')
})

test('원문 링크를 찾지 못하면 안내 문구가 뜨고, Google Scholar 검색 버튼으로 대체 검색을 할 수 있다', async ({ page, context }) => {
  const docC = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation Sample Paper' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docC] })
  await page.route('**/api/library/doc-C/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_CITATION }))
  await page.route('**/api/library/doc-C/references', route =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ references: { '1': 'Vaswani et al. Attention Is All You Need. 2017.' } }),
    }))
  await page.route('**/api/library/doc-C/references/1', route =>
    route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: '외부에서 일치하는 논문을 찾지 못했습니다.' }) }))
  await context.route('https://scholar.google.com/**', route =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<html></html>' }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  await page.waitForTimeout(1500)

  await activeReader(page).locator('.citation-marker-box').first().click()
  await activeReader(page).locator('.citation-tooltip-resolve-btn').click()
  await expect(activeReader(page).locator('.citation-tooltip-result')).toHaveText('원문 링크를 찾지 못했습니다. Google Scholar 검색을 이용해보세요.')
  // Response-driven repositioning can move the dialog away from the pointer.
  // An explicitly used dialog must outlive the 220ms hover-dismiss timer.
  await activeReader(page).locator('.citation-tooltip').dispatchEvent('mouseleave')
  await page.waitForTimeout(350)
  await expect(activeReader(page).locator('.citation-tooltip-scholar-btn')).toBeVisible()

  const [popup] = await Promise.all([
    context.waitForEvent('page'),
    activeReader(page).locator('.citation-tooltip-scholar-btn').click(),
  ])
  await popup.waitForLoadState('domcontentloaded')
  expect(decodeURIComponent(popup.url())).toBe('https://scholar.google.com/scholar?q="Attention Is All You Need"')
})

test('인용 표기가 아닌 다른 곳을 클릭하면(예: 스크롤) 열려 있던 툴팁이 닫힌다', async ({ page }) => {
  const docC = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation Sample Paper' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docC] })
  await page.route('**/api/library/doc-C/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_CITATION }))
  await page.route('**/api/library/doc-C/references', route =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ references: { '1': 'Vaswani et al. Attention Is All You Need. 2017.' } }),
    }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  await page.waitForTimeout(1500)

  await activeReader(page).locator('.citation-marker-box').first().click()
  await expect(activeReader(page).locator('.citation-tooltip')).not.toHaveClass(/hidden/)

  await evaluateReader(page, () => document.querySelector('#viewer-scroll-container')?.dispatchEvent(new Event('scroll', { bubbles: true })))
  await expect(activeReader(page).locator('.citation-tooltip')).toHaveClass(/hidden/)
})

test('참고문헌이 길어 툴팁 내부를 스크롤해도 툴팁이 닫히지 않는다', async ({ page }) => {
  const docC = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation Sample Paper' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docC] })
  await page.route('**/api/library/doc-C/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_CITATION }))
  await page.route('**/api/library/doc-C/references', route =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ references: { '1': 'Vaswani et al. ' + 'A long citation entry '.repeat(80) + ' Attention Is All You Need. 2017.' } }),
    }))

  await page.addInitScript(() => localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click'))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  await waitForReaderReady(page)

  await activeReader(page).locator('.citation-marker-box').first().evaluate(marker => marker.click())
  const tooltip = activeReader(page).locator('.citation-tooltip')
  await expect(tooltip).not.toHaveClass(/hidden/)
  await expect.poll(() => tooltip.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)

  await tooltip.evaluate(el => {
    el.scrollTop = 100
    el.dispatchEvent(new Event('scroll'))
  })

  await expect(tooltip).not.toHaveClass(/hidden/)
  await expect.poll(() => tooltip.evaluate(el => el.scrollTop)).toBeGreaterThan(0)
})

test('citation previews follow click mode and live activation changes', async ({ page }) => {
  const doc = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation' }, translated_pages: [] }
  await page.addInitScript(() => localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click'))
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-C/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_CITATION }))
  await page.route('**/api/library/doc-C/references', route => route.fulfill({ json: { references: { '1': 'Vaswani et al. Attention Is All You Need. 2017.' } } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  const marker = activeReader(page).locator('.citation-marker-box').first()
  const tooltip = activeReader(page).locator('.citation-tooltip')
  await expect(marker).toBeVisible()
  await marker.hover()
  await expect(tooltip).toBeHidden()
  await marker.click()
  await expect(tooltip).toBeVisible()
  await page.mouse.move(10, 10)
  await page.waitForTimeout(350)
  await expect(tooltip).toBeVisible()
  await activeReader(page).locator('.citation-tooltip-resolve-btn').press('Escape')
  await expect(tooltip).toBeHidden()
  await marker.press('Enter')
  await expect(tooltip).toBeVisible()
  await page.evaluate(() => localStorage.setItem('easypaper_figure_overlay_trigger_research', 'hover'))
  await expect(tooltip).toBeHidden()
  await marker.hover()
  await expect(tooltip).toBeVisible()
  await page.evaluate(() => localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click'))
  await expect(tooltip).toBeHidden()
  await marker.hover()
  await expect(tooltip).toBeHidden()
})

test('a citation that continues below a line with an index has its marker', async ({ page }) => {
  const doc = { id: 'doc-C', filename: 'Citation.pdf', total_pages: 1, metadata: { title: 'Citation' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-C/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(1, () => `BT /F1 10 Tf
1 0 0 1 72 700 Tm (The state x) Tj /F1 7 Tf 1 0 0 1 122 696 Tm (L-1) Tj
/F1 10 Tf 1 0 0 1 133 700 Tm (is inferred by variational inference \\(Beal, 2003; Jordan, Ghahramani,) Tj
1 0 0 1 72 689 Tm (Jaakkola, & Saul, 1998; Wainwright & Jordan, 2008\\). In general, it approximates the posterior.) Tj ET`) }))
  await page.route('**/api/library/doc-C/references', route => route.fulfill({ json: { style: 'author-year', start_page: 2, references: {
    beal2003: 'Beal, M. J. (2003). Variational algorithms.', jordan1998: 'Jordan, M. I., et al. (1998). An introduction.',
    wainwright2008: 'Wainwright, M. J., & Jordan, M. I. (2008). Graphical models.' } } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-C' })
  await expect(activeReader(page).locator('.citation-marker-box').first()).toBeAttached({ timeout: 15000 })
  // The citation is drawn as one box on each of its two lines.
  const marked = await activeReader(page).locator('.citation-marker-box').evaluateAll(boxes => [...new Set(boxes.map(box => box.dataset.refNum))])
  expect(marked).toEqual(['beal2003', 'jordan1998', 'wainwright2008'])
})
