import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_B } from './helpers.js'

const docs = ['A', 'B'].map(name => ({ id: `doc-${name}`, filename: `Doc${name}.pdf`, total_pages: 1, metadata: { title: `Document ${name}`, primer_shown: true }, translated_pages: [] }))
const reader = (page, id) => page.frameLocator(`iframe[data-document-id="${id}"]`)
const sse = events => events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('')

async function setup(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: docs })
  await page.route('**/api/library/doc-A/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/doc-B/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_B }))
}

test('the command palette shows matches in the page text and opens them highlighted', async ({ page }) => {
  await setup(page)
  await page.route('**/api/library/command-search?*', route => route.fulfill({ json: { results: [
    { kind: 'question', doc_id: 'doc-A', title: 'Document A', text: 'Sample asked', conversation_id: 'c', message_id: 1 },
    { kind: 'passage', doc_id: 'doc-B', title: 'Document B', page: 1, text: 'Sample PDF B', quote: 'Sample PDF B' },
  ] } }))
  await gotoApp(page)
  await page.keyboard.press('Control+k')
  await page.locator('#reader-command-dialog input').fill('pdf sample')
  const option = page.locator('#reader-command-group-passage + [role="option"]')
  await expect(page.locator('#reader-command-group-passage')).toHaveText('본문')
  await expect(option).toContainText('Document B')
  await expect(option.locator('.reader-command-page-chip')).toBeVisible()
  await expect(option.locator('.reader-command-item-detail mark')).toHaveCount(2)
  await option.click()
  await expect(page).toHaveURL(/id=doc-B/)
  await expect(reader(page, 'doc-B').locator('.sentence-located-box').first()).toBeAttached({ timeout: 20000 })
})

test('a library answer cites pages of its documents and a citation opens the quote', async ({ page }) => {
  await setup(page)
  const answer = 'B says so [p.1]. Nobody said [p.9].'
  const cited = { evidence_id: 'lib_b', doc_id: 'doc-B', page_num: 1, section: 'Document B', quote: 'Sample PDF B', occurrence: 1 }
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [] } }))
  await page.route('**/api/chat/page/stream', route => route.fulfill({ contentType: 'text/event-stream', body: sse([
    ['conversation', { id: 'lib-1', kind: 'library', target: 'research', title: 'q' }],
    ['answer', { delta: answer }],
    ['evidence', { answer_message_id: 2, items: [cited] }],
    ['verification', { status: 'verified_structure', risks: [], citation_links: { 10: 'lib_b' } }],
    ['done', { answer_message_id: 2 }],
  ]) }))
  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#library' })
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel-input').fill('who says so?')
  await page.locator('#ai-panel-input').press('Enter')
  const citation = page.locator('#ai-panel-messages .chat-page-citation')
  await expect(citation).toHaveCount(1)
  await expect(citation.locator('.chat-evidence-heading')).toHaveText('Document B')
  await citation.click()
  await expect(page).toHaveURL(/id=doc-B/)
  await expect(reader(page, 'doc-B').locator('.sentence-located-box').first()).toBeAttached({ timeout: 20000 })
})

test('the glossary is saved per target language and names a line it cannot read', async ({ page }) => {
  await setup(page)
  const stored = { ko: [{ source: 'attention', target: '어텐션' }] }
  let sentBase
  await page.route('**/api/settings/glossary**', route => {
    const request = route.request()
    if (request.method() === 'GET') return route.fulfill({ json: { terms: stored[new URL(request.url()).searchParams.get('target_language')] || [] } })
    const body = request.postDataJSON()
    stored[body.target_language] = body.terms
    sentBase = body.base
    return route.fulfill({ json: body })
  })
  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-translation').click()
  const glossary = page.getByRole('group', { name: '내 용어집' })
  const input = glossary.getByRole('textbox', { name: '내 용어집' })
  const save = glossary.getByRole('button', { name: '저장' })
  await expect(input).toHaveValue('attention = 어텐션')

  await input.fill('attention = 어텐션\nloss')
  await save.click()
  await expect(glossary.locator('output')).toContainText('2번째 줄')
  expect(stored.ko).toHaveLength(1)
  await input.fill('attention = 어텐션\nloss → 손실')
  await save.click()
  await expect(glossary.locator('output')).toContainText('저장했습니다')
  await expect(input).toHaveValue('attention = 어텐션\nloss = 손실')
  expect(stored.ko[1]).toEqual({ source: 'loss', target: '손실' })
  expect(sentBase).toEqual([{ source: 'attention', target: '어텐션' }])

  await page.locator('#setting-target-lang').evaluate(select => { select.value = 'ja'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  await expect(input).toHaveValue('')
})
