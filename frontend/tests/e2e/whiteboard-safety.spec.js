import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, gotoApp, mockBaseRoutes } from './helpers.js'

test.setTimeout(60_000)

const emptyState = () => ({ schemaVersion: 1, gridStyle: 'dots', groups: {}, items: {}, frames: {}, connectors: {}, strokes: [], savedViews: [] })
const sticky = (id, x, text) => ({ id, type: 'sticky', x, y: 60, w: 210, h: 150, zIndex: 11, color: 'amber', text })
const twoNotes = () => ({ ...emptyState(), items: { s1: sticky('s1', 60, 'one'), s2: sticky('s2', 400, 'two') } })
const paperWithNote = () => ({
  ...emptyState(),
  groups: { g1: { id: 'g1', docId: 'doc_1', title: 'Paper One', totalPages: 1, layoutMode: 'grid', x: 60, y: 60, color: 'blue' } },
  items: {
    p1: { id: 'p1', type: 'page', docId: 'doc_1', groupId: 'g1', pageNum: 1, x: 60, y: 120, w: 240, h: 320, zIndex: 11 },
    n1: { id: 'n1', type: 'markdown', title: 'Mine', content: 'MY OWN NOTE', mode: 'preview', sourceDocId: 'doc_1', x: 420, y: 60, w: 300, h: 300, zIndex: 12, tags: [] },
  },
})
const sse = events => ({ contentType: 'text/event-stream', body: events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('') })

/** Opens Board A on a mocked server that stores boards; `respond(payload, board)` may force a PATCH status. */
async function openBoard(page, state, { respond = () => null } = {}) {
  const board = (id, title, boardState) => ({ id, title, version: 1, viewport: { x: 80, y: 60, zoom: 1 }, state: boardState })
  const boards = new Map([['wb_1', board('wb_1', 'Board A', state)], ['wb_2', board('wb_2', 'Board B', emptyState())]])
  const patches = []
  await mockBaseRoutes(page, {
    documents: [{ id: 'doc_1', filename: 'a.pdf', total_pages: 1, content_kind: 'pdf', metadata: { title: 'Paper One' } }],
    folders: [],
  })
  await page.route('**/api/library/*/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/whiteboards', route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      const created = { ...board(`wb_${boards.size + 1}`, body.title, body.state || emptyState()), viewport: body.viewport || { x: 0, y: 0, zoom: 1 } }
      boards.set(created.id, created)
      return route.fulfill({ json: created })
    }
    return route.fulfill({ json: { whiteboards: [...boards.values()].map(({ id, title, version }) => ({ id, title, version })) } })
  })
  await page.route(/\/api\/whiteboards\/wb_\d+$/, route => {
    const target = boards.get(new URL(route.request().url()).pathname.split('/').pop())
    if (route.request().method() === 'PATCH') {
      const payload = route.request().postDataJSON()
      patches.push({ id: target.id, ...payload })
      const status = respond(payload, target)
        || (payload.expected_version != null && payload.expected_version !== target.version ? 409 : null)
      if (status) return route.fulfill({ status, json: { detail: 'refused' } })
      if (payload.title !== undefined) target.title = payload.title
      if (payload.viewport) target.viewport = payload.viewport
      if (payload.state) target.state = payload.state
      if (payload.state || payload.title !== undefined) target.version += 1
    }
    return route.fulfill({ json: target })
  })
  await gotoApp(page)
  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('.wb-home-card[data-board-id="wb_1"] .wb-home-card-open').click()
  await expect(page.locator('#wb-save-status')).toHaveAttribute('data-state', 'saved')
  await expect(page.locator('.wb-item').first()).toBeVisible()
  return { boards, patches }
}
const note = (page, id) => page.locator(`[data-item-id="${id}"] textarea`)
const goHome = page => page.evaluate(() => { location.hash = '#whiteboard' })

test('an edit made while another window changed the board is kept as a new board', async ({ page }) => {
  const { boards } = await openBoard(page, twoNotes())
  Object.assign(boards.get('wb_1'), { version: 5, state: { ...twoNotes(), items: { s1: sticky('s1', 60, 'from the other window') } } })

  await note(page, 's1').fill('my edit')
  await expect.poll(() => boards.get('wb_3')?.state.items.s1.text).toBe('my edit')
  await expect(page).toHaveURL(/board=wb_3/)
  await expect(note(page, 's1')).toHaveValue('my edit')

  await note(page, 's2').fill('later edit')
  await expect.poll(() => boards.get('wb_3').state.items.s2.text).toBe('later edit')
  expect(boards.get('wb_1').state.items.s1.text).toBe('from the other window')
  expect(boards.size).toBe(3)
})

test('a failed save is retried without another edit', async ({ page }) => {
  let failures = 1
  const { boards } = await openBoard(page, twoNotes(), { respond: () => (failures-- > 0 ? 500 : null) })
  await note(page, 's1').fill('kept')
  await expect(page.locator('#wb-save-status')).toHaveAttribute('data-state', 'error')
  await expect.poll(() => boards.get('wb_1').state.items.s1.text, { timeout: 12_000 }).toBe('kept')
  await expect(page.locator('#wb-save-status')).toHaveAttribute('data-state', 'saved')
})

test('leaving a board that cannot be saved asks before dropping the edit', async ({ page }) => {
  let failing = true
  const { boards } = await openBoard(page, twoNotes(), { respond: () => (failing ? 500 : null) })
  await note(page, 's1').fill('do not lose me')
  await goHome(page)
  const dialog = page.locator('.custom-confirm-modal')
  await dialog.locator('.cancel-btn').click()
  await expect(page).toHaveURL(/board=wb_1/)
  await expect(note(page, 's1')).toHaveValue('do not lose me')
  failing = false
  await goHome(page)
  await expect(page.locator('.wb-shell.is-home')).toBeVisible()
  expect(boards.get('wb_1').state.items.s1.text).toBe('do not lose me')
})

test('closing the window saves a small board and holds a large one until it is saved', async ({ page }) => {
  const { boards, patches } = await openBoard(page, twoNotes())
  const dialogs = []
  page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.accept() })
  await note(page, 's1').click()
  await note(page, 's1').fill('small')
  await page.reload()
  await expect.poll(() => boards.get('wb_1').state.items.s1.text).toBe('small')
  expect(patches.at(-1).expected_version).toBe(1)
  expect(dialogs).toEqual([])

  await note(page, 's1').click()
  await note(page, 's1').fill('L'.repeat(90_000))
  await page.reload()
  expect(dialogs).toEqual(['beforeunload'])
})

test('moving around a board does not count as an edit', async ({ page }) => {
  const { boards, patches } = await openBoard(page, twoNotes())
  await page.locator('.wb-zoom-in-btn').click()
  await expect.poll(() => boards.get('wb_1').viewport.zoom).toBeGreaterThan(1)
  expect(patches.map(({ id, viewport, ...rest }) => rest)).toEqual([{}])
  await expect(page.locator('#wb-save-status')).toHaveAttribute('data-state', 'saved')
})

test('an AI note survives undo while it is being written', async ({ page }) => {
  let finish
  const written = new Promise(resolve => { finish = resolve })
  const { boards } = await openBoard(page, twoNotes())
  await page.route('**/api/whiteboards/ai-synthesize', async route => {
    await written
    return route.fulfill(sse([{ token: 'AI RESULT' }, { done: true }]))
  })
  await note(page, 's1').fill('edited')
  await page.locator('.wb-stage').click({ position: { x: 700, y: 400 } })
  await page.locator('.wb-item[data-item-id="s2"]').click({ position: { x: 4, y: 4 } })
  await page.locator('#wb-selection-bar [data-ai-synth]').click()
  await page.locator('.wb-synth-run-btn').click()
  await expect(page.locator('.wb-item-markdown')).toHaveCount(1)
  await page.locator('#wb-undo-btn').click()
  await expect(page.locator('.wb-item-markdown')).toHaveCount(0)
  finish()
  await expect(page.locator('.wb-item-markdown')).toContainText('AI RESULT')
  await expect.poll(() => JSON.stringify(boards.get('wb_1').state.items)).toContain('AI RESULT')
})

test('filling with AI asks before rewriting a note and a failure part-way stays undoable', async ({ page }) => {
  const { boards } = await openBoard(page, paperWithNote())
  await page.route('**/api/whiteboards/ai-auto-build', route => route.fulfill(sse([
    { type: 'command', command: { op: 'add_paper_note', doc_id: 'doc_1', title: 'AI title', content: 'AI content' } },
    { type: 'error', message: 'LLM failed' },
  ])))
  const card = page.locator('.wb-item[data-item-id="n1"]')
  await page.locator('#wb-ai-fill-btn').click()
  await page.locator('.custom-confirm-modal .cancel-btn').click()
  await expect(page.locator('.custom-confirm-modal')).toHaveCount(0)
  await expect(card).toContainText('MY OWN NOTE')

  await page.locator('#wb-ai-fill-btn').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(card).toContainText('AI content')
  await expect.poll(() => boards.get('wb_1').state.items.n1.content).toBe('AI content')
  await page.locator('#wb-undo-btn').click()
  await expect(card).toContainText('MY OWN NOTE')
})

test('typing right after a search jump keeps the cursor', async ({ page }) => {
  await openBoard(page, twoNotes())
  await page.locator('#wb-board-search-toggle').click()
  await page.locator('#wb-board-search-input').fill('one')
  await page.locator('.wb-search-result-row').first().click()
  await expect(page.locator('.is-search-flash')).toHaveCount(1)
  await note(page, 's1').evaluate(el => el.focus())
  await expect(page.locator('.is-search-flash')).toHaveCount(0, { timeout: 4000 })
  await expect(note(page, 's1')).toBeFocused()
})

test('Escape cancels renaming a board and a connector label', async ({ page }) => {
  const state = twoNotes()
  state.connectors.c1 = { id: 'c1', from: { targetType: 'item', targetId: 's1', anchor: 'auto' }, to: { targetType: 'item', targetId: 's2', anchor: 'auto' }, label: 'before', relationType: 'related', style: 'straight', strokeStyle: 'solid', arrow: 'end', color: 'accent' }
  const { boards, patches } = await openBoard(page, state)

  await page.locator('.wb-connector-label').dblclick()
  await page.locator('.wb-connector-label-input').fill('discarded')
  await page.keyboard.press('Escape')
  await expect(page.locator('.wb-connector-label')).toContainText('before')

  await page.locator('#wb-board-select-btn').click()
  await page.locator('.wb-board-option.active [data-act="rename"]').click()
  await page.locator('.wb-board-option-input').fill('discarded')
  await page.keyboard.press('Escape')
  await expect(page.locator('#wb-board-select-btn')).toContainText('Board A')
  await page.waitForTimeout(1500)
  expect(patches.filter(patch => patch.state)).toEqual([])
  expect(boards.get('wb_1').title).toBe('Board A')
})

test('redo brings a view bookmark back', async ({ page }) => {
  await openBoard(page, twoNotes())
  await page.locator('.wb-views-btn').click()
  await page.locator('.wb-views-add-btn').click()
  await expect(page.locator('.wb-views-jump-btn')).toHaveCount(1)
  await page.locator('#wb-undo-btn').click()
  await page.locator('#wb-redo-btn').click()
  await page.locator('.wb-views-btn').click()
  await expect(page.locator('.wb-views-jump-btn')).toHaveCount(1)
})

test('copying selected text elsewhere on the page wins over the selected card', async ({ page }) => {
  await openBoard(page, twoNotes())
  await page.locator('.wb-item[data-item-id="s1"]').click({ position: { x: 4, y: 4 } })
  const prevented = await page.evaluate(() => {
    const press = () => !document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true }))
    const cardOnly = press()
    const text = document.createElement('p')
    text.textContent = 'selected text'
    document.body.append(text)
    getSelection().selectAllChildren(text)
    return [cardOnly, press()]
  })
  expect(prevented).toEqual([true, false])
})

test('a PNG export draws the pages that are off screen', async ({ page }) => {
  const state = paperWithNote()
  state.items.p1.x = 3000
  state.groups.g1.x = 3000
  await openBoard(page, state)
  await expect(page.locator('.wb-item[data-item-id="p1"]')).not.toHaveClass(/has-rendered-pdf/)
  await page.locator('#wb-kebab-btn').click()
  await page.locator('#wb-export-btn').click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-export="png"]').click()])
  const bytes = await (await import('node:fs/promises')).readFile(await download.path())
  // The paper is the only pure white in the right half; its text is what was missing.
  const ink = await page.evaluate(async base64 => {
    const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob())
    const ctx = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')
    ctx.drawImage(image, 0, 0)
    const { data } = ctx.getImageData(0, 0, image.width, image.height)
    const box = { left: image.width, right: 0, top: image.height, bottom: 0 }
    const each = (left, right, top, bottom, visit) => { for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) visit(x, y, (y * image.width + x) * 4) }
    each(image.width >> 1, image.width, 0, image.height, (x, y, i) => {
      if (data[i] + data[i + 1] + data[i + 2] !== 765) return
      box.left = Math.min(box.left, x); box.right = Math.max(box.right, x); box.top = Math.min(box.top, y); box.bottom = Math.max(box.bottom, y)
    })
    let dark = 0
    each(box.left + 12, box.right - 12, box.top + 12, box.bottom - 12, (_x, _y, i) => { if (data[i] + data[i + 1] + data[i + 2] < 300) dark++ })
    return { dark, paperWidth: box.right - box.left }
  }, bytes.toString('base64'))
  expect(ink.paperWidth).toBeGreaterThan(100)
  expect(ink.dark).toBeGreaterThan(0)
})
