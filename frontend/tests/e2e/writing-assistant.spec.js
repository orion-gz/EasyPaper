import { expect, test } from '@playwright/test'
import { mockBaseRoutes } from './helpers.js'

const paper = (id, title, citekey) => ({ doc_id: id, title, citekey, authors: ['Ashish Vaswani', 'Noam Shazeer'], year: 2017 })
const ATTENTION = paper('doc-A', 'Attention Is All You Need', 'vaswani2017attention')
const RECURRENT = { ...paper('doc-B', 'Recurrence Matters', 'doe2019recurrence'), authors: ['Jane Doe'], year: 2019 }
const documents = [ATTENTION, RECURRENT, paper('doc-C', 'A Survey of Cats', 'cat2020survey')].map(item => ({
  id: item.doc_id, filename: `${item.doc_id}.pdf`, total_pages: 9, document_mode: 'research', created_at: '2026-12-01T00:00:00Z',
  metadata: { title: item.title, bibliography: { title: item.title, authors: item.authors, year: item.year, citekey: item.citekey } },
}))
const sse = events => events.map(([name, payload]) => `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
const verdict = (id, value, extra = {}) => ({ id, verdict: value, why: '', page: null, quote: '', reason: '', ...extra })
const candidate = (id, item) => ({ id, ...item, passages: [{ page: 3, text: `Passage of ${item.title}` }] })

async function open(page, replies = {}) {
  const requests = []
  await mockBaseRoutes(page, { documents })
  await page.route('**/api/writing/*', route => {
    const tool = new URL(route.request().url()).pathname.split('/').pop()
    requests.push({ tool, body: route.request().postDataJSON() })
    return route.fulfill({ contentType: 'text/event-stream', body: sse(replies[tool]) })
  })
  await page.goto('/#writing')
  await expect(page.locator('#page-writing .wr-tab').first()).toBeVisible({ timeout: 20000 })
  return requests
}
const panel = (page, tool) => page.locator(`#wr-panel-${tool}`)

test('evidence lists what settles the sentence and folds the rest', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const requests = await open(page, { evidence: [
    ['status', { stage: 'index', done: 0, total: 2 }],
    ['candidates', { terms: ['attention'], items: [candidate('1', RECURRENT), candidate('2', ATTENTION), candidate('3', paper('doc-C', 'A Survey of Cats', 'cat2020survey'))] }],
    ['verdicts', { items: [
      verdict('1', 'contradicts', { page: 4, quote: 'Recurrence remains <b>necessary</b>', reason: '반대로 말한다.' }),
      verdict('2', 'supports', { page: 2, before: 'The Transformer ', quote: 'relies entirely on attention', after: ' to draw dependencies.', reason: '직접 말한다.' }), verdict('3', 'unrelated')] }],
    ['done', {}]] })
  const area = panel(page, 'evidence')
  const run = area.locator('.wr-run')
  await expect(run).toBeDisabled()
  await expect(area.locator('.wr-legend')).toContainText('반대되는 내용을 말하거나 보여 줍니다.')
  await area.locator('textarea').fill('Attention needs no recurrence.')
  await run.click()
  const cards = area.locator('.wr-results > .wr-items > .wr-item')
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(0)).toContainText('뒷받침')
  await expect(cards.nth(0).locator('.wr-excerpt')).toHaveText('The Transformer relies entirely on attention to draw dependencies.')
  await expect(cards.nth(0).locator('mark')).toHaveText('relies entirely on attention')
  await expect(cards.nth(1)).toContainText('반박')
  await expect(cards.nth(1)).toContainText('Recurrence remains <b>necessary</b>')
  await expect(area.locator('.wr-unrelated > summary')).toHaveText('이 문장과 관련 없는 논문 1편')
  await expect(area.getByText('A Survey of Cats', { exact: true })).toBeHidden()
  expect(requests).toEqual([{ tool: 'evidence', body: { claim: 'Attention needs no recurrence.' } }])

  await cards.nth(0).getByRole('button', { name: '\\cite{} 복사' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('\\cite{vaswani2017attention}')
  await cards.nth(0).getByRole('button', { name: '원문 2쪽 열기' }).first().click()
  await expect(page).toHaveURL(/#viewer\?id=doc-A&page=2/)
})

test('the citation check separates unsupported, missing and unread citations', async ({ page }) => {
  await open(page, { check: [
    ['claims', { skipped: 3, items: [
      { id: '1', sentence: 'It works \\cite{vaswani2017attention}.', key: 'vaswani2017attention', ...ATTENTION },
      { id: '2', sentence: 'Others agree \\cite{nobody2020}.', key: 'nobody2020', doc_id: null },
      { id: '3', sentence: 'Secret \\cite{doe2019recurrence}.', key: 'doe2019recurrence', ...RECURRENT }] }],
    ['verdicts', { items: [verdict('3', 'unverified', { why: 'local_only' })] }],
    ['verdicts', { items: [verdict('1', 'unrelated', { reason: '다루지 않는다.' })] }],
    ['notice', { code: 'terms_failed', detail: '' }],
    ['done', {}]] })
  await page.getByRole('tab', { name: '인용 검증' }).click()
  const area = panel(page, 'check')
  await area.locator('textarea').fill('It works \\cite{vaswani2017attention}.')
  await area.locator('.wr-run').click()
  const items = area.locator('.wr-item')
  await expect(items).toHaveCount(3)
  await expect(items.nth(0)).toContainText('근거 못 찾음')
  await expect(items.nth(1)).toContainText('라이브러리에 없음')
  await expect(items.nth(2)).toContainText('외부 AI로 보내지 않았습니다')
  await expect(area).toContainText('나머지 3개는 나눠서')
  await expect(area.locator('.wr-status')).toContainText('입력한 단어로만 검색')
})

const DRAFT = [
  ['papers', { items: [ATTENTION, RECURRENT] }],
  ['sentence', { paragraph: 1, text: 'Attention gains 5%.', evidence: [{ doc_id: 'doc-A', page: 2, text: 'It gains five percent.' }] }],
  ['sentence', { paragraph: 1, text: 'The question is open.', evidence: [] }],
  ['done', { cited_doc_ids: ['doc-A'], bibtex: '@misc{vaswani2017attention}' }]]

test('a draft links sentences to passages, copies as LaTeX and goes on to the check', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const requests = await open(page, { draft: DRAFT, check: [['claims', { skipped: 0, items: [] }], ['done', {}]] })
  await page.getByRole('tab', { name: '관련 연구 초안' }).click()
  const area = panel(page, 'draft')
  await area.getByRole('checkbox', { name: /Attention Is All You Need/ }).check()
  await expect(area.locator('.wr-run')).toBeDisabled()
  await area.getByPlaceholder('논문 검색').fill('recurrence')
  await expect(area.getByRole('checkbox')).toHaveCount(1)
  await area.getByRole('checkbox', { name: /Recurrence Matters/ }).check()
  await expect(area.locator('.wr-pick-count')).toHaveText('2/10')
  await area.locator('textarea').fill('Sparse attention')
  await area.locator('.wr-run').click()

  const sentences = area.locator('.wr-draft-sentence')
  await expect(sentences).toHaveCount(2)
  await sentences.nth(0).click()
  await expect(area.locator('.wr-draft-evidence')).toContainText('It gains five percent.')
  await expect(sentences.nth(0)).toHaveText('Attention gains 5% [vaswani2017attention].')
  await sentences.nth(1).focus()
  await page.keyboard.press('Enter')
  await expect(area.locator('.wr-draft-evidence')).toContainText('연결된 근거가 없는 문장')
  await expect(area).toContainText('초안에 쓰지 않은 논문: Recurrence Matters')
  await area.getByRole('button', { name: 'LaTeX 복사' }).click()
  const latex = 'Attention gains 5\\%~\\cite{vaswani2017attention}. The question is open.'
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(latex)
  const download = page.waitForEvent('download')
  await area.getByRole('button', { name: '.bib 다운로드' }).click()
  expect((await download).suggestedFilename()).toBe('related-work.bib')

  await area.getByRole('button', { name: '인용 검증하기' }).click()
  await expect(page.getByRole('tab', { name: '인용 검증' })).toHaveAttribute('aria-selected', 'true')
  await expect(panel(page, 'check')).toContainText('인용을 찾지 못했습니다')
  expect(requests).toEqual([
    { tool: 'draft', body: { doc_ids: ['doc-A', 'doc-B'], focus: 'Sparse attention', language: 'en' } },
    { tool: 'check', body: { text: latex } }])
})

test('text and results survive leaving the page, and errors are shown', async ({ page }) => {
  await open(page, { evidence: [['candidates', { terms: [], items: [] }], ['error', { code: 'failed', message: 'provider down' }]] })
  const area = panel(page, 'evidence')
  await area.locator('textarea').fill('Kept sentence')
  await area.locator('.wr-run').click()
  await expect(area.getByRole('alert')).toContainText('provider down')
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await page.locator('.sidebar-nav-item[data-page="writing"]').click()
  await expect(area.locator('textarea')).toHaveValue('Kept sentence')
  await expect(area.getByRole('alert')).toContainText('provider down')
})

test('a running search can be stopped', async ({ page }) => {
  await open(page)
  await page.route('**/api/writing/evidence', () => {})
  const area = panel(page, 'evidence')
  await area.locator('textarea').fill('Slow sentence')
  await area.locator('.wr-run').click()
  await expect(area.locator('.wr-run')).toHaveText('중지')
  await expect(area.locator('.skel').first()).toBeVisible()
  await area.locator('.wr-run').click()
  await expect(area.locator('.wr-run')).toHaveText('근거 찾기')
  await expect(area.locator('.skel')).toHaveCount(0)
})

test('the page belongs to research mode only', async ({ page }) => {
  await open(page)
  await page.locator('[data-workspace-mode="general"]:visible').click()
  await expect(page.locator('.sidebar-nav-item[data-page="writing"]')).toBeHidden()
  await expect(page.locator('#page-writing')).toBeHidden()
})
