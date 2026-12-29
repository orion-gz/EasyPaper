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
const tabGroup = (page, side) => page.locator(`.workspace-tab-group[data-split-group="${side}"]`)
const reader = (page, id) => page.frameLocator(`iframe[data-document-id="${id}"]`)

async function openDoc(page, id) {
  await page.evaluate(docId => { location.hash = `#viewer?id=${docId}` }, id)
  await expect(reader(page, id).locator('#document-find')).toBeVisible({ timeout: 20000 })
}

// Tabs are drawn anew when a document's status changes, and one replaced at that moment has no box.
async function boxOf(locator) {
  let box = null
  await expect.poll(async () => (box = await locator.boundingBox())).not.toBeNull()
  return box
}

async function dragTabToSplitSide(page, tabId, side, { cancel = false } = {}) {
  const source = tabEl(page, tabId)
  const outlet = page.locator('#workspace-tab-panel')
  const from = await boxOf(source)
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

async function dragTabToGroup(page, tabId, side) {
  const source = tabEl(page, tabId)
  const targetList = tabGroup(page, side).locator('.workspace-tab-strip')
  const from = await boxOf(source)
  const to = await targetList.boundingBox()
  const targetX = to.x + Math.max(12, to.width - 24)
  const targetY = to.y + to.height / 2
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetX, targetY, { steps: 10 })
  await page.mouse.move(targetX + 2, targetY)
  await page.mouse.up()
}

test('dragging a tab left or right splits the top tab bar without extra topbar or reloading documents', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await openReaderTools(reader(page, 'split-a'))
  // A marker on the frame window proves A is never reloaded.
  await reader(page, 'split-a').locator('body').evaluate(() => { window.__liveMarker = 'A' })

  await openDoc(page, 'split-b')
  await tabBtn(page, 'document:split-a').click()

  // Drag inactive tab B to the right half -> [Dashboard, Library, A | B].
  await dragTabToSplitSide(page, 'document:split-b', 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('.workspace-tab-groups')).toHaveClass(/is-split/)
  await expect(page.locator('.workspace-split-pane-header')).toHaveCount(0)

  const panelBox = await page.locator('#workspace-tab-panel').boundingBox()
  const boxA = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  const boxB = await page.locator('iframe[data-document-id="split-b"]').boundingBox()
  const tabDividerBox = await page.locator('.workspace-tab-split-divider').boundingBox()
  const paneResizerBox = await page.locator('.workspace-split-resizer').boundingBox()
  expect(boxA.width).toBeGreaterThan(300)
  expect(boxB.width).toBeGreaterThan(300)
  expect(boxA.x + boxA.width).toBeLessThanOrEqual(boxB.x + 1)
  // Zero extra pane header bar: content starts flush with the workspace panel top.
  expect(Math.abs(boxA.y - panelBox.y)).toBeLessThanOrEqual(2)
  expect(Math.abs(boxB.y - panelBox.y)).toBeLessThanOrEqual(2)
  // Top tab bar divider aligns cleanly with the pane resizer (both expanded and collapsed sidebar).
  expect(Math.abs(tabDividerBox.x - paneResizerBox.x)).toBeLessThanOrEqual(2)
  await page.keyboard.press('Control+b')
  await expect(page.locator('body')).toHaveClass(/sidebar-collapsed/)
  const collapsedTabDivider = await page.locator('.workspace-tab-split-divider').boundingBox()
  const collapsedResizer = await page.locator('.workspace-split-resizer').boundingBox()
  expect(Math.abs(collapsedTabDivider.x - collapsedResizer.x)).toBeLessThanOrEqual(2)
  await page.keyboard.press('Control+b')
  await expect(page.locator('body')).not.toHaveClass(/sidebar-collapsed/)

  // Both documents stay active and rendered, and A kept its live draft without reload.
  await expect(reader(page, 'split-a').locator('body')).toHaveAttribute('data-workspace-inactive', 'false')
  await expect(reader(page, 'split-b').locator('body')).toHaveAttribute('data-workspace-inactive', 'false')
  await expect(reader(page, 'split-a').locator('.pdf-page-wrapper canvas')).toBeAttached()
  await expect(reader(page, 'split-b').locator('.pdf-page-wrapper canvas')).toBeAttached()
  expect(await reader(page, 'split-a').locator('body').evaluate(() => window.__liveMarker)).toBe('A')

  // Tabs are physically split into left and right tab groups, with right group focused.
  await expect(tabGroup(page, 'left').locator('.workspace-tab[data-tab-id="document:split-a"]')).toHaveCount(1)
  await expect(tabGroup(page, 'right').locator('.workspace-tab[data-tab-id="document:split-b"]')).toHaveCount(1)
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')
  await expect(tabBtn(page, 'document:split-b')).toHaveAttribute('aria-selected', 'true')
  await expect(tabGroup(page, 'right')).toHaveClass(/focused/)

  // Clicking inside left iframe focuses left tab group.
  await reader(page, 'split-a').locator('#viewer-scroll-container').click({ position: { x: 40, y: 80 } })
  await expect(tabBtn(page, 'document:split-a')).toHaveAttribute('aria-selected', 'true')
  await expect(tabGroup(page, 'left')).toHaveClass(/focused/)

  // Dragging sole right tab B to the left half swaps tab groups without reloading A.
  await dragTabToSplitSide(page, 'document:split-b', 'left')
  await expect(tabGroup(page, 'left').locator('.workspace-tab[data-tab-id="document:split-b"]')).toHaveCount(1)
  await expect(tabGroup(page, 'right').locator('.workspace-tab[data-tab-id="document:split-a"]')).toHaveCount(1)
  const swappedB = await page.locator('iframe[data-document-id="split-b"]').boundingBox()
  const swappedA = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  expect(swappedB.x + swappedB.width).toBeLessThanOrEqual(swappedA.x + 1)
  expect(await reader(page, 'split-a').locator('body').evaluate(() => window.__liveMarker)).toBe('A')

  // Opening a 3rd tab adds it to the focused left group; dragging it across the top tab bar moves it to the right group.
  await openDoc(page, 'split-c')
  await expect(tabGroup(page, 'left').locator('.workspace-tab[data-tab-id="document:split-c"]')).toHaveCount(1)
  await dragTabToGroup(page, 'document:split-c', 'right')
  await expect(tabGroup(page, 'right').locator('.workspace-tab[data-tab-id="document:split-c"]')).toHaveCount(1)
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-c')).toHaveAttribute('data-split-side', 'right')

  // Clicking tab A in the right group brings back A with its live draft intact.
  await tabBtn(page, 'document:split-a').click()
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'right')
  expect(await reader(page, 'split-a').locator('body').evaluate(() => window.__liveMarker)).toBe('A')

  // Cancelling a drag with Escape leaves split view untouched and cleans up the overlay.
  await dragTabToSplitSide(page, 'document:split-c', 'left', { cancel: true })
  await expect(page.locator('.workspace-split-drop-overlay')).toBeHidden()
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'right')

  // Dragging the last remaining tab out of the left tab bar collapses split cleanly into single mode.
  await dragTabToGroup(page, 'document:split-b', 'right')
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(tabGroup(page, 'right')).toBeHidden()
  await expect(tabBtn(page, 'document:split-b')).toHaveAttribute('aria-selected', 'true')
})

test('split tab group controls swap, expand, close tab, resize, and persist across reload', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')

  // Drag active tab B to left half -> [B | Dashboard, Library, A].
  await dragTabToSplitSide(page, 'document:split-b', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'right')

  // Swap button in the left tab group switches both tab groups.
  await tabGroup(page, 'left').locator('[data-split-action="swap"]').click()
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')

  // Drag resizer to widen the left pane and verify top tab divider stays aligned.
  const resizer = page.locator('.workspace-split-resizer')
  const beforeLeft = (await page.locator('iframe[data-document-id="split-a"]').boundingBox()).width
  const rBox = await resizer.boundingBox()
  await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(rBox.x + 160, rBox.y + rBox.height / 2, { steps: 8 })
  await page.mouse.up()
  const afterLeft = (await page.locator('iframe[data-document-id="split-a"]').boundingBox()).width
  expect(afterLeft).toBeGreaterThan(beforeLeft + 100)
  const alignedTabDiv = await page.locator('.workspace-tab-split-divider').boundingBox()
  const alignedResizer = await resizer.boundingBox()
  expect(Math.abs(alignedTabDiv.x - alignedResizer.x)).toBeLessThanOrEqual(2)

  // Dragging the top tab bar divider itself also resizes both tab bar and panes.
  await page.mouse.move(alignedTabDiv.x + alignedTabDiv.width / 2, alignedTabDiv.y + alignedTabDiv.height / 2)
  await page.mouse.down()
  await page.mouse.move(alignedTabDiv.x - 60, alignedTabDiv.y + alignedTabDiv.height / 2, { steps: 6 })
  await page.mouse.up()
  const afterTabDividerDrag = (await page.locator('iframe[data-document-id="split-a"]').boundingBox()).width
  expect(afterTabDividerDrag).toBeLessThan(afterLeft - 30)

  // Keyboard resize on separator updates aria-valuenow.
  await resizer.focus()
  const valBefore = Number(await resizer.getAttribute('aria-valuenow'))
  await page.keyboard.press('ArrowLeft')
  const valAfter = Number(await resizer.getAttribute('aria-valuenow'))
  expect(valAfter).toBe(valBefore - 5)

  // Reload restores both split tab groups and the saved ratio.
  await page.reload()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(reader(page, 'split-a').locator('#document-find')).toBeVisible({ timeout: 20000 })
  await expect(reader(page, 'split-b').locator('#document-find')).toBeVisible({ timeout: 20000 })
  await expect(tabGroup(page, 'left').locator('.workspace-tab[data-tab-id="document:split-a"]')).toHaveCount(1)
  await expect(tabGroup(page, 'right').locator('.workspace-tab[data-tab-id="document:split-b"]')).toHaveCount(1)
  await expect(tabEl(page, 'document:split-a')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')
  expect(Number(await resizer.getAttribute('aria-valuenow'))).toBe(valAfter)

  // Double-click resizer resets to 50/50.
  await resizer.dblclick()
  await expect(resizer).toHaveAttribute('aria-valuenow', '50')

  // Closing a tab in a multi-tab group keeps split open on the adjacent tab in that group.
  await page.locator('.workspace-tab[data-tab-id="document:split-a"] .workspace-tab-close').click()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(tabEl(page, 'document:split-a')).toHaveCount(0)
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')

  // Expand button in the right tab group exits split keeping that tab active without closing tabs.
  await tabGroup(page, 'right').locator('[data-split-action="expand"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(tabBtn(page, 'document:split-b')).toHaveAttribute('aria-selected', 'true')
  await expect(tabEl(page, 'page:library')).toHaveCount(1)

  // Closing the sole tab in a split group collapses split to the surviving pane.
  await dragTabToSplitSide(page, 'document:split-b', 'right')
  await page.locator('.workspace-tab[data-tab-id="document:split-b"] .workspace-tab-close').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(tabEl(page, 'document:split-b')).toHaveCount(0)
})

test('supports Page + Document and Page + Page split views and opens library papers in the opposite pane', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await tabBtn(page, 'page:library').click()
  await expect(page.locator('#page-library.active')).toBeVisible()

  // Drag document tab A to the right half while on Library -> [Dashboard, Library | A].
  await dragTabToSplitSide(page, 'document:split-a', 'right')
  await expect(page.locator('#page-library.active')).toBeVisible()
  await expect(page.locator('iframe[data-document-id="split-a"]')).toBeVisible()
  const libBox = await page.locator('#library-screen').boundingBox()
  const docBox = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  expect(libBox.x + libBox.width).toBeLessThanOrEqual(docBox.x + 1)

  // Clicking open on a paper card in Library while Library is focused opens it in the right tab group, keeping Library on the left.
  await page.locator('#page-library').click({ position: { x: 40, y: 40 } })
  await expect(tabBtn(page, 'page:library')).toHaveAttribute('aria-selected', 'true')
  await page.locator('#page-library .doc-card', { hasText: 'BERT.pdf' }).getByRole('button', { name: '열기' }).click()
  await expect(reader(page, 'split-b').locator('#document-find')).toBeVisible({ timeout: 20000 })
  await expect(tabEl(page, 'page:library')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'document:split-b')).toHaveAttribute('data-split-side', 'right')
  await expect(tabGroup(page, 'right').locator('.workspace-tab[data-tab-id="document:split-b"]')).toHaveCount(1)

  // Page + Page split: open Notes in the focused right group -> [Library | Notes].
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

  // Expanding the right tab group (Notes) keeps Notes visible and hides Library (no blank or stale screen).
  await tabGroup(page, 'right').locator('[data-split-action="expand"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('#page-notes.active')).toBeVisible()
  await expect(page.locator('#page-library.active')).toHaveCount(0)
  expect(await page.evaluate(() => document.getElementById('page-notes')?.parentElement?.id)).toBe('page-outlet')

  // Swapping non-Library Page + Page split ([Dashboard | Notes]) keeps both panes active and visible.
  await dragTabToSplitSide(page, 'page:dashboard', 'left')
  await expect(page.locator('#page-dashboard.active')).toBeVisible()
  await expect(page.locator('#page-notes.active')).toBeVisible()
  await tabGroup(page, 'left').locator('[data-split-action="swap"]').click()
  await expect(tabEl(page, 'page:notes')).toHaveAttribute('data-split-side', 'left')
  await expect(tabEl(page, 'page:dashboard')).toHaveAttribute('data-split-side', 'right')
  await expect(page.locator('#page-notes.active')).toBeVisible()
  await expect(page.locator('#page-dashboard.active')).toBeVisible()
})

test('keyboard split shortcut and workspace mode isolation', async ({ page, browserName }) => {
  if (browserName === 'webkit') test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page)
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')

  // Alt+Shift+ArrowRight splits the focused tab to the right tab group.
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

test('single tab cannot open split overlay and split tab bar geometry holds at 0.8 UI scale', async ({ page, browserName }) => {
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

  // Open two documents and split at 0.8 UI scale -> tab groups align with content frames cleanly.
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')
  await dragTabToSplitSide(page, 'document:split-b', 'right')
  const leftGroupBox = await tabGroup(page, 'left').boundingBox()
  const rightGroupBox = await tabGroup(page, 'right').boundingBox()
  const leftFrame = await page.locator('iframe[data-document-id="split-a"]').boundingBox()
  const rightFrame = await page.locator('iframe[data-document-id="split-b"]').boundingBox()
  const panelBox = await page.locator('#workspace-tab-panel').boundingBox()
  // The back/forward buttons take the left end of the top bar, so the left tab group is that much narrower than its pane.
  const historyNavBox = await page.locator('.workspace-history-nav').boundingBox()
  expect(Math.abs(leftFrame.width - leftGroupBox.width - historyNavBox.width)).toBeLessThanOrEqual(2)
  // The right group starts at its pane and ends where the topbar actions (AI button) begin.
  const actionsBox = await page.locator('.workspace-topnav-actions').boundingBox()
  expect(Math.abs(rightFrame.x - rightGroupBox.x)).toBeLessThanOrEqual(2)
  expect(Math.abs(rightGroupBox.x + rightGroupBox.width - actionsBox.x)).toBeLessThanOrEqual(2)
  expect(Math.abs(leftFrame.y - panelBox.y)).toBeLessThanOrEqual(2)
  expect(Math.abs(rightFrame.y - panelBox.y)).toBeLessThanOrEqual(2)
})
