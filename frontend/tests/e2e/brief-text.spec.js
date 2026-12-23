import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, mockBaseRoutes, multipagePdf } from './helpers.js'

// What can be clicked in the text of the briefing: pages, related papers, questions and the review.
test.setTimeout(60_000)

const paper = (id, metadata = {}) => ({
  id, filename: `${id}.pdf`, total_pages: 3, translated_pages: [], document_mode: 'research', document_type: 'research_paper',
  metadata: { title: `Paper ${id}`, primer_shown: true, ...metadata },
})
const BRIEF = {
  schema_version: 3, headline: 'Briefing text', target_lang: 'ko', sampled_pages: [1, 2, 3],
  sections: [
    { id: 'research_question', title: '연구 문제', kind: 'prose', content: '렌더링이 느리다 [p.2].' },
    { id: 'experiment_flow', title: '실험', kind: 'triples', items: [{ hypothesis: '가우시안이면 충분하다', method: '최적화', result: '134 FPS [p.3]' }] },
    { id: 'related_papers', title: '관련 논문', kind: 'citation_graph', items: [
      { name: 'Mip-NeRF 360', cite: '[12]', relation: '비교 기준', links: [{ key: '12', doc_id: 'mip' }] },
      { name: 'Pulsar', cite: '[7]', relation: '래스터화', links: [{ key: '7' }] },
    ] },
    { id: 'reading_path', title: '읽는 순서', kind: 'bullets', items: [{ title: 'Table 1', pages: '3', focus: '속도 비교' }] },
    { id: 'review', title: '읽은 후 확인', kind: 'quiz', items: [{ question: '왜 빠른가?', answer: '정렬을 한 번만 한다.' }] },
  ],
  suggested_questions: ['메모리는 얼마나 쓰나?'],
}

async function setUp(page, docs) {
  const lookups = []
  await mockBaseRoutes(page, { documents: docs })
  await page.route('**/api/library/*/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(3) }))
  await page.route('**/api/library/*/primer?*', route => route.fulfill({ json: BRIEF }))
  await page.route('**/api/library/*/brief-visual**', route => route.fulfill({ json: { status: 'unavailable', visual: null } }))
  const answers = [500, 200]
  await page.route('**/api/library/*/references/*', route => {
    lookups.push(new URL(route.request().url()).pathname)
    return answers.shift() === 500
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { url: 'https://example.org/pulsar', title: 'Pulsar: sphere rendering' } })
  })
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_onboarding_seen', '1')
    localStorage.setItem('easypaper_onboarding_version', '1')
  })
  return lookups
}

async function openToolbarBrief(page, id = 'one') {
  await page.goto(`/index.html#viewer?id=${id}`)
  const reader = activeReader(page)
  await reader.locator('#viewer-screen:not(.document-workspace-loading) #viewer-primer-btn').click({ timeout: 20_000 })
  await expect(reader.locator('#primer-body')).toContainText('Briefing text')
  return reader
}
const brief = scope => scope.locator('#primer-adaptive-sections')
const panelInput = page => page.locator('#ai-panel-input')

test('page references of the text and of the reading path move the reader', async ({ page }) => {
  await setUp(page, [paper('one')])
  const reader = await openToolbarBrief(page)
  await expect(brief(reader)).not.toContainText('hypothesis')
  await expect(brief(reader)).toContainText('가설')
  await brief(reader).getByRole('button', { name: '[p.2]' }).click()
  await expect(reader.locator('#primer-modal')).toBeHidden()
  await expect(reader.locator('#page-input')).toHaveValue('2')

  await reader.locator('#viewer-primer-btn').click()
  await brief(reader).locator('.primer-adaptive-roadmap').getByRole('button', { name: '[p.3]' }).click()
  await expect(reader.locator('#page-input')).toHaveValue('3')
})

test('a page link in the briefing of a new paper starts reading there', async ({ page }) => {
  await setUp(page, [paper('one', { primer_shown: undefined })])
  await page.goto('/index.html#viewer?id=one')
  await brief(activeReader(page)).getByRole('button', { name: '[p.2]' }).click({ timeout: 20_000 })
  await expect(activeReader(page).locator('#viewer-screen:not(.document-workspace-loading) #page-input')).toHaveValue('2', { timeout: 20_000 })
})

test('a related paper in the briefing of a new paper opens in a tab of its own', async ({ page }) => {
  await setUp(page, [paper('one', { primer_shown: undefined }), paper('mip')])
  await page.goto('/index.html#viewer?id=one')
  await brief(activeReader(page)).getByRole('button', { name: '내 라이브러리에서 열기' }).click({ timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('viewer?id=mip')
  await expect(activeReader(page).locator('#viewer-screen:not(.document-workspace-loading) #doc-title')).toHaveText('Paper mip', { timeout: 20_000 })
  await expect(page.getByRole('tab', { name: 'Paper one' })).toBeVisible({ timeout: 20_000 })
})

test('a related paper opens from the library, and others are looked up only on request', async ({ page }) => {
  const lookups = await setUp(page, [paper('one'), paper('mip')])
  const reader = await openToolbarBrief(page)
  expect(lookups).toEqual([])
  await brief(reader).getByRole('button', { name: '원문 찾기' }).click()
  await brief(reader).getByRole('button', { name: '다시 시도' }).click() // the first lookup failed
  const found = brief(reader).getByRole('link', { name: 'Pulsar: sphere rendering' })
  await expect(found).toHaveAttribute('href', 'https://example.org/pulsar')
  await expect(found).toBeFocused() // the button that had the focus is gone
  expect(lookups).toEqual(['/api/library/one/references/7', '/api/library/one/references/7'])

  await brief(reader).getByRole('button', { name: '내 라이브러리에서 열기' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('viewer?id=mip')
})

test('a suggested question waits in the AI panel below an existing draft', async ({ page }) => {
  const sent = []
  page.on('request', request => { if (request.method() === 'POST' && /chat|conversations/.test(request.url())) sent.push(request.url()) })
  await setUp(page, [paper('one')])
  const reader = await openToolbarBrief(page)
  const question = brief(reader).getByRole('button', { name: '메모리는 얼마나 쓰나?' })
  await expect(question).toHaveCSS('text-decoration-line', 'underline')
  await question.click()
  await expect(panelInput(page)).toHaveValue('메모리는 얼마나 쓰나?')
  await expect(page.locator('#ai-panel')).toContainText('Paper one')
  await expect(brief(reader)).toBeVisible()

  await panelInput(page).fill('내가 쓰던 글')
  await question.click()
  await question.click()
  await expect(panelInput(page)).toHaveValue('내가 쓰던 글\n메모리는 얼마나 쓰나?')
  expect(sent).toEqual([])
})

test('marking a paper as read leads to the review', async ({ page }) => {
  await setUp(page, [paper('one')])
  const reader = await openToolbarBrief(page)
  await expect(brief(reader).locator('.primer-label').first()).toHaveText('읽는 순서')
  await reader.locator('#primer-close-btn').click()
  await evaluateReader(page, () => document.querySelector('#viewer-read-toggle-btn').click())
  await reader.locator('.toast-action-btn').click()
  await expect(brief(reader).locator('.primer-label').first()).toHaveText('읽은 후 확인')
  const answer = brief(reader).getByText('정렬을 한 번만 한다.')
  await expect(answer).toBeHidden()
  await brief(reader).getByText('왜 빠른가?').click()
  await expect(answer).toBeVisible()
})

async function openNotesBrief(page) {
  await setUp(page, [paper('one', { read: true }), paper('mip')])
  await page.goto('/index.html')
  await page.locator('#page-dashboard.active').waitFor()
  await page.locator('.sidebar-nav-item[data-page="notes"]').click()
  await page.locator('.notes-paper-row', { hasText: 'Paper one' }).click()
  return page.locator('.notes-tab-content')
}

test('Notes puts a question into the AI panel and opens a related paper', async ({ page }) => {
  const notes = await openNotesBrief(page)
  await expect(notes.locator('.primer-label').first()).toHaveText('읽은 후 확인')
  await notes.getByRole('button', { name: '메모리는 얼마나 쓰나?' }).click()
  await expect(panelInput(page)).toHaveValue('메모리는 얼마나 쓰나?')
  await expect(page.locator('#ai-panel')).toContainText('Paper one')
  await notes.getByRole('button', { name: '내 라이브러리에서 열기' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('viewer?id=mip')
})

test('a page reference in Notes opens the viewer on that page', async ({ page }) => {
  const notes = await openNotesBrief(page)
  await notes.getByRole('button', { name: '[p.2]' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('viewer?id=one&page=2')
})
