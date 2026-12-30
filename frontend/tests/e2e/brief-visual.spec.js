import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, mockBaseRoutes, multipagePdf } from './helpers.js'

test.setTimeout(60_000)

const paper = (id = 'bv', metadata = {}) => ({
  id, filename: `${id}.pdf`, total_pages: 3, translated_pages: [], document_mode: 'research', document_type: 'research_paper',
  metadata: { title: `Paper ${id}`, primer_shown: true, ...metadata },
})
const BRIEF = { schema_version: 3, headline: 'Briefing text', sections: [{ id: 'research_question', title: 'Question', kind: 'prose', content: 'Briefing text about the question.' }] }
const visual = ({ text = 'Encoder feeds decoder', js = '', html = '' } = {}) => ({
  version: '1.0', surfaceId: 'brief-visual', rootId: 'root', dataModel: {},
  components: [{
    id: 'root', type: 'SandboxVisual', title: 'Core idea', height: 240, css: '', js,
    html: `<div class="ep-card"><p>${text}</p><button type="button" class="ep-cite" data-ep-page="2">p. 2</button></div>${html}`,
  }],
})
const ready = options => ({ status: 'ready', visual: visual(options) })

/** Serves `answers` one after another (the last one repeats) and records every request. */
async function setUp(page, { docs = [paper()], answers = [ready()], storage = {} } = {}) {
  const requests = []
  await mockBaseRoutes(page, { documents: docs })
  await page.route('**/api/library/*/pdf', route => route.fulfill({ contentType: 'application/pdf', body: multipagePdf(3) }))
  await page.route('**/api/library/*/primer?*', route => route.fulfill({ json: BRIEF }))
  await page.route('**/api/library/*/brief-visual**', route => {
    const request = route.request()
    requests.push({ method: request.method(), body: request.postDataJSON?.() ?? null })
    const answer = answers.length > 1 ? answers.shift() : answers[0]
    return answer === 500 ? route.fulfill({ status: 500, json: {} }) : route.fulfill({ json: answer })
  })
  await page.addInitScript(values => {
    localStorage.setItem('easypaper_onboarding_seen', '1')
    localStorage.setItem('easypaper_onboarding_version', '1')
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
  }, storage)
  return requests
}

async function openToolbarBrief(page) {
  await page.goto('/index.html#viewer?id=bv')
  const reader = activeReader(page)
  await reader.locator('#viewer-screen:not(.document-workspace-loading) #viewer-primer-btn').click({ timeout: 20_000 })
  await expect(reader.locator('#primer-body')).toContainText('Briefing text')
  return reader
}
const picture = scope => scope.locator('.brief-visual iframe.a2ui-sandbox-frame').contentFrame()

test('the briefing shows the picture and its page link closes it and moves the reader', async ({ page }) => {
  const requests = await setUp(page)
  const reader = await openToolbarBrief(page)
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible()
  await expect(reader.locator('.brief-visual')).toContainText('AI가 만든 그림입니다')
  expect(requests).toEqual([{ method: 'POST', body: { target_lang: 'ko', force: false } }])

  await picture(reader).getByRole('button', { name: 'p. 2' }).click()
  await expect(reader.locator('#primer-modal')).toBeHidden()
  await expect(reader.locator('#page-input')).toHaveValue('2')
})

test('a page link in the briefing of a new paper starts reading on that page', async ({ page }) => {
  await setUp(page, { docs: [paper('bv', { primer_shown: undefined })] })
  await page.goto('/index.html#viewer?id=bv')
  const reader = activeReader(page)
  await picture(reader).getByRole('button', { name: 'p. 2' }).click({ timeout: 20_000 })
  await expect(reader.locator('#viewer-screen:not(.document-workspace-loading) #page-input')).toHaveValue('2', { timeout: 20_000 })
  await expect(reader.locator('.pdf-page-wrapper[data-page="2"]')).toBeInViewport()
})

test('the text is readable while the picture is drawn, and reopening does not start another one', async ({ page }) => {
  const pending = { status: 'pending', visual: null }
  const requests = await setUp(page, { answers: [pending, pending, ready()] })
  const reader = await openToolbarBrief(page)
  await expect(reader.locator('.brief-visual [role="status"]')).toBeVisible()
  await expect(reader.locator('.brief-visual iframe')).toHaveCount(0)
  await reader.locator('#primer-close-btn').click()
  await expect(reader.locator('#primer-modal')).toBeHidden()
  const whileClosed = requests.length
  await page.waitForTimeout(3500)
  expect(requests).toHaveLength(whileClosed)

  await reader.locator('#viewer-primer-btn').click()
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible({ timeout: 10_000 })
  expect(requests.filter(request => request.body?.force)).toEqual([])
})

test('a failure offers a retry that asks for a new picture', async ({ page }) => {
  const requests = await setUp(page, { answers: [{ status: 'failed', visual: null }, ready()] })
  const reader = await openToolbarBrief(page)
  await expect(reader.locator('.brief-visual')).toContainText('그림을 만들지 못했습니다')
  await reader.locator('.brief-visual').getByRole('button', { name: '다시 시도' }).click()
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible()
  expect(requests.at(-1).body.force).toBe(true)
})

test('a lost connection ends in a retry that joins the run instead of paying for another', async ({ page }) => {
  const requests = await setUp(page, { answers: [{ status: 'pending', visual: null }, 500, ready()] })
  const reader = await openToolbarBrief(page)
  await reader.locator('.brief-visual').getByRole('button', { name: '다시 시도' }).click({ timeout: 10_000 })
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible()
  expect(requests.at(-1)).toEqual({ method: 'POST', body: { target_lang: 'ko', force: false } })
})

test('redrawing keeps the current picture until the new one arrives', async ({ page }) => {
  const requests = await setUp(page, { answers: [ready(), { ...ready(), status: 'pending' }, ready({ text: 'Second drawing' })] })
  const reader = await openToolbarBrief(page)
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible()
  const redraw = reader.locator('.brief-visual').getByRole('button', { name: '다시 만들기' })
  await redraw.click()
  await expect(redraw).toBeDisabled()
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible()
  await expect(picture(reader).getByText('Second drawing')).toBeVisible({ timeout: 10_000 })
  expect(requests[1].body.force).toBe(true)
})

test('a tall picture is shown whole instead of scrolling inside the briefing', async ({ page }) => {
  await setUp(page, { answers: [ready({ html: '<div style="height:1200px">Tall drawing</div>' })] })
  const reader = await openToolbarBrief(page)
  const frame = reader.locator('.brief-visual iframe.a2ui-sandbox-frame')
  await expect.poll(async () => (await frame.boundingBox())?.height).toBeGreaterThan(1200)
})

test('a broken script of the model leaves the picture and its page links working', async ({ page }) => {
  await setUp(page, { answers: [ready({ js: 'function ( {' })] })
  const reader = await openToolbarBrief(page)
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible()
  await picture(reader).getByRole('button', { name: 'p. 2' }).click()
  await expect(reader.locator('#page-input')).toHaveValue('2')
})

test('the picture cannot move the reader or copy anything on its own', async ({ page }) => {
  await setUp(page, { answers: [ready({ js: `
    window.easypaper.jumpPage(2)
    window.easypaper.emitAction({ scope: 'local', name: 'copy_text', text: 'injected' })
    document.body.dataset.sent = 'yes'` })] })
  const reader = await openToolbarBrief(page)
  await expect(picture(reader).locator('body')).toHaveAttribute('data-sent', 'yes')
  // The click that opened the briefing still counts as a user gesture for a few seconds, so wait it out and try again.
  await expect(reader.locator('#primer-modal')).toBeVisible()
  await expect(reader.locator('#page-input')).toHaveValue('1')
})

test('nothing is requested when the sandbox setting is off', async ({ page }) => {
  const requests = await setUp(page, { storage: { easypaper_disable_sandbox_chat_visuals_research: 'true' } })
  const reader = await openToolbarBrief(page)
  await page.waitForTimeout(500)
  expect(requests).toEqual([])
  await expect(reader.locator('.brief-visual')).toBeHidden()
})

test('a local-only document says why it has no picture', async ({ page }) => {
  await setUp(page, { answers: [{ status: 'unavailable', visual: null }] })
  const reader = await openToolbarBrief(page)
  await expect(reader.locator('.brief-visual')).toContainText('로컬 처리 전용 문서')
  await expect(reader.locator('.brief-visual button')).toHaveCount(0)
})

test('the picture fits a phone without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await setUp(page, { docs: [paper('bv', { primer_shown: undefined })] })
  await page.goto('/index.html#viewer?id=bv')
  const reader = activeReader(page)
  await expect(picture(reader).getByText('Encoder feeds decoder')).toBeVisible({ timeout: 20_000 })
  expect(await evaluateReader(page, () => {
    const scroller = document.querySelector('.primer-tab-panels')
    return scroller.scrollWidth - scroller.clientWidth
  })).toBeLessThanOrEqual(0)
})

// ── Notes ────────────────────────────────────────────────────────────────

const openNotes = async page => {
  await page.goto('/index.html')
  await page.locator('#page-dashboard.active').waitFor()
  await page.locator('.sidebar-nav-item[data-page="notes"]').click()
}

test('Notes shows the picture in the briefing tab and opens the viewer on the linked page', async ({ page }) => {
  await setUp(page)
  await openNotes(page)
  const notes = page.locator('.notes-tab-content')
  await expect(notes).toContainText('Briefing text')
  await picture(notes).getByRole('button', { name: 'p. 2' }).click()
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('viewer?id=bv&page=2')
})

test('the controls of a picture are translated in Notes even when the chat texts arrive late', async ({ page }) => {
  await setUp(page, { answers: [ready({ js: 'document.body.dataset.ran = 1' })] })
  await page.route(/assets\/chat-[^/]*\.js$/, async route => {
    await new Promise(resolve => setTimeout(resolve, 3000))
    await route.continue()
  })
  await openNotes(page)
  const controls = page.locator('.notes-tab-content .a2ui-sandbox-controls')
  await expect(controls).toContainText('초기화')
  await expect(controls).toContainText('크게 보기')
})

test('Brief visual expand button opens viewport lightbox above briefing modal and supports page jumps', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 })
  await setUp(page)
  const reader = await openToolbarBrief(page)

  const expandBtn = reader.locator('.brief-visual .a2ui-sandbox-btn[aria-expanded]')
  await expect(expandBtn).toHaveText('크게 보기')
  await expandBtn.click()

  const overlay = reader.locator('.a2ui-expand-overlay')
  await expect(overlay).toBeVisible()
  const dialogBox = await overlay.locator('.a2ui-expand-dialog').boundingBox()
  expect(dialogBox.width).toBeGreaterThanOrEqual(800)

  // Escape closes only the expand lightbox and leaves the Brief modal open underneath
  await page.keyboard.press('Escape')
  await expect(overlay).toHaveCount(0)
  await expect(reader.locator('#primer-modal')).toBeVisible()

  // Re-open lightbox and click p. 2 inside expanded iframe -> closes both modals and jumps to page 2
  await expandBtn.click()
  await expect(overlay).toBeVisible()
  const modalFrame = overlay.locator('iframe.a2ui-sandbox-frame--expanded').contentFrame()
  await modalFrame.getByRole('button', { name: 'p. 2' }).click()
  await expect(overlay).toHaveCount(0)
  await expect(reader.locator('#primer-modal')).toBeHidden()
  await expect(reader.locator('#page-input')).toHaveValue('2')
})

test('a picture that arrives late never shows up under another paper', async ({ page }) => {
  await setUp(page, { docs: [paper('first'), paper('second')] })
  let release
  const held = new Promise(resolve => { release = resolve })
  await page.route('**/api/library/first/brief-visual**', async route => {
    await held
    await route.fulfill({ json: ready({ text: 'Picture of the first paper' }) })
  })
  await page.route('**/api/library/second/brief-visual**', route => route.fulfill({ json: ready({ text: 'Picture of the second paper' }) }))
  await openNotes(page)
  const asked = page.waitForRequest('**/api/library/first/brief-visual**')
  await page.locator('.notes-paper-row', { hasText: 'Paper first' }).click()
  await asked
  await page.locator('.notes-paper-row', { hasText: 'Paper second' }).click()
  const notes = page.locator('.notes-tab-content')
  await expect(picture(notes).getByText('Picture of the second paper')).toBeVisible()
  const late = page.waitForResponse('**/api/library/first/brief-visual**')
  release()
  await late
  await page.waitForTimeout(300)
  await expect(notes.locator('.brief-visual iframe')).toHaveCount(1)
  await expect(picture(notes).getByText('Picture of the second paper')).toBeVisible()
})

test('Notes of general documents asks for no picture', async ({ page }) => {
  const requests = await setUp(page, { docs: [{ ...paper(), document_mode: 'general', document_type: 'manual' }] })
  await page.route('**/api/settings/workspace', route => route.fulfill({ json: {
    onboarding_version: 1, current_onboarding_version: 1, preferred_workspace_mode: 'general', document_type_options: {},
  } }))
  await openNotes(page)
  await expect(page.locator('.notes-tab-content')).toContainText('Briefing text')
  await page.waitForTimeout(300)
  expect(requests).toEqual([])
})
