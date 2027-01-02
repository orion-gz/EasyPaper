import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp } from './helpers.js'

function multipagePdf(count, contentForPage, pageAttributes = '') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (let i = 0; i < count; i++) {
    const content = contentForPage?.(i + 1) ?? `BT /F1 18 Tf 50 700 Td (Page ${i + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R ${pageAttributes} /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 << /Type /Font /Subtype /Type1 /BaseFont /Courier >> >> >> /Contents ${5 + i * 2} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${object}\nendobj\n` })
  const xref = pdf.length
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  pdf += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf)
}

async function openFigureReader(page, { autoExplain = false, figureExplanationMode = 'manual', hasFigureExplanations = false, trigger = 'click', onExplainRoute } = {}) {
  const labels = ['Figure 1', 'Table 1', 'Equation 1']
  const doc = { id: 'fig-doc', filename: 'Figures.pdf', total_pages: 2, metadata: { title: 'Figures' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.addInitScript(({ autoExplain, figureExplanationMode, trigger }) => {
    localStorage.setItem('easypaper_figure_overlay_trigger_research', trigger)
    localStorage.setItem('easypaper_figure_auto_explain_research', String(autoExplain))
    localStorage.setItem('easypaper_figure_explanation_mode_research', figureExplanationMode)
  }, { autoExplain, figureExplanationMode, trigger })

  await page.route('**/api/library/fig-doc/pdf', route => route.fulfill({
    contentType: 'application/pdf',
    body: multipagePdf(2, () => `BT /F1 16 Tf 50 600 Td (See ${labels.join(', ')}.) Tj ET`),
  }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/fig-doc/images?**', route => route.fulfill({
    json: {
      start: 1,
      end: 2,
      has_figure_explanations: hasFigureExplanations,
      images: labels.map(label => ({ page: 2, label, left: 10, top: 20, width: 30, height: 20, caption: `${label}: Sample caption.` })),
    },
  }))

  const requests = []
  await page.route('**/api/library/fig-doc/figures/explanation*', async route => {
    const req = route.request()
    const method = req.method()
    const url = new URL(req.url())
    const entry = method === 'GET'
      ? { method, label: url.searchParams.get('label'), figure_page: Number(url.searchParams.get('figure_page')) }
      : { method, ...req.postDataJSON() }
    requests.push(entry)
    if (onExplainRoute) return onExplainRoute(route, entry)
    return route.fulfill({ json: { status: 'not_analyzed' } })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=fig-doc' })
  const reader = activeReader(page)
  const markers = reader.locator('.pdf-page-wrapper[data-page="1"] .figure-ref-marker-box')
  await expect(markers).toHaveCount(3, { timeout: 15000 })
  return { reader, markers, requests }
}

test('auto-explain OFF renders no AI section and makes zero explanation requests', async ({ page }) => {
  const { reader, markers, requests } = await openFigureReader(page, { autoExplain: false, trigger: 'click' })
  await markers.first().click()
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  await expect(preview).toBeVisible()
  await expect(preview.locator('.figure-preview-ai')).toHaveCount(0)
  await page.waitForTimeout(300)
  expect(requests).toEqual([])
})

test('settings toggle and dedicated figure model picker persist selections', async ({ page }) => {
  const savedPayloads = []
  await mockBaseRoutes(page)
  await page.route('**/api/settings/system', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      savedPayloads.push(body)
      return route.fulfill({ json: { status: 'ok' } })
    }
    return route.fulfill({
      json: {
        ollama_host: 'http://localhost:11434',
        available_models: ['gemma4:e4b'],
        default_ai_provider: 'ollama',
        default_ai_model: 'gemma4:e4b',
        trans_provider: 'ollama',
        trans_model: 'gemma4:e4b',
        chat_provider: 'ollama',
        chat_model: 'gemma4:e4b',
        analysis_provider: 'ollama',
        analysis_model: 'gemma4:e4b',
        library_provider: 'ollama',
        library_model: 'gemma4:e4b',
        whiteboard_provider: 'ollama',
        whiteboard_model: 'gemma4:e4b',
        paper2code_provider: 'ollama',
        paper2code_model: 'gemma4:e4b',
        figure_provider: 'ollama',
        figure_model: 'gemma4:e4b',
        api_keys: {},
        openalex_mailto: '',
        translation_prompt_template: '',
        pdf_parser_engine: 'pymupdf',
      },
    })
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()

  // Viewer tab: toggle On/Off and disable linkage with figure preview toggle
  await page.locator('#settings-nav-viewer').click()
  const autoToggle = page.locator('#setting-figure-auto-explain')
  const autoLabel = page.locator('label.toggle-switch:has(#setting-figure-auto-explain)')
  const previewLabel = page.locator('label.toggle-switch:has(#setting-disable-figure-overlay)')
  await expect(autoToggle).not.toBeChecked()
  await expect(autoToggle).toBeEnabled()

  await previewLabel.scrollIntoViewIfNeeded()
  await previewLabel.click()
  await expect(autoToggle).toBeDisabled()
  await previewLabel.click()
  await expect(autoToggle).toBeEnabled()

  await autoLabel.scrollIntoViewIfNeeded()
  await autoLabel.click()
  await expect(autoToggle).toBeChecked()
  expect(await page.evaluate(() => localStorage.getItem('easypaper_figure_auto_explain_research'))).toBe('true')

  // AI & Models tab -> Detailed settings -> Figure/Table Explanation model picker
  await page.locator('#settings-nav-model').click()
  await page.locator('#system-settings-form details:has(#setting-figure-provider) > summary').click()
  const sameAsDefault = page.locator('#setting-figure-same-as-default')
  const sameAsDefaultLabel = page.locator('label.toggle-switch:has(#setting-figure-same-as-default)')
  await expect(sameAsDefault).toBeChecked()

  // Uncheck inheritance and pick a dedicated cloud vision provider/model
  await sameAsDefaultLabel.scrollIntoViewIfNeeded()
  await sameAsDefaultLabel.click()
  await expect(sameAsDefault).not.toBeChecked()
  const figurePicker = page.locator('#setting-figure-provider')
  await figurePicker.locator('.provider-picker-btn').click()
  await figurePicker.locator('.picker-group:has(.picker-group-header:has-text("Google Gemini")) .picker-model-item').first().click()

  await expect.poll(() => savedPayloads.length).toBeGreaterThan(0)
  const lastSaved = savedPayloads.at(-1)
  expect(lastSaved.figure_provider).toBe('gemini')
  expect(lastSaved.figure_model).toBeTruthy()
})

test('auto-explain ON explains Figure and Table, skips Equation, reuses cache, regenerates without scrolling, and clamps to viewport', async ({ page }) => {
  const cache = new Map()
  let version = 0
  const { reader, markers, requests } = await openFigureReader(page, {
    autoExplain: true,
    trigger: 'click',
    onExplainRoute: async (route, entry) => {
      if (entry.method === 'GET') {
        const hit = cache.get(entry.label)
        return route.fulfill({ json: hit || { status: 'not_analyzed' } })
      }
      version += 1
      const payload = {
        status: 'complete',
        label: entry.label,
        kind: entry.label.startsWith('Table') ? 'Table' : 'Figure',
        page: 2,
        explanation: `Summary **v${version}** using \`AdamW\`.\n- Key finding for ${entry.label}`,
        target_lang: 'ko',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        analyzed_at: '2026-12-13T11:00:00Z',
        provisional: false,
      }
      cache.set(entry.label, payload)
      return route.fulfill({ json: payload })
    },
  })

  // 1. Open Figure 1 -> GET + POST, renders bold, code, bullet list
  await markers.nth(0).click()
  const preview = reader.locator('.figure-preview-tooltip:not(.pinned):not(.hidden)')
  const ai = preview.locator('.figure-preview-ai')
  await expect(ai).toBeVisible()
  await expect(ai).toContainText('Summary v1')
  await expect(ai.locator('strong')).toHaveText('v1')
  await expect(ai.locator('code')).toHaveText('AdamW')
  await expect(ai.locator('li')).toHaveText('Key finding for Figure 1')

  // Verify viewport clamping in dark and light themes
  for (const light of [false, true]) {
    await page.evaluate(l => document.body.classList.toggle('light-theme', l), light)
    const box = await preview.boundingBox()
    const vp = page.viewportSize()
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height)
  }

  // 2. Click Regenerate -> sends force:true POST and stays on page 1 (does not jump)
  await ai.locator('.figure-preview-ai-action').click()
  await expect(ai).toContainText('Summary v2')
  expect(requests.filter(r => r.method === 'POST' && r.label === 'Figure 1' && r.force === true)).toHaveLength(1)
  await expect(preview).toBeVisible()

  // 3. Reopen Figure 1 -> uses cache (no new POST)
  await preview.locator('.figure-preview-close').click()
  await markers.nth(0).click()
  await expect(ai).toContainText('Summary v2')
  await page.waitForTimeout(200)
  expect(requests.filter(r => r.method === 'POST' && r.label === 'Figure 1')).toHaveLength(2)

  // 4. Table 1 is explained, Equation 1 is skipped with zero requests
  await preview.locator('.figure-preview-close').click()
  await markers.nth(1).click()
  await expect(ai).toContainText('Key finding for Table 1')
  await preview.locator('.figure-preview-close').click()

  await markers.nth(2).click()
  await expect(preview).toBeVisible()
  await expect(ai).toContainText('Key finding for Equation 1')
  expect(requests.filter(r => r.label === 'Equation 1' && r.method === 'POST')).toHaveLength(1)

  // 5. Clicking the figure preview button itself still jumps to page 2
  await preview.locator('.figure-preview-tooltip-item').click()
  await expect(reader.locator('.pdf-page-wrapper[data-page="2"]')).toBeInViewport()
})

test('direct PDF equation hover buttons explain numbered and unnumbered equations even when auto-explain is OFF', async ({ page }) => {
  const doc = { id: 'eq-doc', filename: 'Equations.pdf', total_pages: 1, metadata: { title: 'Equations' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click')
    localStorage.setItem('easypaper_figure_auto_explain_research', 'false')
  })

  await page.route('**/api/library/eq-doc/pdf', route => route.fulfill({
    contentType: 'application/pdf',
    body: multipagePdf(1, () => [
      'BT /F1 14 Tf 60 660 Td (We compute the attention weights as follows:) Tj ET',
      'BT /F1 14 Tf 100 580 Td (y = alpha * x + beta (1)) Tj ET',
      'BT /F1 14 Tf 60 500 Td (And the unnumbered energy relation is:) Tj ET',
      'BT /F1 14 Tf 120 420 Td (E = m * c^2 + lambda) Tj ET',
    ].join('\n')),
  }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/eq-doc/images?**', route => route.fulfill({
    json: {
      start: 1,
      end: 1,
      images: [
        { page: 1, label: 'Equation 1', left: 14, top: 24, width: 45, height: 4.5, caption: null },
      ],
    },
  }))

  const requests = []
  await page.route('**/api/library/eq-doc/figures/explanation*', async route => {
    const req = route.request()
    const method = req.method()
    const url = new URL(req.url())
    const entry = method === 'GET'
      ? {
          method,
          label: url.searchParams.get('label'),
          figure_page: Number(url.searchParams.get('figure_page')),
          left: url.searchParams.get('left'),
        }
      : { method, ...req.postDataJSON() }
    requests.push(entry)
    if (method === 'GET') return route.fulfill({ json: { status: 'not_analyzed' } })
    const isUnnumbered = entry.label === 'Equation' && Boolean(entry.bbox)
    return route.fulfill({
      json: {
        status: 'complete',
        label: entry.label,
        kind: 'Equation',
        page: 1,
        explanation: isUnnumbered
          ? 'Unnumbered energy relation with `$E$` and $\\lambda$.\n$$E = mc^2 + \\lambda$$'
          : 'Linear transformation $ y = \\alpha x + \\beta $.\n- **`\\alpha`**: slope with $x^{**}$ and **bias** $\\beta$',
      },
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=eq-doc' })
  const reader = activeReader(page)
  const regions = reader.locator('.pdf-page-wrapper[data-page="1"] .pdf-equation-region')
  await expect(regions).toHaveCount(2, { timeout: 15000 })

  // 1. Hover over the numbered Equation 1 region -> explain button appears -> click opens explanation immediately
  const numberedRegion = regions.filter({ has: page.locator('[aria-label*="Equation 1"]') }).first()
  const numberedBox = await numberedRegion.boundingBox()
  await page.mouse.move(numberedBox.x + numberedBox.width / 2, numberedBox.y + numberedBox.height / 2)
  await expect(numberedRegion).toHaveClass(/is-hovered/)
  const numberedBtn = numberedRegion.locator('.pdf-equation-explain-btn')
  // Resting on the equation must not open the sentence menu (700ms dwell), which would cover the button.
  await page.waitForTimeout(1000)
  await expect(reader.locator('#selection-menu:not(.hidden)')).toHaveCount(0)
  // Clicking during the fade-in makes Playwright scroll, and scrolling hides the button.
  await expect(numberedBtn).toHaveCSS('opacity', '1')
  await numberedBtn.click()

  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  const ai = preview.locator('.figure-preview-ai')
  await expect(preview).toBeVisible()
  await expect(ai).toContainText('Linear transformation')
  // Real KaTeX DOM must render inline math (including space-padded, backtick-wrapped, and bold-adjacent) with zero pending/errors
  await expect(ai.locator('.katex-inline-wrap .katex')).toHaveCount(4)
  await expect(ai.locator('.math-pending')).toHaveCount(0)
  await expect(ai.locator('.katex-error')).toHaveCount(0)
  expect(requests.some(r => r.method === 'POST' && r.label === 'Equation 1' && !r.bbox)).toBe(true)

  // Crossing a sentence on the way to the explanation must not open that sentence's menu behind it.
  const crossed = await reader.locator('.textLayer span', { hasText: 'And the unnumbered' }).first().boundingBox()
  const previewBox = await preview.boundingBox()
  await page.mouse.move(crossed.x + 20, crossed.y + crossed.height / 2)
  await page.mouse.move(previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2)
  await page.waitForTimeout(1000)
  await expect(preview).toBeVisible()
  await expect(reader.locator('#selection-menu:not(.hidden)')).toHaveCount(0)

  // 2. Close, hover over the unnumbered equation region -> click sends bbox payload and renders display + inline KaTeX
  await preview.locator('.figure-preview-close').click()
  const unnumberedRegion = reader.locator('.pdf-page-wrapper[data-page="1"] .pdf-equation-region[data-eq-key^="Equation@"]').first()
  const unnumBox = await unnumberedRegion.boundingBox()
  await page.mouse.move(unnumBox.x + unnumBox.width / 2, unnumBox.y + unnumBox.height / 2)
  await expect(unnumberedRegion).toHaveClass(/is-hovered/)
  await expect(unnumberedRegion.locator('.pdf-equation-explain-btn')).toHaveCSS('opacity', '1')
  await unnumberedRegion.locator('.pdf-equation-explain-btn').click()

  await expect(preview).toBeVisible()
  await expect(ai).toContainText('Unnumbered energy relation')
  await expect(ai.locator('.katex-inline-wrap .katex')).toHaveCount(2)
  await expect(ai.locator('.katex-display-wrap .katex')).toHaveCount(1)
  await expect(ai.locator('.math-pending')).toHaveCount(0)
  await expect(ai.locator('.katex-error')).toHaveCount(0)
  const unnumPost = requests.find(r => r.method === 'POST' && r.label === 'Equation')
  expect(unnumPost?.bbox).toBeTruthy()
  expect(unnumPost.bbox.width).toBeGreaterThan(1)
  expect(unnumPost.bbox.height).toBeGreaterThan(0.5)
})

test('equation regions cover the formula without its number', async ({ page }) => {
  const doc = { id: 'eq-number', filename: 'Numbers.pdf', total_pages: 1, metadata: { title: 'Numbers' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/eq-number/pdf', route => route.fulfill({
    contentType: 'application/pdf',
    body: multipagePdf(1, () => [
      'BT /F1 14 Tf 60 660 Td (The loss is the sum of squared errors at each layer:) Tj ET',
      'BT /F1 14 Tf 100 580 Td (F = a * x + b) Tj ET',
      'BT /F1 14 Tf 520 580 Td (\\(2\\)) Tj ET',
      'BT /F1 14 Tf 60 500 Td (The appendix uses another relation for the energy:) Tj ET',
      'BT /F1 14 Tf 120 420 Td (E = m * c + d) Tj ET',
      'BT /F1 14 Tf 505 420 Td (\\(A.1\\)) Tj ET',
      // Neither a link nor a row of a table is an equation.
      'BT /F1 14 Tf 60 340 Td (https://example.org/forum?id=9) Tj ET',
      'BT /F1 14 Tf 120 260 Td (k = 7) Tj ET',
    ].join('\n')),
  }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/eq-number/figures/explanation*', route => route.fulfill({ json: { status: 'not_analyzed' } }))
  await page.route('**/api/library/eq-number/images?**', route => route.fulfill({
    json: {
      start: 1, end: 1, images: [
        { page: 1, label: 'Equation 2', left: 15.7, top: 24.6, width: 73.5, height: 3.6, caption: null },
        { page: 1, label: 'Table 1', left: 10, top: 62, width: 80, height: 10, caption: null },
      ],
    },
  }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=eq-number' })
  const reader = activeReader(page)
  const pageEl = reader.locator('.pdf-page-wrapper[data-page="1"]')
  await expect(pageEl.locator('.pdf-equation-region[data-eq-key^="Equation 2"]')).toHaveCount(1, { timeout: 15000 })
  await expect(pageEl.locator('.pdf-equation-region')).toHaveCount(2)

  for (const [key, formula, number] of [['Equation 2', 'F = a', '(2)'], ['Equation@', 'E = m', '(A.1)']]) {
    const region = await pageEl.locator(`.pdf-equation-region[data-eq-key^="${key}"]`).boundingBox()
    const body = await pageEl.locator('.textLayer span', { hasText: formula }).first().boundingBox()
    const tag = await pageEl.locator('.textLayer span', { hasText: number }).first().boundingBox()
    expect(region.x).toBeLessThanOrEqual(body.x)
    expect(region.x + region.width).toBeGreaterThanOrEqual(body.x + body.width)
    expect(region.x + region.width).toBeLessThan(body.x + body.width + 20)
    expect(region.x + region.width).toBeLessThan(tag.x)
  }

  // The preview shows the same area: the box from the server is 16 times as wide as high.
  const region = pageEl.locator('.pdf-equation-region[data-eq-key^="Equation 2"]')
  const box = await region.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await expect(region.locator('.pdf-equation-explain-btn')).toHaveCSS('opacity', '1')
  await region.locator('.pdf-equation-explain-btn').click()
  const image = reader.locator('.figure-preview-tooltip:not(.hidden) .figure-preview-tooltip-img')
  await expect(image).toBeVisible()
  const ratio = await image.evaluate(img => img.decode().then(() => img.naturalWidth / img.naturalHeight))
  expect(Math.abs(ratio - box.width / box.height)).toBeLessThan(0.6)
})

async function openEquationPage(page, content, { pageAttributes, translation, easySentences, images } = {}) {
  const doc = { id: 'eq-page', filename: 'Equations.pdf', total_pages: 1, metadata: { title: 'Equations' }, source_language: 'en', translated_pages: translation ? [1] : [] }
  await mockBaseRoutes(page, { documents: [doc] })
  if (easySentences) await page.route('**/api/easy-english/eq-page/*', route => route.fulfill({ json: { page_num: 1, text: '', sentences: easySentences, cached: true, done: true } }))
  if (images) await page.route('**/api/library/eq-page/images?**', route => route.fulfill({ json: { start: 1, end: 1, images } }))
  if (translation) await page.route('**/api/library/eq-page/translation/1**', route => route.fulfill({ json: translation }))
  await page.route('**/api/library/eq-page/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(1, () => content.join('\n'), pageAttributes) }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null, layout: { layout_revision: 'r1' } } }))
  await page.route('**/api/library/eq-page/figures/explanation*', route => route.fulfill({ json: { status: 'not_analyzed' } }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=eq-page' })
  return activeReader(page).locator('.pdf-page-wrapper[data-page="1"]')
}

test('a displayed formula split over several text lines gets one region', async ({ page }) => {
  const pageEl = await openEquationPage(page, [
    'BT /F1 12 Tf 60 660 Td (The joint probability of all activations is a product over the layers:) Tj ET',
    // A large operator with limits above and below, then a second row.
    'BT /F1 12 Tf 170 600 Td (p\\(a, b\\) = p\\(b\\)) Tj ET',
    'BT /F1 12 Tf 262 610 Td (S) Tj ET',
    'BT /F1 8 Tf 274 612 Td (L - 1 = k) Tj ET',
    'BT /F1 8 Tf 274 592 Td (l = 0) Tj ET',
    'BT /F1 12 Tf 312 600 Td (p\\(a | b\\)) Tj ET',
    'BT /F1 12 Tf 180 578 Td (p\\(a | b\\) = N\\(a; f\\(b\\)\\)) Tj ET',
    // A sideways label beside it is not part of the formula.
    'BT /F1 12 Tf 0 1 -1 0 380 560 Tm (Layer model) Tj ET',
    'BT /F1 12 Tf 60 540 Td (This network can then be queried by conditioning on a data item.) Tj ET',
    // Two rows with a number each are two formulas. The second is a little askew, as on a scanned page.
    'BT /F1 12 Tf 170 460 Td (u = v + w) Tj ET',
    'BT /F1 12 Tf 500 460 Td (\\(A.1\\)) Tj ET',
    'BT /F1 12 Tf 0.9997 0.0262 -0.0262 0.9997 170 440 Tm (x = y + z) Tj ET',
    'BT /F1 12 Tf 0.9997 0.0262 -0.0262 0.9997 500 440 Tm (\\(A.2\\)) Tj ET',
  ])
  await expect(pageEl.locator('.pdf-equation-region')).toHaveCount(3, { timeout: 15000 })

  // The text layer can be drawn anew after loading, so read again until it is there.
  await expect(async () => {
    const { regions, spans, label } = await pageEl.evaluate(el => {
      const rect = node => { const { left, top, right, bottom } = node.getBoundingClientRect(); return { left, top, right, bottom } }
      const all = selector => [...el.querySelectorAll(selector)]
      return {
        regions: all('.pdf-equation-region').map(rect).sort((a, b) => a.top - b.top),
        spans: all('.textLayer span').filter(span => /[=|S]/.test(span.textContent)).map(rect),
        label: rect(all('.textLayer span').find(span => span.textContent === 'Layer model')),
      }
    })
    const inside = (a, b) => a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1
    // Six pieces of the first formula, one of each numbered row.
    expect(regions.map(region => spans.filter(span => inside(span, region)).length)).toEqual([6, 1, 1])
    expect(regions[0].right).toBeLessThan(label.left)
  }).toPass({ timeout: 10000 })
})

test('a formula under the box of a numbered one gets its own region', async ({ page }) => {
  const formulas = { 'Equation 2': 'C = t * a', 'Equation@': 'a = b - d' }
  const pageEl = await openEquationPage(page, [
    'BT /F1 12 Tf 60 660 Td (The color of a pixel is the sum over all of the samples on its ray:) Tj ET',
    `BT /F1 12 Tf 170 620 Td (${formulas['Equation 2']}) Tj ET`,
    'BT /F1 12 Tf 520 620 Td (\\(2\\)) Tj ET',
    'BT /F1 12 Tf 60 596 Td (with) Tj ET',
    `BT /F1 12 Tf 150 572 Td (${formulas['Equation@']}) Tj ET`,
    'BT /F1 12 Tf 60 540 Td (This is the same as the model of volume rendering in the previous work.) Tj ET',
  ], { images: [{ page: 1, label: 'Equation 2', left: 9, top: 20, width: 80, height: 9, caption: null }] })
  await expect(pageEl.locator('.pdf-equation-region')).toHaveCount(2, { timeout: 15000 })
  for (const [key, text] of Object.entries(formulas)) {
    const region = await pageEl.locator(`.pdf-equation-region[data-eq-key^="${key}"]`).boundingBox()
    const formula = await pageEl.locator('.textLayer span', { hasText: text }).boundingBox()
    expect(region.y).toBeLessThanOrEqual(formula.y)
    expect(region.y + region.height).toBeGreaterThanOrEqual(formula.y + formula.height)
    expect(region.height).toBeLessThan(formula.height * 2.5)
  }
})

for (const uiScale of [1, 0.8]) {
  test(`a derivation that fills most of the page gets one region and can be explained at UI scale ${uiScale}`, async ({ page }) => {
    await page.addInitScript(scale => localStorage.setItem('easypaper_ui_scale', String(scale)), uiScale)
    const pageEl = await openEquationPage(page, [
      'BT /F1 12 Tf 60 710 Td (The following steps lead from the definition to the result:) Tj ET',
      ...Array.from({ length: 22 }, (_, i) => `BT /F1 12 Tf 170 ${670 - i * 22} Td (${i ? '=' : 'f ='} a * x + ${i + 2} * b) Tj ET`),
    ])
    const region = pageEl.locator('.pdf-equation-region')
    await expect(region).toHaveCount(1, { timeout: 15000 })
    const pageBox = await pageEl.boundingBox()
    await expect.poll(async () => (await region.boundingBox()).height / pageBox.height).toBeGreaterThan(0.55)

    // In a window lower than the formula its top is scrolled out of view, its button is not.
    await page.setViewportSize({ width: 1280, height: 420 })
    const button = region.locator('.pdf-equation-explain-btn')
    await expect(async () => {
      await region.evaluate((el, scale) => {
        const view = el.closest('#viewer-scroll-container')
        view.scrollTop += (el.getBoundingClientRect().top - view.getBoundingClientRect().top + 120) / scale
      }, uiScale)
      const box = await region.boundingBox()
      await page.mouse.move(box.x + 20, box.y + 200)
      await page.mouse.move(box.x + 24, box.y + 204)
      await expect(button).toHaveCSS('opacity', '1', { timeout: 1000 })
    }).toPass({ timeout: 10000 })
    await expect(button).toBeInViewport({ ratio: 1 })
    const request = page.waitForRequest(r => r.method() === 'POST' && r.url().includes('/figures/explanation'))
    await button.click()
    const { label, bbox } = (await request).postDataJSON()
    expect(label).toBe('Equation')
    expect(bbox.height).toBeGreaterThan(55)
  })
}

test('running text, listings and chart labels get no equation region', async ({ page }) => {
  const pageEl = await openEquationPage(page, [
    'BT /F1 12 Tf 60 710 Td (All of the networks in this section are trained with the same width and the learning rate) Tj ET',
    'BT /F1 12 Tf 60 696 Td (a = b / c + 1.) Tj ET',
    ...['for step in steps:', 'g = g + dx', 'x = x - a * g', 'return x'].map((line, i) => `BT /F1 12 Tf 90 ${640 - i * 14} Td (${line}) Tj ET`),
    'BT /F1 12 Tf 200 530 Td (K = 1) Tj ET',
    'BT /F1 12 Tf 330 530 Td (K = 5) Tj ET',
    'BT /F1 12 Tf 200 460 Td (u = v + w) Tj ET',
    'BT /F1 12 Tf 60 410 Td (where all the variables are given in the listing above and in the text.) Tj ET',
    // This listing stands alone like a formula, but in a fixed-width font.
    'BT /F2 12 Tf 150 350 Td (for \\(i = 0; i < a; i++\\)) Tj ET',
    'BT /F2 12 Tf 180 336 Td (D[4*i] = i + j;) Tj ET',
  ])
  const region = pageEl.locator('.pdf-equation-region')
  await expect(region).toHaveCount(1, { timeout: 15000 })
  // The text layer can be drawn anew after loading, so read again until it is there.
  await expect(async () => {
    const box = await region.boundingBox()
    const formula = await pageEl.locator('.textLayer span', { hasText: 'u = v' }).first().boundingBox()
    expect(box.y).toBeLessThanOrEqual(formula.y)
    expect(box.y + box.height).toBeGreaterThanOrEqual(formula.y + formula.height)
  }).toPass({ timeout: 10000 })
})

test('an equation region sits on its formula on a rotated page', async ({ page }) => {
  // The page is turned by 90 degrees, and so is its text: on screen both are upright.
  const pageEl = await openEquationPage(page, [
    'BT /F1 12 Tf 0 1 -1 0 100 60 Tm (The energy of the whole network is the sum of the errors of all layers:) Tj ET',
    'BT /F1 12 Tf 0 1 -1 0 300 400 Tm (E = m * c + d) Tj ET',
  ], { pageAttributes: '/Rotate 90' })
  const region = pageEl.locator('.pdf-equation-region')
  await expect(region).toHaveCount(1, { timeout: 15000 })
  await expect(async () => {
    const box = await region.boundingBox(), text = await pageEl.locator('.textLayer span', { hasText: 'E = m' }).boundingBox()
    expect(text.width).toBeGreaterThan(text.height)
    for (const [side, size] of [['x', 'width'], ['y', 'height']]) {
      expect(box[side]).toBeLessThanOrEqual(text[side])
      expect(box[side] + box[size]).toBeGreaterThanOrEqual(text[side] + text[size])
      expect(box[size]).toBeLessThan(text[size] + 30)
    }
  }).toPass({ timeout: 10000 })
})

test('a displayed formula keeps its region when a translated page is drawn anew', async ({ page }) => {
  const prose = 'The error of the whole network is the sum over all of its layers:'
  const pageEl = await openEquationPage(page, [
    `BT /F1 12 Tf 60 660 Td (${prose}) Tj ET`,
    'BT /F1 12 Tf 170 600 Td (E = m * c + d) Tj ET',
  ], { translation: {
    translation: '번역 문장입니다.',
    // The formula reads differently in the parsed text, so its sentence has no place on the page.
    sentences: [prose, 'E = m c^2 + d'].map(src => ({ src, trans: '번역 문장입니다.', source_mapping: { status: 'unresolved', segments: [] } })),
  } })
  await expect(activeReader(page).locator('.trans-sentence').first()).toBeVisible({ timeout: 15000 })
  const textLayer = pageEl.locator('.textLayer[data-segmented="true"]')
  await expect(textLayer).toBeVisible()
  const height = (await pageEl.boundingBox()).height

  await pageEl.locator('.pdf-equation-region').evaluateAll(regions => regions.forEach(region => { region.dataset.stale = '' }))
  await activeReader(page).locator('#zoom-in-btn').click()
  await expect.poll(async () => (await pageEl.boundingBox()).height).toBeGreaterThan(height + 10)
  await expect(pageEl.locator('.pdf-equation-region:not([data-stale])')).toHaveCount(1, { timeout: 10000 })
})

// A fraction, a condition after a wide gap and the number at the right margin.
const FRACTION_PAGE = [
  'BT /F1 12 Tf 60 660 Td (The error of the whole network is the sum over all of its layers:) Tj ET',
  'BT /F1 12 Tf 170 600 Td (F =) Tj ET',
  'BT /F1 12 Tf 200 608 Td (a * x + b) Tj ET',
  'BT /F1 12 Tf 205 592 Td (c + d) Tj ET',
  'BT /F1 12 Tf 300 600 Td (x > 0) Tj ET',
  'BT /F1 12 Tf 520 600 Td (\\(2\\)) Tj ET',
]

test('a displayed formula is selected, highlighted and hovered as one box', async ({ page }) => {
  const pageEl = await openEquationPage(page, FRACTION_PAGE)
  await expect(pageEl.locator('.pdf-equation-region')).toHaveCount(1, { timeout: 15000 })
  const piece = text => pageEl.locator('.textLayer span', { hasText: text }).first()
  const expectOneBox = (selector, margin = 2) => expect(async () => {
    const [first, top, bottom, number] = await Promise.all(['F =', 'a * x', 'c + d', '(2)'].map(text => piece(text).boundingBox()))
    const boxes = (await Promise.all((await pageEl.locator(selector).all()).map(box => box.boundingBox()))).filter(box => box.y + box.height > top.y)
    expect(boxes).toHaveLength(1)
    expect(Math.abs(boxes[0].x - first.x)).toBeLessThan(margin)
    expect(Math.abs(boxes[0].x + boxes[0].width - number.x - number.width)).toBeLessThan(margin)
    expect(Math.abs(boxes[0].y - top.y)).toBeLessThan(margin)
    expect(Math.abs(boxes[0].y + boxes[0].height - bottom.y - bottom.height)).toBeLessThan(margin)
  }).toPass({ timeout: 10000 })

  const start = await piece('F =').boundingBox(), end = await piece('(2)').boundingBox()
  await page.mouse.move(start.x + 1, start.y + start.height / 2)
  // A sentence marks the region of the formula, which leaves some room around it.
  await expectOneBox('.sentence-hover-box, .sentence-equation-box', 10)
  await page.mouse.down()
  await page.mouse.move(end.x + end.width - 1, end.y + end.height / 2, { steps: 8 })
  await page.mouse.up()
  await expectOneBox('.sentence-selection-box')

  await activeReader(page).locator('#selection-menu .highlight-btn').click()
  await expectOneBox('.pdf-annotation-highlight')
  // The saved highlight is drawn together with the page.
  const height = (await pageEl.boundingBox()).height
  await activeReader(page).locator('#zoom-in-btn').click()
  await expect.poll(async () => (await pageEl.boundingBox()).height).toBeGreaterThan(height + 10)
  await expectOneBox('.pdf-annotation-highlight')
})

for (const translated of [false, true]) {
  test(`pointing at any part of a displayed formula highlights all of it on ${translated ? 'a translated' : 'an untranslated'} page`, async ({ page }) => {
    // The large operator ends a sentence, in the text layer as well as in the parsed text.
    const parts = [['F =', 170, 600, 12, 21], ['S', 200, 596, 24, 16], ['a * x + b', 222, 600, 12, 48]]
    const sentences = parts.map(([src, x, y, size, width]) => ({ src, trans: `번역 ${src}`, source_mapping: {
      status: 'exact', layout_revision: 'r1', coordinate_space: 'unrotated-top-left',
      segments: [{ rects: [[x, 792 - y - size * 0.8, x + width, 792 - y + size * 0.2]] }],
    } }))
    const pageEl = await openEquationPage(page, [
      'BT /F1 12 Tf 60 660 Td (The error of the whole network is the sum over all of its layers:) Tj ET',
      ...parts.map(([text, x, y, size]) => `BT /F1 ${size} Tf ${x} ${y} Td (${text}) Tj ET`),
      'BT /F1 12 Tf 520 600 Td (\\(2\\)) Tj ET',
    ], translated ? { translation: { translation: sentences.map(s => s.trans).join('\n\n'), sentences } } : {})
    const region = pageEl.locator('.pdf-equation-region')
    await expect(region).toHaveCount(1, { timeout: 15000 })
    if (translated) await expect(activeReader(page).locator('.trans-sentence')).toHaveCount(3, { timeout: 15000 })
    const highlight = pageEl.locator('.sentence-hover-box, .sentence-equation-box')
    for (const [text] of parts) {
      await expect(async () => {
        await page.mouse.move(5, 5)
        await pageEl.locator('.textLayer span', { hasText: text }).last().hover()
        await expect(highlight).not.toHaveCount(0, { timeout: 1000 })
        const formula = await region.boundingBox()
        // The text before the formula can belong to the same sentence.
        const boxes = (await Promise.all((await highlight.all()).map(box => box.boundingBox()))).filter(box => box.y + box.height > formula.y)
        expect(boxes).toHaveLength(1)
        expect(boxes[0].x + boxes[0].width).toBeGreaterThan(formula.x + formula.width - 2)
        expect(Math.abs(boxes[0].x - formula.x)).toBeLessThan(2)
      }).toPass({ timeout: 10000 })
    }
  })
}

test('focus mode keeps a displayed formula in one piece', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('easypaper_focus_mode_enabled_research', 'true'))
  const pageEl = await openEquationPage(page, FRACTION_PAGE)
  await expect(pageEl.locator('.pdf-equation-region')).toHaveCount(1, { timeout: 15000 })
  await pageEl.locator('.textLayer span', { hasText: 'F =' }).hover()
  await expect(activeReader(page).locator('.focus-mode-erasure')).toHaveCount(1)
})

test('easy English marks a displayed formula of the original as one box', async ({ page }) => {
  const rects = [[170, 181, 187, 195], [200, 173, 252, 187], [205, 189, 235, 203], [300, 181, 330, 195]]
  const pageEl = await openEquationPage(page, FRACTION_PAGE, { easySentences: [{
    source_sentence_id: 'S0', source_text: 'F = (a * x + b) / (c + d), x > 0', easy_sentences: ['F is a ratio.'], paragraph: 0,
    source_mapping: { status: 'exact', layout_revision: 'r1', coordinate_space: 'unrotated-top-left', segments: [{ rects }] },
  }] })
  await expect(pageEl.locator('.pdf-equation-region')).toHaveCount(1, { timeout: 15000 })
  await activeReader(page).locator('[data-tab="easy-english"]').click()
  await activeReader(page).locator('.easy-english-sentence').hover()
  await expect(activeReader(page).locator('.easy-source-highlight')).toHaveCount(1)
})

test('hover dwell cancels before 500ms and pinned panel finishes mid-load independently', async ({ page }) => {
  let releaseFig1
  const fig1Gate = new Promise(resolve => { releaseFig1 = resolve })
  const { reader, markers, requests } = await openFigureReader(page, {
    autoExplain: true,
    trigger: 'hover',
    onExplainRoute: async (route, entry) => {
      if (entry.method === 'GET') return route.fulfill({ json: { status: 'not_analyzed' } })
      if (entry.label === 'Figure 1') await fig1Gate
      return route.fulfill({
        json: {
          status: 'complete',
          label: entry.label,
          kind: entry.label.startsWith('Table') ? 'Table' : 'Figure',
          page: 2,
          explanation: `Loaded ${entry.label}`,
        },
      })
    },
  })

  // Quick hover & leave before 500ms -> GET cache check runs, zero POST calls
  const hoverTooltip = reader.locator('.figure-preview-tooltip:not(.hidden)')
  // A page that is still scrolling into place after loading ignores the hover, so enter again.
  await expect(async () => {
    await page.mouse.move(0, 0)
    await markers.nth(0).hover()
    await expect(hoverTooltip).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 10000 })
  await page.mouse.move(0, 0)
  await expect(hoverTooltip).toHaveCount(0)
  await page.waitForTimeout(600)
  expect(requests.filter(r => r.method === 'GET' && r.label === 'Figure 1')).toHaveLength(1)
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(0)

  // Keyboard open (delay 0) -> pin mid-load -> hover Table 1 -> release Figure 1
  await markers.nth(0).focus()
  await markers.nth(0).press('Enter')
  const transient = reader.locator('.figure-preview-tooltip:not(.pinned):not(.hidden)')
  await expect(transient.locator('.figure-preview-ai')).toBeVisible()
  await transient.locator('.figure-preview-pin').click()

  const pinned = reader.locator('.figure-preview-tooltip.pinned').first()
  await expect(pinned).toBeVisible()
  await pinned.evaluate(el => { el.style.left = 'auto'; el.style.right = '8px'; el.style.top = '8px' })

  // Hover Table 1 while Figure 1 is still loading in pinned card
  await markers.nth(1).hover()
  await expect(reader.locator('.figure-preview-tooltip:not(.pinned):not(.hidden) .figure-preview-ai')).toContainText('Loaded Table 1', { timeout: 5000 })

  // Release Figure 1 -> pinned card finishes independently
  releaseFig1()
  await expect(pinned.locator('.figure-preview-ai')).toContainText('Loaded Figure 1')
})

test('error states show vision_unsupported with working retry and lab_cli_image_unsupported without retry', async ({ page }) => {
  let failVision = true
  const { reader, markers } = await openFigureReader(page, {
    autoExplain: true,
    trigger: 'click',
    onExplainRoute: async (route, entry) => {
      if (entry.method === 'GET') return route.fulfill({ json: { status: 'not_analyzed' } })
      if (entry.label === 'Figure 1') {
        if (failVision) {
          failVision = false
          return route.fulfill({
            status: 502,
            json: { code: 'vision_unsupported', params: {}, fallback: 'No vision' },
          })
        }
        return route.fulfill({ json: { status: 'complete', label: 'Figure 1', kind: 'Figure', page: 2, explanation: 'Recovered explanation' } })
      }
      return route.fulfill({
        status: 422,
        json: { code: 'lab_cli_image_unsupported', params: {}, fallback: 'Lab CLI unsupported' },
      })
    },
  })

  await markers.nth(0).click()
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  const ai = preview.locator('.figure-preview-ai')
  await expect(ai).toContainText(/이미지를 지원하지|does not support images/i)
  const retryBtn = ai.locator('.figure-preview-ai-action')
  await expect(retryBtn).toBeVisible()
  await retryBtn.click()
  await expect(ai).toContainText('Recovered explanation')

  await preview.locator('.figure-preview-close').click()
  await markers.nth(1).click()
  await expect(ai).toContainText(/Lab Mode/i)
  await expect(ai.locator('.figure-preview-ai-action')).toBeHidden()
})

test('automation tab separates document and AI answer sections and pre-generated cache displays even when viewer auto-explain is OFF', async ({ page }) => {
  const { reader, markers, requests } = await openFigureReader(page, {
    autoExplain: false,
    figureExplanationMode: 'auto',
    hasFigureExplanations: true,
    trigger: 'click',
    onExplainRoute: async (route, entry) => {
      if (entry.method === 'GET' && entry.label === 'Figure 1') {
        return route.fulfill({
          json: {
            status: 'complete',
            label: 'Figure 1',
            kind: 'Figure',
            page: 2,
            explanation: 'Pre-generated background explanation for Figure 1.',
          },
        })
      }
      return route.fulfill({ json: { status: 'not_analyzed' } })
    },
  })

  // Cached Figure 1 displays immediately via GET only (no POST)
  await markers.nth(0).click()
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  await expect(preview.locator('.figure-preview-ai')).toContainText('Pre-generated background explanation for Figure 1.')

  // Uncached Table 1 renders no AI section and triggers no POST
  await preview.locator('.figure-preview-close').click()
  await markers.nth(1).click()
  await expect(preview).toBeVisible()
  await page.waitForTimeout(200)
  await expect(preview.locator('.figure-preview-ai')).toHaveCount(0)
  expect(requests.filter(r => r.method === 'POST')).toEqual([])

  // Settings -> AI Automation tab shows clearly separated sections and persists toggle
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-automation').click()
  await expect(page.locator('#settings-automation-doc-section #settings-automation-title')).toHaveText(/문서 처리 시 자동 생성|Auto-generate during document processing/)
  await expect(page.locator('#settings-automation-chat-section #settings-automation-chat-title')).toHaveText(/AI 답변 시 자동 생성|Auto-generate with AI answers/)

  const figAutoGenToggle = page.locator('#setting-auto-generate-figure-explanations')
  const figAutoGenLabel = page.locator('label.toggle-switch:has(#setting-auto-generate-figure-explanations)')
  await expect(figAutoGenToggle).toBeChecked()
  await figAutoGenLabel.click()
  await expect(figAutoGenToggle).not.toBeChecked()
  expect(await page.evaluate(() => localStorage.getItem('easypaper_figure_explanation_mode_research'))).toBe('manual')
})

test('manual AI explain button inside preview tooltip works when auto-explain is OFF and keeps hover tooltip open', async ({ page }) => {
  const { reader, markers, requests } = await openFigureReader(page, {
    autoExplain: false,
    trigger: 'hover',
    onExplainRoute: async (route, entry) => {
      if (entry.method === 'GET') return route.fulfill({ json: { status: 'not_analyzed' } })
      return route.fulfill({
        json: {
          status: 'complete',
          label: entry.label,
          kind: entry.label.startsWith('Table') ? 'Table' : 'Figure',
          page: 2,
          explanation: `Manual explanation for ${entry.label}.`,
        },
      })
    },
  })

  // Hover Figure 1 -> tooltip shows manual button with zero network calls
  await markers.nth(0).hover()
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  await expect(preview).toBeVisible()
  await expect(preview.locator('.figure-preview-ai')).toHaveCount(0)
  const triggerBtn = preview.locator('.figure-preview-ai-trigger')
  await expect(triggerBtn).toBeVisible()
  await page.waitForTimeout(250)
  expect(requests).toEqual([])

  // Click manual button -> sends POST (force:false), stays open even after cursor leaves, and does not scroll away
  await triggerBtn.click()
  await page.mouse.move(0, 0)
  const ai = preview.locator('.figure-preview-ai')
  await expect(ai).toBeVisible()
  await expect(ai).toContainText('Manual explanation for Figure 1.')
  await expect(preview.locator('.figure-preview-ai-trigger')).toHaveCount(0)
  expect(requests.filter(r => r.method === 'POST' && r.label === 'Figure 1' && r.force === false)).toHaveLength(1)
  await expect(reader.locator('.pdf-page-wrapper[data-page="1"]')).toBeInViewport()
})

test('direct PDF Figure and Table hover buttons open full preview with AI explanation, preserve body clicks, and hide in crop mode', async ({ page }) => {
  const doc = { id: 'direct-fig-doc', filename: 'DirectFigures.pdf', total_pages: 1, metadata: { title: 'Direct Figures' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click')
    localStorage.setItem('easypaper_figure_auto_explain_research', 'false')
  })

  await page.route('**/api/library/direct-fig-doc/pdf', route => route.fulfill({
    contentType: 'application/pdf',
    body: multipagePdf(1, () => [
      'BT /F1 14 Tf 60 660 Td (Figure 1 shows the architecture overview.) Tj ET',
      'BT /F1 14 Tf 60 360 Td (Table 1 compares accuracy across models.) Tj ET',
    ].join('\n')),
  }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/direct-fig-doc/images?**', route => route.fulfill({
    json: {
      start: 1,
      end: 1,
      images: [
        { page: 1, label: 'Figure 1', left: 10, top: 14, width: 78, height: 24, caption: 'Figure 1: System architecture.' },
        { page: 1, label: 'Table 1', left: 10, top: 50, width: 78, height: 22, caption: 'Table 1: Benchmark results.' },
        { page: 1, label: '', left: 10, top: 80, width: 30, height: 10, caption: null },
      ],
    },
  }))

  const requests = []
  await page.route('**/api/library/direct-fig-doc/figures/explanation*', async route => {
    const req = route.request()
    const method = req.method()
    const url = new URL(req.url())
    const entry = method === 'GET'
      ? { method, label: url.searchParams.get('label'), figure_page: Number(url.searchParams.get('figure_page')) }
      : { method, ...req.postDataJSON() }
    requests.push(entry)
    if (method === 'GET') return route.fulfill({ json: { status: 'not_analyzed' } })
    return route.fulfill({
      json: {
        status: 'complete',
        label: entry.label,
        kind: entry.label.startsWith('Table') ? 'Table' : 'Figure',
        page: 1,
        explanation: `Direct explanation for ${entry.label}.`,
      },
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=direct-fig-doc' })
  const reader = activeReader(page)
  const regions = reader.locator('.pdf-page-wrapper[data-page="1"] .pdf-figure-region')
  await expect(regions).toHaveCount(2, { timeout: 15000 })

  // 1. Hover Figure 1 region -> button appears -> click opens full preview (image + caption + AI explanation)
  const figRegion = reader.locator('.pdf-figure-region[data-fig-key="Figure 1#1"]')
  // The page can be drawn anew after loading, so measure again until the region stays
  await expect(async () => {
    const figBox = await figRegion.boundingBox()
    await page.mouse.move(figBox.x + figBox.width / 2, figBox.y + figBox.height / 2)
    await expect(figRegion).toHaveClass(/is-hovered/, { timeout: 1000 })
  }).toPass({ timeout: 10000 })
  const figBtn = figRegion.locator('.pdf-figure-explain-btn')
  await expect(figBtn).toHaveCSS('opacity', '1')
  await figBtn.click()

  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  await expect(preview).toBeVisible()
  await expect(preview.locator('.figure-preview-tooltip-img')).toBeVisible()
  await expect(preview.locator('.figure-preview-tooltip-caption')).toContainText('System architecture.')
  await expect(preview.locator('.figure-preview-ai')).toContainText('Direct explanation for Figure 1.')
  expect(requests.some(r => r.method === 'POST' && r.label === 'Figure 1')).toBe(true)

  // Verify viewport clamping in dark and light themes
  for (const light of [false, true]) {
    await page.evaluate(l => document.body.classList.toggle('light-theme', l), light)
    const box = await preview.boundingBox()
    const vp = page.viewportSize()
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height)
  }

  // 2. Close tooltip, clicking inside Table 1 body does NOT open the tooltip
  await preview.locator('.figure-preview-close').click()
  const tableRegion = reader.locator('.pdf-figure-region[data-fig-key="Table 1#1"]')
  const tableBox = await tableRegion.boundingBox()
  await page.mouse.click(tableBox.x + tableBox.width / 2, tableBox.y + tableBox.height / 2)
  await expect(preview).toHaveCount(0)

  // 3. Hover Table 1 and click its explain button -> opens Table 1 preview + explanation
  await page.mouse.move(tableBox.x + tableBox.width / 2, tableBox.y + tableBox.height / 2)
  await expect(tableRegion).toHaveClass(/is-hovered/)
  const tableBtn = tableRegion.locator('.pdf-figure-explain-btn')
  await expect(tableBtn).toHaveCSS('opacity', '1')
  await tableBtn.click()

  await expect(preview).toBeVisible()
  await expect(preview.locator('.figure-preview-tooltip-img')).toBeVisible()
  await expect(preview.locator('.figure-preview-ai')).toContainText('Direct explanation for Table 1.')
  expect(requests.some(r => r.method === 'POST' && r.label === 'Table 1')).toBe(true)

  // 4. Entering crop-mode hides direct figure/table explain regions
  await preview.locator('.figure-preview-close').click()
  await reader.locator('#viewer-scroll-container').evaluate(el => el.classList.add('crop-mode'))
  await expect(figRegion).toBeHidden()
  await expect(tableRegion).toBeHidden()
})
