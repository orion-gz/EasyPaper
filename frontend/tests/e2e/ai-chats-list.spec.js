import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

// AI Chats list: hover pin and kebab, the item menu, pinned reordering, the by-paper view
// and the inline panel header. The /api/conversations mock keeps its own state.
const DOCS = [
  { id: 'doc-A', filename: 'a.pdf', total_pages: 2, metadata: { title: 'Document A' }, translated_pages: [] },
  { id: 'doc-B', filename: 'b.pdf', total_pages: 2, metadata: { title: 'Document B' }, translated_pages: [] },
]
const ago = minutes => new Date(Date.now() - minutes * 60_000).toISOString()
const conversation = (id, kind, target, title, minutes, paperIds, label = '') => ({
  id, kind, target, title, target_label: label, legacy: 0, created_at: ago(minutes), last_message_at: ago(minutes),
  pin_order: null, locked: 0, paper_ids: paperIds, document_mode: kind === 'graph' || kind === 'whiteboard' ? null : 'research',
  messages: [{ id: 1, role: 'user', content: title }, { id: 2, role: 'assistant', content: `${title} answer` }],
})

async function mockChats(page) {
  const state = {
    conversations: [
      conversation('c-doc', 'document', 'doc-A', 'Doc chat', 5, ['doc-A'], 'Document A'),
      conversation('c-board', 'whiteboard', 'wb_1', 'Board chat', 10, ['doc-B'], 'Board One'),
      conversation('c-graph', 'graph', 'graph', 'Graph chat', 20, ['doc-A', 'doc-B']),
      conversation('c-code', 'paper2code', 'doc-A', 'Code chat', 30, ['doc-A'], 'Document A'),
      conversation('c-cmp', 'compare', 'doc-A,doc-B', 'Compare chat', 40, [], 'Document A · Document B'),
    ],
    papers: {
      'doc-A': { title: 'Document A', document_mode: 'research', name: '', pin_order: null, locked: false },
      'doc-B': { title: 'Document B', document_mode: 'research', name: '', pin_order: null, locked: false },
    },
    calls: [],
  }
  const nextPin = items => Math.min(0, ...items.filter(item => item.pin_order != null).map(item => item.pin_order)) - 1
  const apply = (item, body, all) => {
    if (body.title !== undefined) item[item.messages ? 'title' : 'name'] = body.title
    if (body.locked !== undefined) item.locked = body.locked ? 1 : 0
    if (body.pinned !== undefined) item.pin_order = body.pinned ? nextPin(all) : null
  }
  await page.route('**/api/conversations**', route => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const body = request.postDataJSON?.() || {}
    if (method !== 'GET') state.calls.push([method, url.pathname, body])
    const paper = url.pathname.match(/^\/api\/conversations\/papers\/([^/]+)$/)
    if (url.pathname === '/api/conversations/pin-order') {
      body.conversations.forEach((id, index) => { state.conversations.find(c => c.id === id).pin_order = index })
      body.papers.forEach((id, index) => { state.papers[id].pin_order = index })
      return route.fulfill({ json: { status: 'ok' } })
    }
    if (paper && method === 'PATCH') {
      apply(state.papers[paper[1]], body, Object.values(state.papers))
      return route.fulfill({ json: { status: 'ok' } })
    }
    if (paper && method === 'DELETE') {
      const rows = state.conversations.filter(c => c.paper_ids.includes(paper[1]))
      state.conversations = state.conversations.filter(c => !rows.includes(c) || c.locked)
      return route.fulfill({ json: { deleted: rows.filter(c => !c.locked).length, kept: rows.filter(c => c.locked).length } })
    }
    const one = url.pathname.match(/^\/api\/conversations\/([^/]+)(\/messages)?$/)
    const found = one && state.conversations.find(c => c.id === one[1])
    if (one && !found) return route.fulfill({ status: 404, json: { detail: { code: 'conversation_not_found' } } })
    if (one && method === 'PATCH') {
      apply(found, body, state.conversations)
      return route.fulfill({ json: { conversation: found } })
    }
    if (one && method === 'DELETE') {
      if (found.locked) return route.fulfill({ status: 409, json: { detail: { code: 'conversation_locked' } } })
      state.conversations = state.conversations.filter(c => c !== found)
      return route.fulfill({ json: { status: 'deleted' } })
    }
    if (one) return route.fulfill({ json: { conversation: found, messages: found.messages } })
    const kind = url.searchParams.get('kind')
    const target = url.searchParams.get('target')
    return route.fulfill({ json: {
      conversations: state.conversations.filter(c => (!kind || c.kind === kind) && (!target || c.target === target)),
      papers: state.papers,
    } })
  })
  return state
}

async function openChats(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: DOCS })
  const state = await mockChats(page)
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="chats"]').click()
  await expect(page.locator('#page-chats .aic-pane-main .aic-row')).toHaveCount(5)
  return state
}

const mainRows = page => page.locator('#page-chats .aic-pane-main .aic-row')
const row = (page, text) => mainRows(page).filter({ hasText: text })
const menu = page => page.locator('.chat-item-menu')
async function pick(page, rowLocator, label) {
  await rowLocator.hover()
  await rowLocator.locator('[data-action="menu"]').click()
  await menu(page).getByRole('menuitem', { name: label }).click()
}

test('a row shows pin and kebab on hover, and its menu pins, renames, locks and deletes', async ({ page }) => {
  const state = await openChats(page)
  const code = row(page, 'Code chat')
  await expect(code.locator('[data-action="menu"]')).toHaveCSS('opacity', '0')
  await expect(page.locator('#page-chats [data-action="open"], #page-chats [data-action="chat"]')).toHaveCount(0)
  await code.hover()
  await expect(code.locator('[data-action="pin"]')).toHaveCSS('opacity', '1')
  await code.locator('[data-action="menu"]').click()
  const items = menu(page).getByRole('menuitem')
  await expect(items).toHaveText(['고정', '코드 열기', '이름 변경', '잠금', '프로젝트로 이동', '삭제'])
  await expect(menu(page).locator('[data-action] svg')).toHaveCount(6)
  await expect(menu(page).locator('[data-action="project"]')).toBeDisabled()
  await expect(menu(page).locator('[data-action="delete"]')).toHaveClass(/danger/)
  await page.keyboard.press('Escape')
  await expect(menu(page)).toHaveCount(0)

  // Pin: to the top, with the pin showing without hover.
  await pick(page, code, '고정')
  await expect(mainRows(page).first()).toContainText('Code chat')
  await expect(mainRows(page).first()).toHaveClass(/pinned/)
  await page.mouse.move(0, 0)
  await expect(mainRows(page).first().locator('[data-action="pin"]')).toHaveCSS('opacity', '1')

  // Rename keeps the paper as the subtitle.
  await pick(page, row(page, 'Code chat'), '이름 변경')
  await page.locator('.custom-confirm-modal .folder-dialog-input').fill('My code chat')
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(mainRows(page).first().locator('.aic-row-title')).toHaveText('My code chat')
  await expect(mainRows(page).first().locator('.aic-row-meta')).toContainText('Document A')

  // Lock: no delete until unlocked.
  await pick(page, row(page, 'My code chat'), '잠금')
  await expect(row(page, 'My code chat').locator('.aic-row-lock')).toBeVisible()
  await row(page, 'My code chat').hover()
  await row(page, 'My code chat').locator('[data-action="menu"]').click()
  await expect(menu(page).locator('[data-action="delete"]')).toBeDisabled()
  await menu(page).getByRole('menuitem', { name: '잠금 해제' }).click()
  await pick(page, row(page, 'My code chat'), '삭제')
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(mainRows(page)).toHaveCount(4)
  expect(state.calls.map(([method, path, body]) => `${method} ${path} ${JSON.stringify(body)}`)).toEqual([
    'PATCH /api/conversations/c-code {"pinned":true}',
    'PATCH /api/conversations/c-code {"title":"My code chat"}',
    'PATCH /api/conversations/c-code {"locked":true}',
    'PATCH /api/conversations/c-code {"locked":false}',
    'DELETE /api/conversations/c-code {}',
  ])
})

test('pinned rows reorder by dragging and with Alt+arrow keys', async ({ page }) => {
  const state = await openChats(page)
  for (const title of ['Doc chat', 'Board chat', 'Graph chat']) {
    await row(page, title).hover()
    await row(page, title).locator('[data-action="pin"]').click()
    await expect(row(page, title)).toHaveClass(/pinned/)
  }
  const titles = () => page.locator('#page-chats .aic-pane-main .aic-row.pinned .aic-row-title').allTextContents()
  await expect.poll(titles).toEqual(['Graph chat', 'Board chat', 'Doc chat'])
  await row(page, 'Doc chat').dragTo(row(page, 'Graph chat'), { targetPosition: { x: 20, y: 4 } })
  await expect.poll(titles).toEqual(['Doc chat', 'Graph chat', 'Board chat'])
  expect(state.calls.at(-1)).toEqual(['PUT', '/api/conversations/pin-order', { conversations: ['c-doc', 'c-graph', 'c-board'], papers: [] }])
  await row(page, 'Doc chat').locator('.aic-row-open').focus()
  await page.keyboard.press('Alt+ArrowDown')
  await expect.poll(titles).toEqual(['Graph chat', 'Doc chat', 'Board chat'])
  await expect(row(page, 'Doc chat').locator('.aic-row-open')).toBeFocused()
})

test('the by-paper view lists papers, slides into a paper\'s chats and back', async ({ page }) => {
  const state = await openChats(page)
  const picker = page.locator('#page-chats .aic-list-header .list-header-picker')
  await expect(picker.locator('.provider-picker-btn')).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
  await page.locator('#page-chats .aic-view-select').selectOption('paper')
  await expect(mainRows(page).locator('.aic-row-title')).toHaveText(['Document A', 'Document B'])
  await expect(mainRows(page).first().locator('.aic-row-meta')).toContainText('대화 3개')

  await mainRows(page).first().locator('.aic-row-open').click()
  const slider = page.locator('#page-chats .aic-slider')
  await expect(slider).toHaveClass(/drilled/)
  const detail = page.locator('#page-chats .aic-pane-detail')
  await expect(detail.locator('.aic-detail-title')).toHaveText('Document A')
  await expect(detail.locator('.aic-row-title')).toHaveText(['Doc chat', 'Graph chat', 'Code chat'])
  await expect(page.locator('#page-chats .aic-back-btn')).toBeFocused()
  const listBox = await page.locator('#page-chats .aic-viewport').boundingBox()
  await expect.poll(async () => Math.round((await detail.boundingBox()).x)).toBe(Math.round(listBox.x))

  // A paper's chat opens in the inline panel: its name over the paper's.
  await detail.locator('.aic-row').filter({ hasText: 'Graph chat' }).locator('.aic-row-open').click()
  const heading = page.locator('#ai-panel-inline .ai-panel-heading > span')
  await expect(heading).toHaveText(['Graph chat', 'Research Graph'])

  await page.locator('#page-chats .aic-back-btn').click()
  await expect(slider).not.toHaveClass(/drilled/)
  await expect(mainRows(page).first().locator('.aic-row-open')).toBeFocused()

  // A paper group has the same menu: rename it and pin the other paper above it.
  await pick(page, mainRows(page).first(), '이름 변경')
  await page.locator('.custom-confirm-modal .folder-dialog-input').fill('Main paper')
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(mainRows(page).first().locator('.aic-row-title')).toHaveText('Main paper')
  await expect(mainRows(page).first().locator('.aic-row-meta')).toContainText('Document A')
  await pick(page, row(page, 'Document B'), '고정')
  await expect(mainRows(page).locator('.aic-row-title')).toHaveText(['Document B', 'Main paper'])
  expect(state.calls.slice(-2).map(([method, path, body]) => [method, path, body])).toEqual([
    ['PATCH', '/api/conversations/papers/doc-A', { title: 'Main paper' }],
    ['PATCH', '/api/conversations/papers/doc-B', { pinned: true }],
  ])
})

test('the inline panel header names the conversation, then the paper, and has the same menu after [+]', async ({ page }) => {
  const state = await openChats(page)
  await row(page, 'Doc chat').locator('.aic-row-open').click()
  const inline = page.locator('#ai-panel-inline')
  await expect(inline.locator('.ai-panel-heading > span')).toHaveText(['Doc chat', 'Document A'])
  const kebab = inline.locator('#ai-panel-inline-menu')
  await expect(kebab).toBeVisible()
  const plus = await inline.locator('#ai-panel-inline-new').boundingBox()
  expect((await kebab.boundingBox()).x).toBeGreaterThan(plus.x)
  await kebab.click()
  await expect(menu(page).getByRole('menuitem')).toHaveText(['고정', '논문 열기', '이름 변경', '잠금', '프로젝트로 이동', '삭제'])
  await menu(page).getByRole('menuitem', { name: '이름 변경' }).click()
  await page.locator('.custom-confirm-modal .folder-dialog-input').fill('Renamed in header')
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(inline.locator('.ai-panel-conv-title')).toHaveText('Renamed in header')
  await expect(row(page, 'Renamed in header')).toHaveCount(1)
  await kebab.click()
  await menu(page).getByRole('menuitem', { name: '삭제' }).click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(mainRows(page)).toHaveCount(4)
  await expect(inline.locator('.ai-panel-conv-title')).not.toHaveText('Renamed in header')
  expect(state.calls.at(-1)).toEqual(['DELETE', '/api/conversations/c-doc', {}])
})

test('Paper notes puts its sort dropdown beside the list title, without a border', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: DOCS })
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="notes"]').click()
  const header = page.locator('#page-notes .notes-sidebar-header')
  const button = header.locator('.list-header-picker .provider-picker-btn')
  await expect(button).toBeVisible()
  await expect(button).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)')
  const title = await header.locator('h3').boundingBox()
  const picker = await button.boundingBox()
  expect(picker.x).toBeGreaterThan(title.x + title.width)
  expect(Math.abs((picker.y + picker.height / 2) - (title.y + title.height / 2))).toBeLessThan(4)
  const search = await page.locator('#page-notes .notes-search-box').boundingBox()
  expect(search.y).toBeGreaterThan(picker.y + picker.height)
})

test('the kebab menu opens right under its button, also with a UI scale', async ({ page }) => {
  await openChats(page)
  for (const scale of ['1', '1.5']) {
    await page.evaluate(value => { document.documentElement.style.zoom = value }, scale)
    const button = row(page, 'Code chat').locator('[data-action="menu"]')
    await row(page, 'Code chat').hover()
    await button.click()
    await menu(page).evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
    const [b, m] = [await button.boundingBox(), await menu(page).boundingBox()]
    expect(Math.abs(m.y - (b.y + b.height))).toBeLessThanOrEqual(8 * Number(scale))
    expect(Math.abs((m.x + m.width) - (b.x + b.width))).toBeLessThanOrEqual(2)
    await page.keyboard.press('Escape')
  }
})
