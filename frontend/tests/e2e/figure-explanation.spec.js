import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp } from './helpers.js'

function multipagePdf(count, contentForPage) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (let i = 0; i < count; i++) {
    const content = contentForPage?.(i + 1) ?? `BT /F1 18 Tf 50 700 Td (Page ${i + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`)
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
  const unnumberedBtn = unnumberedRegion.locator('.pdf-equation-explain-btn')
  // Clicking mid-transition makes Playwright retry with a scroll, and scrolling clears the hover.
  await expect(unnumberedBtn).toHaveCSS('opacity', '1')
  await unnumberedBtn.click()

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

for (const focusMode of [false, true]) test(`clicking an equation explains it, while dragging over it still selects its text (focus mode ${focusMode ? 'on' : 'off'})`, async ({ page }) => {
  const doc = { id: 'eq-click', filename: 'Click.pdf', total_pages: 1, metadata: { title: 'Click' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.addInitScript(focusMode => {
    localStorage.setItem('easypaper_figure_auto_explain_research', 'false')
    localStorage.setItem('easypaper_focus_mode_enabled_research', String(focusMode))
  }, focusMode)
  await page.route('**/api/library/eq-click/pdf', route => route.fulfill({
    contentType: 'application/pdf',
    body: multipagePdf(1, () => [
      'BT /F1 14 Tf 60 560 Td (We compute the attention weights as follows:) Tj ET',
      'BT /F1 14 Tf 100 480 Td (y = alpha * x + beta) Tj ET',
    ].join('\n')),
  }))
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await page.route('**/api/library/eq-click/images?**', route => route.fulfill({ json: { start: 1, end: 1, images: [] } }))
  const posts = []
  await page.route('**/api/library/eq-click/figures/explanation*', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { status: 'not_analyzed' } })
    posts.push(route.request().postDataJSON())
    return route.fulfill({ json: { status: 'complete', label: 'Equation', kind: 'Equation', page: 1, explanation: 'A linear map.' } })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=eq-click' })
  const reader = activeReader(page)
  const pageEl = reader.locator('.pdf-page-wrapper[data-page="1"]')
  const region = pageEl.locator('.pdf-equation-region')
  await expect(region).toHaveCount(1, { timeout: 15000 })
  const preview = reader.locator('.figure-preview-tooltip:not(.hidden)')
  const selected = () => pageEl.evaluate(el => el.ownerDocument.getSelection().toString())
  // The region is null for a moment when the text layer is rebuilt after loading.
  let box
  await expect.poll(async () => { box = await region.boundingBox(); return box }).not.toBeNull()
  const y = box.y + box.height / 2

  // A drag selects the formula and a click on the sentence above keeps its own action.
  await page.mouse.move(box.x + 12, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 12, y, { steps: 5 })
  await page.mouse.up()
  expect((await selected()).length).toBeGreaterThan(5)
  await expect(preview).toHaveCount(0)
  const prose = await pageEl.locator('.textLayer span', { hasText: 'We compute' }).first().boundingBox()
  await page.mouse.click(prose.x + 40, prose.y + prose.height / 2)
  await expect(pageEl.locator('.sentence-active-box')).not.toHaveCount(0)
  await expect(preview).toHaveCount(0)
  expect(posts).toHaveLength(0)

  await page.mouse.click(box.x + box.width / 2, y)
  await expect(preview).toBeVisible()
  await expect(preview.locator('.figure-preview-ai')).toContainText('A linear map.')
  expect(posts).toHaveLength(1)
  expect(posts[0].label).toBe('Equation')
  expect(posts[0].bbox).toBeTruthy()

  // Passing the sentence above on the way to the preview must not close it.
  await page.mouse.move(prose.x + 40, prose.y + prose.height / 2, { steps: 4 })
  await page.waitForTimeout(400)
  await expect(preview).toBeVisible()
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
