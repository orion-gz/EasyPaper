import { test, expect } from '@playwright/test'
import { activeReader, gotoApp, mockBaseRoutes } from './helpers.js'

/** A PDF whose pages hold the given text runs: { x, y, size, text } with y from the top. */
function textPdf(pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']
  pages.forEach((runs, i) => {
    const stream = runs.map(({ x, y, size = 12, text }) => (
      `BT /F1 ${size} Tf 1 0 0 1 ${x} ${792 - y} Tm (${text.replace(/[\\()]/g, '\\$&')}) Tj ET`)).join('\n')
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`)
  })
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = Buffer.byteLength(pdf)
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf)
}

async function openPaper(page, { id = 'paper', pages, references, routes }) {
  const doc = { id, filename: `${id}.pdf`, total_pages: pages.length, metadata: { title: 'Ranked paper' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route(`**/api/library/${id}/pdf`, route => route.fulfill({ contentType: 'application/pdf', body: textPdf(pages) }))
  await page.route(`**/api/library/${id}/references`, route => route.fulfill({ json: references }))
  await routes?.()
  await gotoApp(page)
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, id)
  return activeReader(page)
}

test('only smaller digits are superscript citations', async ({ page }) => {
  const reader = await openPaper(page, {
    pages: [[
      { x: 72, y: 100, text: 'We measured responses in humans' }, { x: 247.4, y: 95, size: 7, text: '1,2' },
      { x: 72, y: 130, text: 'and the layer called conv2 in our network.' },
    ], [
      { x: 72, y: 100, text: 'References' }, { x: 72, y: 130, text: '1. Gold, J. Signal but not noise. 1999.' },
      { x: 72, y: 150, text: '2. Lu, Z. L. External noise. 1998.' },
    ]],
    references: { references: { 1: 'Gold, J. Signal but not noise. 1999.', 2: 'Lu, Z. L. External noise. 1998.' }, style: 'superscript', start_page: 2 },
  })
  const markers = page => reader.locator(`.pdf-page-wrapper[data-page="${page}"] .citation-marker-box`)
  await expect(markers(1)).toHaveCount(2, { timeout: 15000 })
  expect(await markers(1).evaluateAll(boxes => boxes.map(box => box.dataset.refNum))).toEqual(['1', '2'])
  await expect(markers(2)).toHaveCount(2)
})

/** A four page paper citing [1]..[12], with the ranking endpoints answering from one stored result. */
async function openRankedPaper(page, { automatic = false, stored = false, failures = 0, overlay = true, mutate = result => result } = {}) {
  const references = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [i + 1, `A. Author${i + 1}. Paper title number ${i + 1}. 20${10 + i}.`]))
  const top = ['3', '1', '2', '4', '5', '6', '7', '8', '9', '10']
  const items = Object.fromEntries(top.map((key, i) => [key, {
    score: 95 - i * 3, rank: i + 1, relation: i ? 'baseline' : 'uses', reason: `Cited because of reason ${key}.`,
    concepts: [`concept ${key}`, 'attention'], pages: [1], entry_page: 4, text: references[key],
  }]))
  items[11] = { score: 22, rank: null, relation: null, reason: '', concepts: [], pages: [1], entry_page: 4 }
  items[12] = { score: null, rank: null, relation: null, reason: '', concepts: [], pages: [], entry_page: 4 }
  const result = mutate({ status: 'complete', target_lang: 'ko', analyzed_at: '2026-12-16T00:00:00Z', top, items })
  const requests = []
  const answer = async (route, json) => {
    if (route.request().method() === 'POST' && failures-- > 0) return route.fulfill({ status: 502, json: { detail: 'Temporary failure' } })
    return route.fulfill({ json })
  }
  const routes = async () => {
    await page.route('**/api/library/paper/reference-ranking*', route => {
      const method = route.request().method()
      requests.push(method === 'POST' ? `rank${route.request().postDataJSON().force ? ' again' : ''}` : 'lookup')
      if (method === 'POST' && failures <= 0) stored = true
      return answer(route, stored || method === 'POST' ? result : { status: 'not_analyzed' })
    })
    await page.route('**/api/library/paper/references/*/analysis*', route => {
      const key = route.request().url().match(/references\/(\d+)\//)[1]
      requests.push(`explain ${key}`)
      Object.assign(items[key], { relation: 'background', reason: `Detail for ${key}.`, concepts: ['detail'], score: items[key].score ?? 40 })
      return answer(route, { status: 'complete', key, ...items[key] })
    })
  }
  await page.addInitScript(([automatic, overlay]) => {
    if (sessionStorage.getItem('ranking-settings')) return
    sessionStorage.setItem('ranking-settings', '1')
    localStorage.setItem('easypaper_reference_auto_analysis_research', JSON.stringify(automatic))
    localStorage.setItem('easypaper_figure_overlay_trigger_research', 'click')
    localStorage.setItem('easypaper_disable_citation_overlay_research', JSON.stringify(!overlay))
  }, [automatic, overlay])
  const line = (y, text) => ({ x: 72, y, text })
  const reader = await openPaper(page, {
    pages: [
      [line(100, 'We use the encoder of [3] for our model.'), line(130, 'Group one [1,11] and group two [11] and group three [12].')],
      [line(100, 'A page without citations.')],
      [line(100, 'Another page without citations.')],
      [line(100, 'References'), ...Object.entries(references).map(([key, text], i) => line(130 + i * 20, `[${key}] ${text}`))],
    ],
    references: { references, style: 'bracket', start_page: 4 },
    routes,
  })
  const marker = key => reader.locator(`.pdf-page-wrapper[data-page="1"] .citation-marker-box[data-ref-num="${key}"]`).first()
  await expect(reader.locator('.pdf-page-wrapper[data-page="1"]').first()).toBeVisible({ timeout: 15000 })
  return { reader, requests, marker, card: key => reader.locator(`.reference-analysis-card[data-ref-key="${key}"]`) }
}

test('the automatic ranking switch is an AI generation setting of research mode', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await gotoApp(page)
  const toggle = page.locator('#tab-automation #settings-automation-doc-section label:has(#setting-reference-auto-analysis)')
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-automation"]').click()
  await expect(toggle).toBeVisible()
  await expect(toggle.locator('input')).not.toBeChecked()
  await toggle.click()
  expect(await page.evaluate(() => localStorage.getItem('easypaper_reference_auto_analysis_research'))).toBe('true')
  await page.locator('#close-settings-btn').click()
  await page.locator('#workspace-mode-switch [data-workspace-mode="general"]').click()
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-automation"]').click()
  await expect(toggle).toBeHidden()
})

test('a paper is ranked once when it opens, and only looked up when the switch is off', async ({ page }) => {
  const { requests, marker, card } = await openRankedPaper(page, { automatic: true })
  await expect.poll(() => requests).toEqual(['lookup', 'rank'])
  await marker('3').click()
  await expect(card('3')).toContainText('95%')
  await page.waitForTimeout(500)
  expect(requests).toEqual(['lookup', 'rank'])
})

test('turning the switch on ranks the open paper', async ({ page }) => {
  const { requests } = await openRankedPaper(page)
  await expect.poll(() => requests).toEqual(['lookup'])
  await page.waitForTimeout(500)
  expect(requests).toEqual(['lookup'])
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-automation"]').click()
  await page.locator('label:has(#setting-reference-auto-analysis)').click()
  await expect.poll(() => requests).toEqual(['lookup', 'rank'])
})

test('the citation preview ranks the paper on request and explains a lower reference', async ({ page }) => {
  const { reader, requests, marker, card } = await openRankedPaper(page, { failures: 1 })
  await marker('3').click()
  const run = reader.locator('.citation-tooltip-analysis button')
  await run.click()
  await expect(reader.locator('.citation-tooltip-analysis [role="alert"]')).toBeVisible()
  await run.click()
  await expect(card('3')).toContainText('95%')
  await expect(card('3')).toContainText('Cited because of reason 3.')
  await expect(card('3')).toContainText('concept 3 · attention')
  await expect(card('3').locator('button')).toHaveCount(0)
  expect(requests).toEqual(['lookup', 'rank', 'rank'])

  await page.keyboard.press('Escape')
  await expect(reader.locator('.citation-tooltip')).toBeHidden()
  await marker('1').click()
  await expect(card('1')).toContainText('92%')
  await marker('11').click()
  await expect(card('11')).toContainText('22%')
  await card('11').locator('button').focus()
  await page.keyboard.press('Enter')
  await expect(card('11')).toContainText('Detail for 11.')
  await expect(card('11')).toContainText('22%')
  await expect(card('11')).toBeFocused()
  expect(requests).toEqual(['lookup', 'rank', 'rank', 'explain 11'])
})

for (const light of [false, true]) {
  test(`the ranking in the preview follows its typography in ${light ? 'light' : 'dark'} mode`, async ({ page }) => {
    const { reader, marker, card } = await openRankedPaper(page, { stored: true })
    await marker('3').click()
    await expect(card('3')).toContainText('95%')
    await reader.locator('body').evaluate((body, light) => body.classList.toggle('light-theme', light), light)
    const style = element => element.evaluate(node => { const { fontSize, color } = getComputedStyle(node); return { fontSize, color } })
    expect(await style(card('3'))).toEqual(await style(reader.locator('.citation-tooltip-text')))
  })
}
