import { test, expect } from '@playwright/test'
import { activeReader, gotoApp, mockBaseRoutes, waitForReaderReady } from './helpers.js'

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

async function openPaper(page, { id = 'paper', pages, references, routes, doc: fields }) {
  const doc = { id, filename: `${id}.pdf`, total_pages: pages.length, metadata: { title: 'Ranked paper' }, translated_pages: [], ...fields }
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
      [line(100, 'A page citing a range [10-12].')],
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
  const run = reader.locator('.citation-tooltip-rank-btn')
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
    const note = await style(reader.locator('.citation-tooltip .reference-disclaimer'))
    expect(note.fontSize).toBe('12px')
    expect(note.color).not.toBe((await style(card('3'))).color)
    // The citation text above already ends with a line
    expect(await card('3').evaluate(node => getComputedStyle(node).borderTopWidth)).toBe('0px')
  })
}

test('the citation preview keeps its labelled actions in one row', async ({ page }) => {
  const { reader, marker, card } = await openRankedPaper(page)
  const actions = reader.locator('.citation-tooltip-actions button:visible')
  const layout = () => actions.evaluateAll(buttons => ({
    rows: new Set(buttons.map(button => Math.round(button.getBoundingClientRect().top))).size,
    labelled: buttons.every(button => button.textContent.trim() && button.title && button.scrollWidth <= button.clientWidth),
  }))
  await marker('3').click()
  await expect(actions).toHaveCount(5)
  expect(await layout()).toEqual({ rows: 1, labelled: true })
  await page.setViewportSize({ width: 340, height: 700 })
  expect(await layout()).toEqual({ rows: 1, labelled: true })

  // Started with the keyboard: the result takes over the focus of the action it replaces.
  await page.setViewportSize({ width: 1280, height: 720 })
  if (!await reader.locator('.citation-tooltip').isVisible()) await marker('3').click()
  await reader.locator('.citation-tooltip-rank-btn').press('Enter')
  await expect(card('3')).toBeFocused()
  await expect(actions).toHaveCount(4)
  expect(await layout()).toEqual({ rows: 1, labelled: true })
})

test('the Scholar links of a citation range line up with their numbers', async ({ page }) => {
  const { reader } = await openRankedPaper(page)
  await reader.locator('.pdf-page-wrapper[data-page="2"]').scrollIntoViewIfNeeded()
  await reader.locator('.pdf-page-wrapper[data-page="2"] .citation-marker-box[data-ref-num="10,11,12"]').first().click()
  await reader.locator('.citation-tooltip-scholar-btn').click()
  const rows = reader.locator('.citation-tooltip-scholar-results .citation-tooltip-result-item')
  await expect(rows).toHaveCount(3)
  const offsets = await rows.evaluateAll(items => items.map(item => {
    const middle = element => { const { top, height } = element.getBoundingClientRect(); return top + height / 2 }
    // Without the padding of the key.
    const text = document.createRange()
    text.selectNodeContents(item.querySelector('.citation-tooltip-multi-key'))
    return Math.abs(middle(text) - middle(item.querySelector('a > span')))
  }))
  expect(Math.max(...offsets)).toBeLessThanOrEqual(1)
})

async function openRelated(reader) {
  await reader.locator('#outline-toggle-btn').click()
  await reader.locator('[data-navigation="references"]').click()
  return reader.locator('#related-references-panel')
}

test('the sidebar lists the ten most related references and goes to where they are cited', async ({ page }) => {
  const { reader, marker } = await openRankedPaper(page, { stored: true, mutate: result => {
    result.items[3].pages = [1, 3]
    result.items[1].pages = []
    return result
  } })
  const panel = await openRelated(reader)
  const rows = panel.locator('.related-reference')
  await expect(rows).toHaveCount(10)
  expect(await rows.evaluateAll(items => items.map(item => item.dataset.refKey))).toEqual(['3', '1', '2', '4', '5', '6', '7', '8', '9', '10'])
  for (const text of ['Paper title number 3', 'A. Author3', '2012', '95%', /방법·데이터 사용|Uses its method/, 'Cited because of reason 3.', 'concept 3 · attention']) {
    await expect(rows.first()).toContainText(text)
  }

  await rows.first().getByRole('button', { name: /1페이지|page 1/ }).click()
  await expect(marker('3')).toHaveClass(/citation-pulse/)
  await expect(marker('3')).not.toHaveClass(/citation-pulse/, { timeout: 4000 })
  await rows.first().getByRole('button', { name: /3페이지|page 3/ }).click()
  await expect(reader.locator('#page-input')).toHaveValue('3')

  await expect(rows.nth(1)).toContainText(/찾지 못했습니다|No citation was located/)
  await rows.nth(1).getByRole('button', { name: /참고문헌 목록 4|Reference list, page 4/ }).click()
  await expect(reader.locator('.pdf-page-wrapper[data-page="4"] .citation-marker-box[data-ref-num="1"]').first()).toHaveClass(/citation-pulse/)
})

test('a paper is ranked from the sidebar, retried after a failure and ranked again', async ({ page }) => {
  const { reader, requests } = await openRankedPaper(page, { failures: 1 })
  const panel = await openRelated(reader)
  await panel.getByRole('button', { name: /관련 연구 평가|Rank related work/ }).click()
  await panel.getByRole('button', { name: /다시 시도|Try again/ }).click()
  await expect(panel.locator('.related-reference')).toHaveCount(10)
  await panel.getByRole('button', { name: /다시 평가|Rank again/ }).click()
  await expect.poll(() => requests).toEqual(['lookup', 'rank', 'rank', 'rank again'])
  await expect(panel.locator('.related-reference')).toHaveCount(10)
  await expect(panel.locator('.related-references-rerun')).toBeFocused()
})

test('text written by the AI or taken from the PDF is shown as text', async ({ page }) => {
  const markup = '<img src=x onerror="window.injected=true">'
  const { reader, marker, card } = await openRankedPaper(page, { stored: true, mutate: result => {
    Object.assign(result.items[3], { reason: markup, concepts: [markup] })
    return result
  } })
  const panel = await openRelated(reader)
  await expect(panel.locator('.related-reference').first()).toContainText(markup)
  await marker('3').click()
  await expect(card('3')).toContainText(markup)
  expect(await reader.locator('body').evaluate(() => window.injected)).toBeUndefined()
  await expect(panel.locator('img')).toHaveCount(0)
})

test('an online link is looked up in place and keeps the keyboard position', async ({ page }) => {
  const { reader } = await openRankedPaper(page, { stored: true })
  await page.route('**/api/library/paper/references/3', route => route.fulfill({ json: { url: 'https://arxiv.org/abs/1706.03762', title: 'Found paper' } }))
  await page.route('**/api/library/paper/references/1', route => route.fulfill({ status: 404, json: { detail: 'none' } }))
  const rows = (await openRelated(reader)).locator('.related-reference')
  await rows.first().getByRole('button', { name: /원문 찾기|Find paper/ }).focus()
  await page.keyboard.press('Enter')
  const link = rows.first().getByRole('link', { name: 'Found paper' })
  await expect(link).toHaveAttribute('href', 'https://arxiv.org/abs/1706.03762')
  await expect(link).toBeFocused()
  await expect(rows.first().getByRole('link', { name: 'Scholar' })).toHaveAttribute('href', /scholar\.google\.com.*Paper%20title%20number%203/)
  await rows.nth(1).getByRole('button', { name: /원문 찾기|Find paper/ }).click()
  await expect(rows.nth(1)).toContainText(/링크를 찾지 못했습니다|No link found/)
})

test('the sidebar leaves room for the paper and its translation on a 1440px window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const { reader } = await openRankedPaper(page, { stored: true })
  await openRelated(reader)
  await expect(reader.locator('.trans-page-block').first()).toBeVisible()
  await expect(reader.locator('.compact-reading-switch').first()).toBeHidden()
  expect(await reader.locator('.outline-header').evaluate(header => header.scrollWidth - header.clientWidth)).toBe(0)
})

test('a related work in the library opens from the list', async ({ page }) => {
  const { reader } = await openRankedPaper(page, { stored: true, mutate: result => { result.items[3].library_doc_id = 'owned'; return result } })
  const row = (await openRelated(reader)).locator('.related-reference').first()
  await expect(row).toContainText(/내 라이브러리|In my library/)
  await row.locator('button.related-reference-title').click()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#viewer?id=owned')
})

test('a general document has no related work tab', async ({ page }) => {
  const reader = await openPaper(page, {
    pages: [[{ x: 72, y: 100, text: 'A general text [1].' }]], references: { references: { 1: 'A. Author. Title of it. 2020.' }, style: 'bracket', start_page: 1 },
    doc: { document_mode: 'general', document_type: 'other' },
    routes: () => page.route('**/api/library/paper/reference-ranking*', () => { throw new Error('a general document must not be ranked') }),
  })
  await waitForReaderReady(page)
  await reader.locator('#outline-toggle-btn').click()
  await expect(reader.locator('[data-navigation="outline"]')).toBeVisible()
  await expect(reader.locator('[data-navigation="references"]')).toBeHidden()
})

test('a saved web page says that it has no references', async ({ page }) => {
  const reader = await openPaper(page, {
    pages: [[{ x: 72, y: 100, text: 'An article.' }]], references: {},
    routes: async () => {
      await page.route('**/api/library/paper/references', route => route.fulfill({ status: 404, json: { detail: 'No PDF' } }))
      await page.route('**/api/library/paper/reference-ranking*', route => route.fulfill({ json: { status: 'not_analyzed' } }))
    },
  })
  await waitForReaderReady(page)
  const panel = await openRelated(reader)
  await expect(panel).toContainText(/참고문헌을 찾지 못했습니다|No references/)
  await expect(panel.locator('button')).toHaveCount(0)
})

test('a paper whose preparation failed can still be ranked by hand', async ({ page }) => {
  const reader = await openPaper(page, {
    pages: [[{ x: 72, y: 100, text: 'A paper.' }]], references: {}, doc: { preparation: { status: 'running' } },
    routes: async () => {
      await page.route('**/api/library/paper/preparation', route => route.fulfill({ json: { status: 'failed' } }))
      await page.route('**/api/library/paper/reference-ranking*', route => route.fulfill({ json: { status: 'not_analyzed' } }))
    },
  })
  await waitForReaderReady(page)
  const panel = await openRelated(reader)
  await expect(panel.getByRole('button', { name: /관련 연구 평가|Rank related work/ })).toBeVisible()
})

const refNums = markers => markers.evaluateAll(boxes => boxes.map(box => box.dataset.refNum))

test('the ten most related references are highlighted where they are cited', async ({ page }) => {
  const { reader, marker, card } = await openRankedPaper(page)
  const highlighted = number => reader.locator(`.pdf-page-wrapper[data-page="${number}"] .is-top-reference`)
  await expect(marker('12')).toBeVisible()
  await expect(reader.locator('.is-top-reference')).toHaveCount(0)
  await marker('3').click()
  await reader.locator('.citation-tooltip-rank-btn').click()
  await expect(card('3')).toContainText('95%')

  await expect(highlighted(1)).toHaveCount(2)
  expect(await refNums(highlighted(1))).toEqual(['3', '1'])
  await expect(marker('3')).toHaveAttribute('aria-label', /3.*(관련 연구 1위, 관련도 95%|related work #1, relevance 95%)/)
  await expect(marker('11')).not.toHaveAttribute('aria-label', /관련도|relevance/)
  // One related work in a range is enough, and the bibliography shows the same ten.
  await reader.locator('.pdf-page-wrapper[data-page="2"]').scrollIntoViewIfNeeded()
  await expect(highlighted(2)).toHaveCount(1)
  expect(await refNums(highlighted(2))).toEqual(['10,11,12'])
  await reader.locator('.pdf-page-wrapper[data-page="4"]').scrollIntoViewIfNeeded()
  await expect(highlighted(4)).toHaveCount(10)
})

test('with citation previews off only related works are marked and nothing opens', async ({ page }) => {
  const { reader, marker } = await openRankedPaper(page, { stored: true, overlay: false })
  const markers = reader.locator('.pdf-page-wrapper[data-page="1"] .citation-marker-box')
  await expect(markers).toHaveCount(2)
  expect(await refNums(markers)).toEqual(['3', '1'])
  await expect(marker('3')).not.toHaveAttribute('role', 'button')
  const box = await marker('3').boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(300)
  await expect(reader.locator('.citation-tooltip')).toBeHidden()

  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-viewer"]').click()
  await page.locator('label:has(#setting-disable-citation-overlay)').click()
  await page.locator('#close-settings-btn').click()
  await expect(marker('12')).toBeVisible()
  await marker('3').click()
  await expect(reader.locator('.citation-tooltip')).toBeVisible()
})

test('the preview and the sidebar show the same relevance, also for a reference the model left out', async ({ page }) => {
  const { reader, marker, card } = await openRankedPaper(page, { stored: true })
  const row = (await openRelated(reader)).locator('.related-reference[data-ref-key="1"]')
  const score = await row.locator('.related-reference-score').textContent()
  await marker('1').click()
  await expect(card('1')).toContainText(score)
  await marker('12').click()
  await expect(card('12')).toContainText(/평가되지 않음|Not ranked/)
  await card('12').getByRole('button', { name: /인용 이유 분석|Explain why/ }).click()
  await expect(card('12')).toContainText('Detail for 12.')
})
