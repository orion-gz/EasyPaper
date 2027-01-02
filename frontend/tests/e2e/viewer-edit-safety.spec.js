import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, gotoApp, mockBaseRoutes, waitForReaderReady } from './helpers.js'

test.setTimeout(60_000)

// Three pages; every line reads "Sentence number NN on page N explains one simple topic here."
// The last line of page 1 contains literal HTML.
const PDF = fs.readFileSync(fileURLToPath(new URL('./fixtures/viewer-edit.pdf', import.meta.url)))
const MARKUP = 'Nice <img src="/nope" onerror="1"> "paper"'

async function openReader(page, { translation, memos = {} } = {}) {
  const saved = []
  await mockBaseRoutes(page, {
    documents: [{ id: 'd1', filename: 'a.pdf', total_pages: 3, metadata: { title: 'Edit safety' }, translated_pages: [1] }],
  })
  await page.route('**/api/library/d1/pdf', route => route.fulfill({ contentType: 'application/pdf', body: PDF }))
  await page.route('**/api/library/d1/translation/**', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: translation || { translation: '번역.', sentences: [] } })
    saved.push(route.request().postDataJSON())
    return route.fulfill({ json: {} })
  })
  // Annotations stay in local storage: the server is unreachable.
  await page.route('**/api/library/d1/{annotations,memos}**', route => route.fulfill({ status: 503, body: '{}' }))
  await gotoApp(page)
  await page.evaluate(value => {
    localStorage.setItem('easypaper_memos_d1', JSON.stringify(value))
    location.hash = '#viewer?id=d1'
  }, memos)
  await waitForReaderReady(page)
  await expect(line(page, '40')).toBeAttached()
  await expect.poll(() => evaluateReader(page, () => document.querySelectorAll('.textLayer[data-segmented]').length)).toBeGreaterThan(0)
  return { saved }
}

const line = (page, number) => activeReader(page)
  .locator('.pdf-page-wrapper[data-page="1"] .textLayer span', { hasText: `Sentence number ${number}` }).last()
const stored = (page, kind) => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}').page_1 || [], `easypaper_${kind}_d1`)

async function dragAcross(page, locator, inset = 2) {
  // Away from the edges: a drag there scrolls the page or hits the floating toolbar.
  await locator.evaluate(element => element.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(300)
  const box = await locator.boundingBox()
  await page.mouse.move(box.x + inset, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - Math.max(0.5, inset - 1.5), box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
}

test('a new memo shows PDF markup as text and is ready for typing', async ({ page }) => {
  await openReader(page)
  await dragAcross(page, activeReader(page).locator('.textLayer span', { hasText: 'Payload' }).last(), 6)
  await activeReader(page).locator('#selection-menu .memo-btn').click()

  const memo = activeReader(page).locator('.floating-memo')
  await expect(memo).toHaveCount(1)
  await expect(memo.locator('img')).toHaveCount(0)
  await expect(memo.locator('.floating-memo-title')).toHaveAttribute('title', /<img src=\/pwn onerror=1>/)
  await expect(memo.locator('.floating-memo-textarea')).toBeFocused()
  await page.keyboard.type('note')
  await expect.poll(async () => (await stored(page, 'memos'))[0]?.content).toBe('note')
})

test('a triple-clicked sentence can be highlighted', async ({ page }) => {
  await openReader(page)
  const box = await line(page, '05').boundingBox()
  await page.mouse.click(box.x + 60, box.y + box.height / 2, { clickCount: 3 })
  await activeReader(page).locator('#selection-menu .highlight-btn').click()
  await expect.poll(async () => (await stored(page, 'annotations')).length).toBe(1)
  expect((await stored(page, 'annotations'))[0].text).toContain('Sentence number 05')
})

test('deleting a highlight keeps the one that touches it', async ({ page }) => {
  await openReader(page)
  for (const number of ['05', '06']) {
    await dragAcross(page, line(page, number))
    await activeReader(page).locator('#selection-menu .highlight-btn').click()
    await evaluateReader(page, () => getSelection().removeAllRanges())
  }
  const before = await stored(page, 'annotations')
  expect(before).toHaveLength(2)
  // Make them share one boundary, whatever the drag ended on.
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem('easypaper_annotations_d1'))
    const [first, second] = data.page_1
    first.endOffset = second.startOffset
    delete first.textAnchor
    localStorage.setItem('easypaper_annotations_d1', JSON.stringify(data))
  })
  const box = await line(page, '05').boundingBox()
  await page.mouse.move(5, 5)
  await page.mouse.move(box.x + 50, box.y + box.height / 2, { steps: 4 })
  await activeReader(page).locator('#ann-hover-tooltip .delete-ann-btn').click()
  await expect.poll(async () => (await stored(page, 'annotations')).map(item => item.text)).toEqual([before[1].text])
})

test('clearing a selection removes only the memo of that sentence', async ({ page }) => {
  const memos = { page_1: Array.from({ length: 40 }, (_, index) => ({
    id: `m${index + 1}`, pageNum: 1, sentenceIdx: index, content: `memo ${index + 1}`, x: 5, y: 5,
  })) }
  await openReader(page)
  // Stored after rendering, so no memo card covers the text to select.
  await page.evaluate(value => localStorage.setItem('easypaper_memos_d1', JSON.stringify(value)), memos)
  await dragAcross(page, line(page, '38'), 40)
  await activeReader(page).locator('#selection-menu .clear-btn').click()
  await expect.poll(async () => (await stored(page, 'memos')).length).toBe(39)
  const left = (await stored(page, 'memos')).map(memo => memo.id)
  expect(memos.page_1.map(memo => memo.id).filter(id => !left.includes(id))).toEqual(['m38'])
})

test('editing a memo keeps memos that arrived from another device', async ({ page }) => {
  const memo = (id, content) => ({ id, pageNum: 1, sentenceIdx: 0, content, x: 10, y: 10 })
  await openReader(page, { memos: { page_1: [memo('mine', 'mine')] } })
  const card = activeReader(page).locator('.floating-memo[data-id="mine"]')
  await card.locator('.floating-memo-body').click()
  await page.evaluate(other => {
    const data = JSON.parse(localStorage.getItem('easypaper_memos_d1'))
    data.page_1.push(other)
    localStorage.setItem('easypaper_memos_d1', JSON.stringify(data))
  }, memo('other', 'from the laptop'))
  await card.locator('textarea').press('End')
  await page.keyboard.type(' too')
  await expect.poll(async () => (await stored(page, 'memos')).map(item => item.content)).toEqual(['mine too', 'from the laptop'])
})

test('editing a translated sentence with formatting keeps the whole sentence', async ({ page }) => {
  const trans = '이 문장은 **매우 중요한** 결과를 $x^2$ 로 보여준다.'
  const { saved } = await openReader(page, { translation: {
    translation: trans, sentences: [{ src: 'Sentence number 01 on page 1 explains one simple topic here.', trans }],
  } })
  await activeReader(page).locator('#trans-content-1 .trans-sentence').first().dblclick()
  const editor = activeReader(page).locator('#trans-content-1 .inline-editing')
  await expect(editor).toHaveText(trans)
  await page.keyboard.press('End')
  await page.keyboard.type(' $$')
  await page.keyboard.press('Enter')
  await expect.poll(() => saved.length).toBe(1)
  expect(saved[0].translation).toBe(`${trans} $$`)
  expect(saved[0].sentences[0].trans).toBe(`${trans} $$`)
  await expect(activeReader(page).locator('#trans-content-1 strong')).toHaveText('매우 중요한')
})

test('cancelling a translation edit restores the formatted sentence', async ({ page }) => {
  const trans = '이 문장은 **매우 중요한** 결과다.'
  const { saved } = await openReader(page, { translation: {
    translation: trans, sentences: [{ src: 'Sentence number 01 on page 1 explains one simple topic here.', trans }],
  } })
  const content = activeReader(page).locator('#trans-content-1')
  const before = await content.locator('.trans-text').innerText()
  await content.locator('.trans-sentence').first().dblclick()
  await page.keyboard.type('지울 글')
  await page.keyboard.press('Escape')
  await expect(content.locator('.inline-editing')).toHaveCount(0)
  expect(await content.locator('.trans-text').innerText()).toBe(before)
  expect(saved).toEqual([])
})

test('leaving the page number box goes to the typed page', async ({ page }) => {
  await openReader(page)
  const input = activeReader(page).locator('#page-input')
  await input.fill('3')
  await input.blur()
  await expect.poll(() => evaluateReader(page, () => document.querySelector('#viewer-scroll-container').scrollTop)).toBeGreaterThan(500)
  await expect(input).toHaveValue('3')
  await input.fill('')
  await input.blur()
  await expect(input).toHaveValue('3')
})

test('a confirm dialog shows a document title with markup as text', async ({ page }) => {
  await mockBaseRoutes(page, {
    documents: [{ id: 'd1', filename: 'a.pdf', total_pages: 1, metadata: { title: MARKUP }, translated_pages: [] }],
  })
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await page.locator('.doc-card[data-id="d1"]').click({ button: 'right' })
  await page.locator('.library-context-menu [data-action="delete"]').click()
  const body = page.locator('.custom-confirm-modal-body')
  await expect(body).toContainText(MARKUP)
  await expect(body.locator('img')).toHaveCount(0)
})
