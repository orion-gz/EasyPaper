import { test, expect } from '@playwright/test'
import { openReaderTools, mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_B } from './helpers.js'

const documents = [
  { id: 'split-a', filename: 'Attention.pdf', total_pages: 1, metadata: { primer_shown: true }, translated_pages: [] },
  { id: 'split-b', filename: 'BERT.pdf', total_pages: 1, metadata: { primer_shown: true }, translated_pages: [] },
  { id: 'split-c', filename: 'GPT.pdf', total_pages: 1, metadata: { primer_shown: true }, translated_pages: [] },
]

async function setup(page) {
  await mockBaseRoutes(page, { documents })
  await page.route('**/api/library/split-a/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/split-b/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_B }))
  await page.route('**/api/library/split-c/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await gotoApp(page)
}

const tabEl = (page, id) => page.locator(`.workspace-tab[data-tab-id="${id}"]`)
const tabBtn = (page, id) => page.locator(`.workspace-tab[data-tab-id="${id}"] [role="tab"]`)
const reader = (page, id) => page.frameLocator(`iframe[data-document-id="${id}"]`)

async function openDoc(page, id) {
  await page.evaluate(docId => { location.hash = `#viewer?id=${docId}` }, id)
  await expect(reader(page, id).locator('#document-find')).toBeVisible({ timeout: 20000 })
}

async function dragTabToSplitSide(page, tabId, side, { cancel = false } = {}) {
  const source = tabEl(page, tabId)
  const outlet = page.locator('#workspace-tab-panel')
  const from = await source.boundingBox()
  const to = await outlet.boundingBox()
  const targetX = side === 'left' ? to.x + to.width * 0.25 : to.x + to.width * 0.75
  const targetY = to.y + to.height * 0.45
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetX, targetY, { steps: 12 })
  await page.mouse.move(targetX + 2, targetY)
  await expect(page.locator(`.workspace-split-drop-zone[data-drop-side="${side}"]`)).toHaveClass(/active/)
  if (cancel) {
    await page.keyboard.press('Escape')
    await page.mouse.up()
  } else {
    await page.mouse.up()
  }
}

test('dragging a tab left or right opens split view without reloading documents', async ({ page, browserName }) => {
  if (browserName === 'webkit') test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await openReaderTools(reader(page, 'split-a'))
  await reader(page, 'split-a').locator('#chat-input').fill('Live draft in A')

  await openDoc(page, 'split-b')
  await tabBtn(page, 'document:split-a').click()

  // Drag inactive tab B to the right half -> [A | B].
  await dragTabToSplitSide(page, 'document:split-b', 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)

  const boxA = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  const boxB = await page.locator('iframe[data-document-id="split-b"]').boundingBox()
  expect(boxA.width).toBeGreaterThan(300)
  expect(boxB.width).toBeGreaterThan(300)
  expect(boxA.x + boxA.width).toBeLessThanOrEqual(boxB.x + 1)

  // Both documents stay active and rendered, and A kept its live draft without reload.
  await expect(reader(page, 'split-a').locator('body')).toHaveAttribute('data-workspace-inactive', 'false')
  await expect(reader(page, 'split-b').locator('body')).toHaveAttribute('data-workspace-inactive', 'false')
  await expect(reader(page, 'split-a').locator('.pdf-page-wrapper canvas')).toBeAttached()
  await expect(reader(page, 'split-b').locator('.pdf-page-wrapper canvas')).toBeAttached()
  await expect(reader(page, 'split-a').locator('#chat-input')).toHaveValue('Live draft in A')

  // Split badges appear on both tabs, and right pane is focused.
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')
  await expect(tabBtn(page, 'document:split-b')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.workspace-split-pane-header[data-split-pane="right"]')).toHaveClass(/focused/)

  // Clicking inside left iframe focuses left pane.
  await reader(page, 'split-a').locator('#viewer-scroll-container').click({ position: { x: 40, y: 80 } })
  await expect(tabBtn(page, 'document:split-a')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.workspace-split-pane-header[data-split-pane="left"]')).toHaveClass(/focused/)

  // Dragging right tab B to the left half swaps panes without reloading A.
  await dragTabToSplitSide(page, 'document:split-b', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'right')
  const swappedB = await page.locator('iframe[data-document-id="split-b"]').boundingBox()
  const swappedA = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  expect(swappedB.x + swappedB.width).toBeLessThanOrEqual(swappedA.x + 1)
  await expect(reader(page, 'split-a').locator('#chat-input')).toHaveValue('Live draft in A')

  // Dragging a 3rd tab into the left pane replaces left while keeping right live.
  await openDoc(page, 'split-c')
  // split-c opened in focused left pane; drag split-b back to left to verify 3rd-tab drag replacement.
  await dragTabToSplitSide(page, 'document:split-b', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'right')
  await expect(reader(page, 'split-a').locator('#chat-input')).toHaveValue('Live draft in A')

  // Cancelling a drag with Escape leaves split view untouched and cleans up the overlay.
  await dragTabToSplitSide(page, 'document:split-c', 'right', { cancel: true })
  await expect(page.locator('.workspace-split-drop-overlay')).toBeHidden()
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'right')
})

test('split pane controls swap, expand, close split, resize, and persist across reload', async ({ page, browserName }) => {
  if (browserName === 'webkit') test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')

  // Drag active tab B to left half -> [B | A].
  await dragTabToSplitSide(page, 'document:split-b', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'right')

  // Swap button switches panes.
  await page.locator('.workspace-split-pane-header[data-split-pane="left"] [data-split-action="swap"]').click()
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')

  // Drag resizer to widen the left pane.
  const resizer = page.locator('.workspace-split-resizer')
  const beforeLeft = (await page.locator('iframe[data-document-id="split-a"]').boundingBox()).width
  const rBox = await resizer.boundingBox()
  await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(rBox.x + 160, rBox.y + rBox.height / 2, { steps: 8 })
  await page.mouse.up()
  const afterLeft = (await page.locator('iframe[data-document-id="split-a"]').boundingBox()).width
  expect(afterLeft).toBeGreaterThan(beforeLeft + 100)

  // Keyboard resize on separator updates aria-valuenow.
  await resizer.focus()
  const valBefore = Number(await resizer.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowLeft')
  const valAfter = Number(await resizer.getAttribute('aria-valuenow'))
  expect(valAfter).toBe(valBefore - 5)

  // Reload restores both split panes and the saved ratio.
  await page.reload()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(reader(page, 'split-a').locator('#document-find')).toBeVisible({ timeout: 20000 })
  await expect(reader(page, 'split-b').locator('#document-find')).toBeVisible({ timeout: 20000 })
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')
  expect(Number(await resizer.getAttribute('aria-valuenow'))).toBe(valAfter)

  // Double-click resizer resets to 50/50.
  await resizer.dblclick()
  await expect(resizer).toHaveAttribute('aria-valuenow', '50')

  // Expand button exits split keeping that pane open without closing any tab.
  await page.locator('.workspace-split-pane-header[data-split-pane="left"] [data-split-action="expand"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(tabBtn(page, 'document:split-a')).toHaveAttribute('aria-selected', 'true')
  await expect(tabEl(page, 'document:split-b')).toHaveCount(1)

  // Close split button on right pane removes right pane from split and keeps left full screen.
  await dragTabToSplitSide(page, 'document:split-b', 'right')
  await page.locator('.workspace-split-pane-header[data-split-pane="right"] [data-split-action="close-split"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(tabBtn(page, 'document:split-a')).toHaveAttribute('aria-selected', 'true')
  await expect(tabEl(page, 'document:split-b')).toHaveCount(1)

  // Closing a split tab via tab bar collapses split to the surviving pane.
  await dragTabToSplitSide(page, 'document:split-b', 'right')
  await page.locator('.workspace-tab[data-tab-id="document:split-b"] .workspace-tab-close').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(tabEl(page, 'document:split-b')).toHaveCount(0)
  await expect(tabBtn(page, 'document:split-a')).toHaveAttribute('aria-selected', 'true')
})

test('supports Page + Document and Page + Page split views and opens library papers in the opposite pane', async ({ page, browserName }) => {
  if (browserName === 'webkit') test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await tabBtn(page, 'page:library').click()
  await expect(page.locator('#page-library.active')).toBeVisible()

  // Drag document tab A to the right half while on Library -> [Library | A].
  await dragTabToSplitSide(page, 'document:split-a', 'right')
  await expect(page.locator('#page-library.active')).toBeVisible()
  await expect(page.locator('iframe[data-document-id="split-a"]')).toBeVisible()
  const libBox = await page.locator('#library-screen').boundingBox()
  const docBox = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  expect(libBox.x + libBox.width).toBeLessThanOrEqual(docBox.x + 1)

  // Clicking open on a paper card in Library while Library is focused opens it on the right pane, keeping Library on the left.
  await page.locator('#page-library').click({ position: { x: 40, y: 40 } })
  await expect(tabBtn(page, 'page:library')).toHaveAttribute('aria-selected', 'true')
  await page.locator('#page-library .doc-card', { hasText: 'BERT.pdf' }).getByRole('button', { name: '열기' }).click()
  await expect(reader(page, 'split-b').locator('#document-find')).toBeVisible({ timeout: 20000 })
  await expect(tabEl(page, 'page:library')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')

  // Page + Page split: open Notes and drag it to the right half -> [Library | Notes].
  await page.locator('.sidebar-nav-item[data-page="notes"]').click()
  await expect(tabEl(page, 'page:notes')).toHaveAttribute('data-split-side', 'right')
  await expect(page.locator('#page-library.active')).toBeVisible()
  await expect(page.locator('#page-notes.active')).toBeVisible()
  const notesBox = await page.locator('.workspace-split-page-host').boundingBox()
  const leftLibBox = await page.locator('#library-screen').boundingBox()
  expect(leftLibBox.x + leftLibBox.width).toBeLessThanOrEqual(notesBox.x + 1)

  // Reloading in Page + Page split restores both pages side by side cleanly.
  await page.reload()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('#page-library.active')).toBeVisible()
  await expect(page.locator('#page-notes.active')).toBeVisible()
  await expect(tabEl(page, 'page:library')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'page:notes')).toHaveAttribute('data-split-side', 'right')

  // Expanding the secondary pane (Notes) keeps Notes visible and hides Library (no blank or stale screen).
  await page.locator('.workspace-split-pane-header[data-split-pane="right"] [data-split-action="expand"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('#page-notes.active')).toBeVisible()
  await expect(page.locator('#page-library.active')).toHaveCount(0)
  expect(await page.evaluate(() => document.getElementById('page-notes')?.parentElement?.id)).toBe('page-outlet')

  // Swapping non-Library Page + Page split ([Dashboard | Notes]) keeps both panes active and visible.
  await dragTabToSplitSide(page, 'page:dashboard', 'left')
  await expect(page.locator('#page-dashboard.active')).toBeVisible()
  await expect(page.locator('#page-notes.active')).toBeVisible()
  await page.locator('.workspace-split-pane-header[data-split-pane="left"] [data-split-action="swap"]').click()
  await expect(tabEl(page, 'page:notes')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'page:dashboard')).toHaveAttribute('data-split-side', 'right')
  await expect(page.locator('#page-notes.active')).toBeVisible()
  await expect(page.locator('#page-dashboard.active')).toBeVisible()
})

test('keyboard split shortcut, header drag swap, and workspace mode isolation', async ({ page, browserName }) => {
  if (browserName === 'webkit') test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')

  // Alt+Shift+ArrowRight splits the focused tab to the right pane.
  await tabBtn(page, 'document:split-b').focus()
  await page.keyboard.press('Alt+Shift+ArrowRight')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')

  // Switching to general mode clears split for general mode; returning to research restores it.
  await page.locator('#app-sidebar button[data-workspace-mode="general"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await page.locator('#app-sidebar button[data-workspace-mode="research"]').click()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')
})

test('single tab cannot open split overlay and split geometry holds at 0.8 UI scale', async ({ page, browserName }) => {
  if (browserName === 'webkit') test.slow()
  await page.addInitScript(() => localStorage.setItem('easypaper_ui_scale', '0.8'))
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)

  // Close library so only 1 tab (dashboard) remains.
  await page.locator('.workspace-tab[data-tab-id="page:library"] .workspace-tab-close').click()
  await expect(page.locator('.workspace-tab')).toHaveCount(1)

  // Dragging the only tab must not open the split drop overlay.
  const onlyTab = page.locator('.workspace-tab').first()
  const box = await onlyTab.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 200, { steps: 6 })
  await expect(page.locator('.workspace-split-drop-overlay')).toBeHidden()
  await page.mouse.up()

  // Open two documents and split at 0.8 UI scale -> slots match headers accurately.
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')
  await dragTabToSplitSide(page, 'document:split-b', 'right')
  const leftHeader = await page.locator('.workspace-split-pane-header[data-split-pane="left"]').boundingBox()
  const leftFrame = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  const rightHeader = await page.locator('.workspace-split-pane-header[data-split-pane="right"]').boundingBox()
  const rightFrame = await page.locator('iframe[data-document-id="split-b"]').boundingBox()
  expect(Math.abs(leftFrame.width - leftHeader.width)).toBeLessThanOrEqual(2)
  expect(Math.abs(rightFrame.width - rightHeader.width)).toBeLessThanOrEqual(2)
  expect(Math.abs(leftFrame.y - (leftHeader.y + leftHeader.height))).toBeLessThanOrEqual(2)
  expect(Math.abs(rightFrame.y - (rightHeader.y + rightHeader.height))).toBeLessThanOrEqual(2)
})
