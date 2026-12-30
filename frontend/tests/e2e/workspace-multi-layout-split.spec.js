import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_B } from './helpers.js'

const documents = [
  { id: 'split-a', filename: 'EEGNet.pdf', total_pages: 1, metadata: { primer_shown: true, title: 'EEGNet: A Compact Convolutional Neural Network' }, translated_pages: [] },
  { id: 'split-b', filename: 'BERT.pdf', total_pages: 1, metadata: { primer_shown: true, title: 'BERT: Pre-training of Deep Bidirectional Transformers' }, translated_pages: [] },
  { id: 'split-c', filename: 'GPT.pdf', total_pages: 1, metadata: { primer_shown: true, title: 'GPT: Improving Language Understanding' }, translated_pages: [] },
]

async function setup(page, uiLayout) {
  await mockBaseRoutes(page, { documents, uiLayout })
  await page.route('**/api/library/split-a/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/split-b/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_B }))
  await page.route('**/api/library/split-c/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await gotoApp(page, { navigateToLibrary: uiLayout !== 'dock' })
  if (uiLayout === 'dock') {
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })
  }
}

const reader = (page, id) => page.frameLocator(`iframe[data-document-id="${id}"]`)

async function openDoc(page, id) {
  await page.evaluate(docId => { location.hash = `#viewer?id=${docId}` }, id)
  await expect(reader(page, id).locator('.pdf-page-wrapper canvas')).toBeVisible({ timeout: 20000 })
}

async function boxOf(locator) {
  let box = null
  await expect.poll(async () => (box = await locator.boundingBox())).not.toBeNull()
  return box
}

async function dragToViewportSide(page, sourceLocator, side) {
  const outlet = page.locator('#workspace-tab-panel')
  const from = await boxOf(sourceLocator)
  const to = await boxOf(outlet)
  const targetX = side === 'left' ? to.x + to.width * 0.25 : to.x + to.width * 0.75
  const targetY = to.y + to.height * 0.45
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetX, targetY, { steps: 14 })
  await page.mouse.move(targetX + 2, targetY)
  await expect(page.locator(`.workspace-split-drop-zone[data-drop-side="${side}"]`)).toHaveClass(/active/)
  await page.mouse.up()
}

async function dragOntoTarget(page, sourceLocator, targetLocator, { relX = 0.7, relY = 0.5 } = {}) {
  const from = await boxOf(sourceLocator)
  const to = await boxOf(targetLocator)
  const targetX = to.x + to.width * relX
  const targetY = to.y + to.height * relY
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(targetX, targetY, { steps: 14 })
  await page.mouse.move(targetX + 1, targetY)
  await page.mouse.up()
}

async function switchLayout(page, nextLayout) {
  await page.evaluate(layout => {
    localStorage.setItem('easypaper_ui_layout_v1', layout)
    document.body.dataset.uiLayout = layout
    document.documentElement.dataset.uiLayout = layout
    window.dispatchEvent(new CustomEvent('easypaper:ui-layout-changed', { detail: { layout } }))
  }, nextLayout)
}

test('Floating Dock: drag dock button & Studio item to split, Mode A bound capsule, page+page morph, live iframe preservation, context menu Unsplit & utilities, reload persistence', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page, 'dock')
  await expect(page.locator('body')).toHaveAttribute('data-ui-layout', 'dock')

  // 1. Page + Page split with zero open documents morphs the Dock and shows (Dashboard | Library) in the pill capsule.
  await page.locator('#dock-nav-cluster [data-dock-page="dashboard"]').click()
  await expect(page.locator('#page-dashboard.active')).toBeVisible()
  await expect(page.locator('body')).not.toHaveClass(/dock-has-doc-tabs/)

  await dragToViewportSide(page, page.locator('#dock-nav-cluster [data-dock-page="library"]'), 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)
  const pagePair = page.locator('.workspace-split-pair')
  await expect(pagePair).toHaveCount(1)
  await expect(pagePair.locator('.workspace-split-half[data-tab-id="page:dashboard"]')).toHaveCount(1)
  await expect(pagePair.locator('.workspace-split-half[data-tab-id="page:library"]')).toHaveCount(1)

  // Reloading during a zero-document Page + Page split restores the morphed Dock and bound pair.
  await page.reload()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)
  await expect(pagePair).toHaveCount(1)
  await expect(pagePair.locator('.workspace-split-half[data-tab-id="page:dashboard"]')).toHaveCount(1)
  await expect(pagePair.locator('.workspace-split-half[data-tab-id="page:library"]')).toHaveCount(1)

  // Right-click split pair -> Unsplit morphs Dock back to centered text pill (no docs open).
  await pagePair.locator('.workspace-split-half[data-tab-id="page:library"]').click({ button: 'right' })
  const menu = page.locator('.workspace-tab-context-menu')
  await expect(menu).toBeVisible()
  await menu.locator('[data-action="unsplit"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('.workspace-split-pair')).toHaveCount(0)
  await expect(page.locator('body')).not.toHaveClass(/dock-has-doc-tabs/)

  // 2. Open EEGNet & BERT, mark EEGNet iframe to verify it is never reloaded.
  await openDoc(page, 'split-a')
  await reader(page, 'split-a').locator('body').evaluate(() => { window.__liveMarker = 'EEGNET_LIVE' })
  await openDoc(page, 'split-b')
  await page.locator('.workspace-tab[data-tab-id="document:split-a"] [role="tab"]').click()

  // Drag Library dock icon onto right viewport -> (EEGNet | Library) bound in Dock capsule!
  await dragToViewportSide(page, page.locator('#dock-nav-cluster [data-dock-page="library"]'), 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('.workspace-split-pair')).toHaveCount(1)
  await expect(page.locator('.workspace-split-half[data-tab-id="document:split-a"]')).toHaveAttribute('data-split-side', 'left')
  await expect(page.locator('.workspace-split-half[data-tab-id="page:library"]')).toHaveAttribute('data-split-side', 'right')
  await expect(page.locator('iframe[data-document-id="split-a"]')).toBeVisible()
  await expect(page.locator('#page-library.active')).toBeVisible()

  // 3. Mode A: click standalone BERT -> solo BERT while (EEGNet | Library) stays bound in capsule.
  await page.locator('.workspace-tab[data-tab-id="document:split-b"] [role="tab"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('iframe[data-document-id="split-b"]')).toBeVisible()
  await expect(page.locator('.workspace-split-pair')).toHaveCount(1)

  // Click EEGNet half inside bound pair -> returns to split without reloading EEGNet iframe.
  await page.locator('.workspace-split-half[data-tab-id="document:split-a"] [role="tab"]').click()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('iframe[data-document-id="split-a"]')).toBeVisible()
  await expect(page.locator('#page-library.active')).toBeVisible()
  expect(await reader(page, 'split-a').locator('body').evaluate(() => window.__liveMarker)).toBe('EEGNET_LIVE')

  // 4. Resize resizer, reload page -> bound pair & ratio persist.
  const resizer = page.locator('.workspace-split-resizer')
  await resizer.focus()
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  await expect(resizer).toHaveAttribute('aria-valuenow', '60')

  await page.reload()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(reader(page, 'split-a').locator('.pdf-page-wrapper canvas')).toBeVisible({ timeout: 20000 })
  await expect(page.locator('#page-library.active')).toBeVisible()
  await expect(page.locator('.workspace-split-pair')).toHaveCount(1)
  await expect(page.locator('.workspace-split-resizer')).toHaveAttribute('aria-valuenow', '60')

  // 5. Context menu actions on bound pair: Swap, Reset 50:50, Copy Title, Close Other Tabs, Unsplit.
  await page.locator('.workspace-split-half[data-tab-id="document:split-a"]').click({ button: 'right' })
  await expect(menu.locator('[data-action="reset-ratio"]')).toBeVisible()
  await menu.locator('[data-action="swap"]').click()
  await expect(page.locator('.workspace-split-half[data-tab-id="page:library"]')).toHaveAttribute('data-split-side', 'left')
  await expect(page.locator('.workspace-split-half[data-tab-id="document:split-a"]')).toHaveAttribute('data-split-side', 'right')

  await page.locator('.workspace-split-half[data-tab-id="document:split-a"]').click({ button: 'right' })
  await menu.locator('[data-action="reset-ratio"]').click()
  await expect(page.locator('.workspace-split-resizer')).toHaveAttribute('aria-valuenow', '50')

  await page.locator('.workspace-split-half[data-tab-id="document:split-a"]').click({ button: 'right' })
  await menu.locator('[data-action="copy-title"]').click()

  await page.locator('.workspace-split-half[data-tab-id="document:split-a"]').click({ button: 'right' })
  await menu.locator('[data-action="close-others"]').click()
  await expect(page.locator('.workspace-tab[data-tab-id="document:split-b"]')).toHaveCount(0)
  await expect(page.locator('.workspace-split-pair')).toHaveCount(1)

  // Unsplit keeps EEGNet solo and keeps it open.
  await page.locator('.workspace-split-half[data-tab-id="document:split-a"]').click({ button: 'right' })
  await menu.locator('[data-action="unsplit"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('.workspace-tab[data-tab-id="document:split-a"]')).toHaveCount(1)

  // 6. Drag Studio popover item (History) onto right viewport -> creates (EEGNet | History) cleanly.
  await page.locator('#dock-nav-cluster [data-dock-studio]').click()
  const historyStudioItem = page.locator('#dock-studio-menu .dock-studio-item[data-dock-page="history"]')
  await expect(historyStudioItem).toBeVisible()
  await dragToViewportSide(page, historyStudioItem, 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('.workspace-split-half[data-tab-id="page:history"]')).toHaveAttribute('data-split-side', 'right')

  // Closing the page:history split half must not displace previously closed BERT from Reopen closed tab.
  await page.locator('.workspace-split-half[data-tab-id="page:history"] .workspace-tab-close').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await page.locator('.workspace-tab[data-tab-id="document:split-a"]').click({ button: 'right' })
  await menu.locator('[data-action="reopen"]').click()
  await expect(page.locator('.workspace-tab[data-tab-id="document:split-b"]')).toHaveCount(1)
  await expect(reader(page, 'split-b').locator('.pdf-page-wrapper canvas')).toBeVisible({ timeout: 20000 })

  // Refresh on an inactive open tab activates and refreshes it cleanly.
  await page.locator('.workspace-tab[data-tab-id="document:split-a"]').click({ button: 'right' })
  await menu.locator('[data-action="refresh"]').click()
  await expect(page.locator('.workspace-tab[data-tab-id="document:split-a"]')).toHaveClass(/active/)
  await expect(reader(page, 'split-a').locator('.pdf-page-wrapper canvas')).toBeVisible({ timeout: 20000 })
})

test('Arc Expanded: tab-to-tab drag, sidebar-to-canvas drag, bound 2-column split row, Mode A switching, and context menu', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page, 'arc')
  await expect(page.locator('body')).toHaveAttribute('data-ui-layout', 'arc')
  await expect(page.locator('#app-sidebar')).not.toHaveClass(/collapsed/)

  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')
  await openDoc(page, 'split-c')

  // 1. Tab-to-tab drag in expanded Arc sidebar: drag split-b onto right half of split-a -> (split-a | split-b).
  const docA = page.locator('.arc-doc-tab[data-arc-tab="document:split-a"]')
  const docB = page.locator('.arc-doc-tab[data-arc-tab="document:split-b"]')
  await dragOntoTarget(page, docB, docA, { relX: 0.72, relY: 0.5 })
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  const arcPair = page.locator('.arc-split-pair')
  await expect(arcPair).toHaveCount(1)
  await expect(arcPair.locator('.arc-split-half[data-arc-tab="document:split-a"]')).toHaveAttribute('data-split-side', 'left')
  await expect(arcPair.locator('.arc-split-half[data-arc-tab="document:split-b"]')).toHaveAttribute('data-split-side', 'right')
  await expect(page.locator('iframe[data-document-id="split-a"]')).toBeVisible()
  await expect(page.locator('iframe[data-document-id="split-b"]')).toBeVisible()

  // 2. Mode A: click standalone split-c -> solo view while (split-a | split-b) stays bound in Arc sidebar.
  await page.locator('.arc-doc-tab[data-arc-tab="document:split-c"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(arcPair).toHaveCount(1)

  // Click back on split-a half -> split view immediately restores.
  await arcPair.locator('.arc-split-half[data-arc-tab="document:split-a"]').click()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)

  // 3. Sidebar-to-canvas drag from Arc nav item (Library) onto right viewport -> (split-a | Library).
  await dragToViewportSide(page, page.locator('#app-sidebar-nav .sidebar-nav-item[data-page="library"]'), 'right')
  await expect(arcPair.locator('.arc-split-half[data-arc-tab="document:split-a"]')).toHaveAttribute('data-split-side', 'left')
  await expect(arcPair.locator('.arc-split-half[data-arc-tab="page:library"]')).toHaveAttribute('data-split-side', 'right')
  await expect(page.locator('#page-library.active')).toBeVisible()

  // 4. Right-click context menu on Arc split half: keyboard (0,0) anchoring, copy-title failure vs success toast, Find, Ask AI, Unsplit.
  const menu = page.locator('.workspace-tab-context-menu')
  const splitAHalf = arcPair.locator('.arc-split-half[data-arc-tab="document:split-a"]')
  const splitAHalfBox = await boxOf(splitAHalf)
  await splitAHalf.evaluate(el => {
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }))
  })
  await expect(menu).toBeVisible()
  const kbdMenuBox = await boxOf(menu)
  expect(kbdMenuBox.y).toBeGreaterThanOrEqual(splitAHalfBox.y)

  // Copy-title reports error toast (not success) when clipboard & execCommand fail, and success toast when clipboard succeeds.
  await page.evaluate(() => {
    window.__origClipboard = navigator.clipboard
    window.__origExecCommand = document.execCommand
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async () => { throw new Error('denied') } },
    })
    document.execCommand = () => false
  })
  await menu.locator('[data-action="copy-title"]').click()
  await expect(page.locator('#toast')).toHaveClass(/\berror\b/)
  await expect(page.locator('#toast')).not.toHaveClass(/\bsuccess\b/)

  await page.evaluate(() => {
    window.__copiedText = ''
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async value => { window.__copiedText = value } },
    })
    document.execCommand = window.__origExecCommand
  })
  await splitAHalf.click({ button: 'right' })
  await menu.locator('[data-action="copy-title"]').click()
  await expect(page.locator('#toast')).toHaveClass(/\bsuccess\b/)
  expect(await page.evaluate(() => window.__copiedText)).toBe('EEGNet: A Compact Convolutional Neural Network')

  await splitAHalf.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await menu.locator('[data-action="find"]').click()
  await expect(reader(page, 'split-a').locator('.document-search')).toBeVisible()

  await splitAHalf.click({ button: 'right' })
  await menu.locator('[data-action="ask-ai"]').click()
  await expect(page.locator('#ai-panel-toggle')).toHaveAttribute('aria-expanded', 'true')

  await splitAHalf.click({ button: 'right' })
  await menu.locator('[data-action="unsplit"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('.arc-split-pair')).toHaveCount(0)

  // Dragging over a doc tab then over the empty list container clears stale Arc drop indicator classes.
  const gapCleared = await page.evaluate(() => {
    const list = document.querySelector('.arc-open-docs-list')
    const docA = list?.querySelector('.arc-doc-tab[data-arc-tab="document:split-a"]')
    const docB = list?.querySelector('.arc-doc-tab[data-arc-tab="document:split-b"]')
    if (!list || !docA || !docB) return false
    const dt = new DataTransfer()
    const rectA = docA.getBoundingClientRect()
    docB.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    docA.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer: dt,
      clientX: rectA.left + rectA.width * 0.75, clientY: rectA.top + rectA.height * 0.5,
    }))
    const highlighted = docA.classList.contains('drop-split-right')
    list.dispatchEvent(new DragEvent('dragover', {
      bubbles: true, cancelable: true, dataTransfer: dt, clientX: rectA.left, clientY: rectA.bottom + 24,
    }))
    const cleared = !docA.classList.contains('drop-split-right')
      && !docA.classList.contains('drop-split-left')
      && !docA.classList.contains('drop-before-y')
      && !docA.classList.contains('drop-after-y')
    docB.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }))
    return highlighted && cleared
  })
  expect(gapCleared).toBe(true)

  // 5. Right-click sidebar nav item (Notes) -> Split Right creates (split-a | Notes).
  await page.locator('#app-sidebar-nav .sidebar-nav-item[data-page="notes"]').click({ button: 'right' })
  await expect(menu.locator('[data-action="close"]')).toHaveCount(0)
  await menu.locator('[data-action="split-right"]').click()
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('.arc-split-half[data-arc-tab="page:notes"]')).toHaveAttribute('data-split-side', 'right')
})

test('Arc Collapsed (58px): compact dual-icon split pill, tab-to-tab drag, sidebar-to-canvas drag, and context menu', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page, 'arc')
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')

  // Collapse the Arc sidebar to 58px icon rail.
  await page.locator('#sidebar-toggle-btn').click()
  await expect(page.locator('#app-sidebar')).toHaveClass(/collapsed/)

  // 1. Tab-to-tab drag between collapsed icon tiles -> bound 44px dual-icon split pill.
  const collapsedDocA = page.locator('.arc-doc-tab[data-arc-tab="document:split-a"]')
  const collapsedDocB = page.locator('.arc-doc-tab[data-arc-tab="document:split-b"]')
  await dragOntoTarget(page, collapsedDocB, collapsedDocA, { relX: 0.75, relY: 0.5 })
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)

  const collapsedPair = page.locator('.arc-split-pair')
  await expect(collapsedPair).toHaveCount(1)
  const sidebarBox = await boxOf(page.locator('#app-sidebar'))
  const pairBox = await boxOf(collapsedPair)
  expect(pairBox.width).toBeLessThanOrEqual(48)
  expect(pairBox.x + pairBox.width).toBeLessThanOrEqual(sidebarBox.x + sidebarBox.width + 1)

  // Clicking each compact icon half inside the collapsed 44x34 pair independently focuses left vs right pane.
  await collapsedPair.locator('.arc-split-half[data-arc-tab="document:split-a"]').click()
  await expect(collapsedPair.locator('.arc-split-half[data-arc-tab="document:split-a"]')).toHaveClass(/active/)
  await collapsedPair.locator('.arc-split-half[data-arc-tab="document:split-b"]').click()
  await expect(collapsedPair.locator('.arc-split-half[data-arc-tab="document:split-b"]')).toHaveClass(/active/)

  // 2. Right-click collapsed split half -> context menu stays within viewport -> Unsplit.
  await collapsedPair.locator('.arc-split-half[data-arc-tab="document:split-a"]').click({ button: 'right' })
  const menu = page.locator('.workspace-tab-context-menu')
  await expect(menu).toBeVisible()
  const menuBox = await boxOf(menu)
  expect(menuBox.x).toBeGreaterThanOrEqual(0)
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(1440)
  await menu.locator('[data-action="unsplit"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)

  // 3. Sidebar-to-canvas drag from collapsed Library nav icon -> splits cleanly on viewport right.
  await dragToViewportSide(page, page.locator('#app-sidebar-nav .sidebar-nav-item[data-page="library"]'), 'right')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('.arc-split-half[data-arc-tab="page:library"]')).toHaveAttribute('data-split-side', 'right')
  await expect(page.locator('#page-library.active')).toBeVisible()
})

test('Classic context menu Unsplit and Dock -> Classic -> Unsplit -> Dock round-trip preserves unrelated pairs', async ({ page }) => {
  test.slow()
  await page.setViewportSize({ width: 1440, height: 900 })
  await setup(page, 'dock')
  await openDoc(page, 'split-a')
  await openDoc(page, 'split-b')

  // Create pair 2: (split-b | Notes)
  await dragToViewportSide(page, page.locator('#dock-nav-cluster [data-dock-page="notes"]'), 'right')
  await expect(page.locator('.workspace-split-pair')).toHaveCount(1)

  // Activate split-a solo and create pair 1: (split-a | Library)
  await page.locator('.workspace-tab[data-tab-id="document:split-a"] [role="tab"]').click()
  await dragToViewportSide(page, page.locator('#dock-nav-cluster [data-dock-page="library"]'), 'right')
  await expect(page.locator('.workspace-split-pair')).toHaveCount(2)

  // Switch Dock -> Classic: active (split-a | Library) hands off into Classic 2-group split.
  await switchLayout(page, 'classic')
  await expect(page.locator('body')).toHaveAttribute('data-ui-layout', 'classic')
  await expect(page.locator('#workspace-tab-panel')).toHaveClass(/is-split/)
  await expect(page.locator('.workspace-tab-groups')).toHaveClass(/is-split/)
  await expect(page.locator('.workspace-tab[data-tab-id="document:split-a"]')).toHaveAttribute('data-split-side', 'left')
  await expect(page.locator('.workspace-tab[data-tab-id="page:library"]')).toHaveAttribute('data-split-side', 'right')

  // Right-click Library tab in Classic -> Unsplit keeps Library solo.
  await page.locator('.workspace-tab[data-tab-id="page:library"]').click({ button: 'right' })
  const menu = page.locator('.workspace-tab-context-menu')
  await expect(menu).toBeVisible()
  await menu.locator('[data-action="unsplit"]').click()
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('#page-library.active')).toBeVisible()

  // Switch Classic -> Dock: Library stays solo, exited (split-a | Library) dissolved, unrelated (split-b | Notes) preserved!
  await switchLayout(page, 'dock')
  await expect(page.locator('#workspace-tab-panel')).not.toHaveClass(/is-split/)
  await expect(page.locator('#page-library.active')).toBeVisible()
  await expect(page.locator('.workspace-split-pair')).toHaveCount(1)
  await expect(page.locator('.workspace-split-half[data-tab-id="document:split-b"]')).toHaveCount(1)
  await expect(page.locator('.workspace-split-half[data-tab-id="page:notes"]')).toHaveCount(1)
})
