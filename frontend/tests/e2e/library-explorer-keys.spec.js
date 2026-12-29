import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

const folder = (id, extra = {}) => ({
  id, parent_id: null, name: `Folder ${id}`, color: '#8b5cf6', sort_order: 0,
  created_at: '2026-08-01T00:00:00Z', updated_at: '2026-08-02T00:00:00Z', ...extra,
})
const paper = (id, extra = {}) => ({
  id, filename: `${id}.pdf`, total_pages: 3, created_at: '2026-08-11T00:00:00Z', translated_pages: [1],
  metadata: { title: `Title ${id}`, primer_shown: true }, ...extra,
})
const card = (page, id) => page.locator(`.library-folder-card[data-folder-id="${id}"], .doc-card[data-id="${id}"]`)
const nameInput = page => page.locator('.folder-name-input')

async function openLibrary(page, { folders = [], documents = [], platform = 'Win32' } = {}) {
  await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { get: () => value }), platform)
  await mockBaseRoutes(page, { documents, folders })
  const calls = []
  await page.route('**/api/library/folders{,/**}', route => {
    const request = route.request()
    const method = request.method()
    if (method === 'GET') return route.fulfill({ json: { folders } })
    const id = new URL(request.url()).pathname.split('/')[4]
    const body = method === 'DELETE' ? null : request.postDataJSON()
    calls.push({ method, id, body })
    if (method === 'POST') {
      const created = folder(`new-${folders.length}`, body)
      folders.push(created)
      return route.fulfill({ json: created })
    }
    const index = folders.findIndex(item => item.id === id)
    if (method === 'PATCH') Object.assign(folders[index], body)
    else folders.splice(index, 1)
    return route.fulfill({ json: { ok: true } })
  })
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await expect(page.locator('.library-folder-card, .doc-card, .lib-empty').first()).toBeVisible()
  return calls
}

async function addFolder(page) {
  await page.locator('#lib-upload-btn').click()
  await page.locator('#lib-add-folder-btn').click()
}

test('a new folder appears without a dialog and is named in place', async ({ page }) => {
  const calls = await openLibrary(page, { folders: [folder('f1', { name: '새 폴더' })], documents: [paper('d1')] })
  await addFolder(page)
  await expect(nameInput(page)).toBeFocused()
  await expect(nameInput(page)).toHaveValue('새 폴더 (2)')
  await expect(page.locator('.custom-confirm-modal')).toHaveCount(0)
  // The default name is selected, so typing replaces it.
  await page.keyboard.type('Reading')
  await page.keyboard.press('Enter')
  await expect(card(page, 'new-1').locator('.folder-card-name')).toHaveText('Reading')
  await expect(card(page, 'new-1')).toBeFocused()
  expect(calls).toEqual([
    { method: 'POST', id: undefined, body: { name: '새 폴더 (2)', parent_id: null, color: '#6b7280' } },
    { method: 'PATCH', id: 'new-1', body: { name: 'Reading' } },
  ])
})

test('the menu of an empty area creates a folder in place', async ({ page }) => {
  await openLibrary(page, { folders: [folder('f1')] })
  await page.locator('#library-grid').click({ button: 'right', position: { x: 500, y: 300 } })
  await page.locator('.library-context-menu [data-action="add-folder"]').click()
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await card(page, 'f1').click({ button: 'right' })
  await page.locator('.library-context-menu [data-action="rename-folder"]').click()
  await expect(nameInput(page)).toHaveValue('Folder f1')
})

test('Ctrl+Shift+N creates a folder', async ({ page }) => {
  await openLibrary(page, { documents: [paper('d1')] })
  await page.keyboard.press('Control+Shift+N')
  await expect(nameInput(page)).toBeFocused()
})

test('Escape keeps the default name, a click elsewhere saves the typed one', async ({ page }) => {
  const calls = await openLibrary(page, { documents: [paper('d1')] })
  await addFolder(page)
  await page.keyboard.type('Dropped')
  await page.keyboard.press('Escape')
  await expect(card(page, 'new-0').locator('.folder-card-name')).toHaveText('새 폴더')
  await expect(card(page, 'new-0')).toBeFocused()
  expect(calls.map(call => call.method)).toEqual(['POST'])

  await page.keyboard.press('F2')
  await page.keyboard.type('Kept')
  await page.locator('.library-folder-header').click({ position: { x: 400, y: 5 } })
  await expect(card(page, 'new-0').locator('.folder-card-name')).toHaveText('Kept')
  await expect.poll(() => calls.at(-1)).toEqual({ method: 'PATCH', id: 'new-0', body: { name: 'Kept' } })
})

test('saving one name does not interrupt the rename of the next folder', async ({ page }) => {
  await openLibrary(page, { folders: [folder('f1'), folder('f2')] })
  let release
  await page.route('**/api/library/folders/f1', async route => {
    await new Promise(resolve => { release = resolve })
    return route.fallback()
  })
  await card(page, 'f1').focus()
  await page.keyboard.press('F2')
  await page.keyboard.type('One')
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('F2')
  await page.keyboard.type('Tw')
  await expect.poll(() => typeof release).toBe('function')
  const saved = page.waitForResponse('**/api/library/folders/f1')
  release()
  await saved
  await page.keyboard.type('o')
  await page.keyboard.press('Enter')
  await expect(card(page, 'f1').locator('.folder-card-name')).toHaveText('One')
  await expect(card(page, 'f2').locator('.folder-card-name')).toHaveText('Two')
  // Undo still knows the previous name.
  await page.keyboard.press('Control+z')
  await expect(card(page, 'f2').locator('.folder-card-name')).toHaveText('Folder f2')
})

test('Enter that completes a Korean syllable does not end the rename', async ({ page }) => {
  await openLibrary(page, { folders: [folder('f1')] })
  await card(page, 'f1').focus()
  await page.keyboard.press('F2')
  await nameInput(page).dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
  await expect(nameInput(page)).toBeFocused()
})

test('a folder created while a filter hides folders is shown', async ({ page }) => {
  await openLibrary(page, { documents: [paper('d1')] })
  await page.locator('.lib-status-tab[data-status="unread"]').click()
  await addFolder(page)
  await expect(nameInput(page)).toBeFocused()
  await expect(page.locator('.lib-status-tab[data-status="all"]')).toHaveClass(/active/)
})

test('Explorer keys open, step back, go up and forward through folders', async ({ page }) => {
  const calls = await openLibrary(page, { folders: [folder('f1'), folder('f2', { parent_id: 'f1' })], documents: [paper('d1')] })
  await page.keyboard.press('ArrowDown')
  await expect(card(page, 'f1')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(card(page, 'f2')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Enter')
  await expect(page.locator('.library-breadcrumb [aria-current]')).toHaveText('Folder f2')

  await page.keyboard.press('Backspace')
  await expect(card(page, 'f2')).toBeFocused()
  await page.keyboard.press('Alt+ArrowRight')
  await expect(page.locator('.library-breadcrumb [aria-current]')).toHaveText('Folder f2')
  await page.keyboard.press('Alt+ArrowUp')
  await expect(card(page, 'f2')).toBeFocused()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(card(page, 'f1')).toBeFocused()
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(card(page, 'f2')).toBeVisible()
  expect(calls).toEqual([])
})

test('Backspace neither deletes nor leaves the library', async ({ page }) => {
  await openLibrary(page, { folders: [folder('f1')], documents: [paper('d1')] })
  await card(page, 'f1').focus()
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  await expect(page.locator('.custom-confirm-modal')).toHaveCount(0)
  await expect(card(page, 'f1')).toBeVisible()
  expect(new URL(page.url()).hash).toBe('#library')
})

test('Delete asks first and moves the focus to the next item', async ({ page }) => {
  const calls = await openLibrary(page, { folders: [folder('f1'), folder('f2')], documents: [paper('d1')] })
  await card(page, 'f1').focus()
  await page.keyboard.press('Delete')
  await page.locator('.custom-confirm-btn.confirm-btn').click()
  await expect(card(page, 'f1')).toHaveCount(0)
  await expect(card(page, 'f2')).toBeFocused()
  expect(calls).toEqual([{ method: 'DELETE', id: 'f1', body: null }])
})

test('Alt+Enter shows the info of a folder and of a document', async ({ page }) => {
  await openLibrary(page, {
    folders: [folder('f1'), folder('f2', { parent_id: 'f1' })],
    documents: [paper('d1'), paper('d2', { folder_id: 'f2' })],
  })
  await card(page, 'f1').focus()
  await page.keyboard.press('Alt+Enter')
  const info = page.locator('.folder-info-dialog')
  await expect(info).toContainText('전체 논문')
  await expect(info).toContainText('문서 1개 · 하위 폴더 1개')
  await page.keyboard.press('Delete') // the dialog keeps the keys to itself
  await expect(page.locator('.custom-confirm-modal-wrapper')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(info).toHaveCount(0)
  await expect(card(page, 'f1')).toBeFocused()

  await page.keyboard.press('End')
  await expect(card(page, 'd1')).toBeFocused()
  await page.keyboard.press('Alt+Enter')
  await expect(page.locator('#lib-detail-panel')).toHaveClass(/open/)
  await page.keyboard.press('Alt+Enter')
  await expect(page.locator('#lib-detail-panel')).not.toHaveClass(/open/)
})

test('F2 edits a document title and Space previews the document', async ({ page }) => {
  await openLibrary(page, { documents: [paper('d1')] })
  await card(page, 'd1').focus()
  await page.keyboard.press('F2')
  const title = card(page, 'd1').locator('.doc-card-title input')
  await expect(title).toBeFocused()
  await expect(title).toHaveValue('Title d1')
  await page.keyboard.press('Escape')
  await expect(card(page, 'd1')).toBeFocused()
  await page.keyboard.press('Space')
  await expect(page.locator('#doc-preview-overlay')).toBeVisible()
  await page.keyboard.press('Space')
  await expect(page.locator('#doc-preview-overlay')).toBeHidden()
})

test('Ctrl+click selects without opening, Ctrl+A selects every document', async ({ page }) => {
  await openLibrary(page, { folders: [folder('f1')], documents: [paper('d1'), paper('d2')] })
  await card(page, 'f1').click({ modifiers: ['Control'], position: { x: 60, y: 20 } })
  await expect(card(page, 'f1')).toBeFocused()
  await card(page, 'd1').locator('.doc-card-title').click({ modifiers: ['Control'] })
  await expect(page.locator('.doc-card-selected')).toHaveCount(1)
  await expect(page.locator('#lib-detail-panel')).not.toHaveClass(/open/)
  await page.keyboard.press('Control+a')
  await expect(page.locator('.doc-card-selected')).toHaveCount(2)
  await page.keyboard.press('Escape')
  await expect(page.locator('.doc-card-selected')).toHaveCount(0)
})

test('typing in the search box and focused buttons keep their own keys', async ({ page }) => {
  await openLibrary(page, { folders: [folder('f1')], documents: [paper('d1')] })
  await page.locator('#library-search-input').fill('ab')
  await page.keyboard.press('Backspace')
  await expect(page.locator('#library-search-input')).toHaveValue('a')
  await page.locator('#library-search-input').fill('')
  await card(page, 'd1').locator('.doc-card-check-btn').focus()
  await page.keyboard.press('Enter')
  await expect(page.locator('.doc-card-selected')).toHaveCount(1)
})

test('Finder keys rename, open, go up and delete on macOS', async ({ page }) => {
  const calls = await openLibrary(page, { folders: [folder('f1')], documents: [paper('d1')], platform: 'MacIntel' })
  await card(page, 'f1').focus()
  await page.keyboard.press('Enter')
  await expect(nameInput(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+ArrowDown')
  await expect(page.locator('.library-breadcrumb [aria-current]')).toHaveText('Folder f1')
  await page.keyboard.press('Meta+ArrowUp')
  await expect(card(page, 'f1')).toBeFocused()
  await page.keyboard.press('Meta+i')
  await expect(page.locator('.folder-info-dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Meta+Backspace')
  await page.locator('.custom-confirm-btn.confirm-btn').click()
  await expect(card(page, 'f1')).toHaveCount(0)
  expect(calls.map(call => call.method)).toEqual(['DELETE'])
  await expect(page.locator('#tab-shortcuts kbd', { hasText: 'Cmd+↑' })).toHaveCount(1)
})
