import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, gotoApp, mockBaseRoutes } from './helpers.js'

const DOCS = [
  {
    id: 'doc-split-1',
    filename: 'split-studio.pdf',
    total_pages: 1,
    metadata: { title: 'Split Studio Paper' },
    translated_pages: [],
    document_mode: 'research',
  },
]

test.describe('Dock Studio hybrid split button', () => {
  test('opens menu on first click, jumps directly to recent Studio page on label click from another tab, and opens menu on second click', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockBaseRoutes(page, { uiLayout: 'dock', documents: DOCS })
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    const studioBtn = page.locator('#dock-nav-cluster [data-dock-studio]')
    const studioMenu = page.locator('#dock-studio-menu')

    // 1. Fresh state (no recent Studio page): clicking Studio opens the floating menu, with either button
    await expect(studioBtn).toHaveAttribute('data-recent-studio', '')
    await studioBtn.click({ button: 'right' })
    await expect(studioMenu).toBeVisible()
    await expect(page.locator('.workspace-tab-context-menu')).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(studioMenu).toBeHidden()
    await studioBtn.click()
    await expect(studioMenu).toBeVisible()
    await expect(studioMenu).toHaveClass(/is-open/)

    // Pick "읽기 기록" from floating menu -> navigates and persists as recent Studio page
    await studioMenu.locator('[data-dock-page="history"]').click()
    await expect(page.locator('#page-history')).toHaveClass(/active/)
    await expect(studioMenu).toBeHidden()
    await expect(studioBtn).toHaveAttribute('data-recent-studio', 'history')
    await expect(studioBtn.locator('.dock-studio-label-text')).toHaveText('읽기 기록')

    // 2. Leave for Home tab
    await page.locator('#dock-nav-cluster [data-dock-page="dashboard"]').click()
    await expect(page.locator('#page-dashboard')).toHaveClass(/active/)

    // 3. Click the recent Studio label from Home -> jumps directly to history WITHOUT opening menu
    await studioBtn.locator('.dock-studio-label-text').click()
    await expect(page.locator('#page-history')).toHaveClass(/active/)
    await expect(studioMenu).toBeHidden()

    // 4. Click again while already on history -> opens floating menu
    await studioBtn.locator('.dock-studio-label-text').click()
    await expect(studioMenu).toBeVisible()
    await expect(studioMenu).toHaveClass(/is-open/)
  })

  test('clicking the caret from another tab opens the floating menu without navigating away', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockBaseRoutes(page, { uiLayout: 'dock', documents: DOCS })
    await page.addInitScript(() => {
      localStorage.setItem('easypaper_dock_last_studio_page_v1', 'history')
    })
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    const studioBtn = page.locator('#dock-nav-cluster [data-dock-studio]')
    const studioCaret = studioBtn.locator('[data-dock-studio-caret]')
    const studioMenu = page.locator('#dock-studio-menu')

    // Click caret while on Home -> menu opens immediately, Home stays active
    await studioCaret.click()
    await expect(studioMenu).toBeVisible()
    await expect(studioMenu).toHaveClass(/is-open/)
    await expect(page.locator('#page-dashboard')).toHaveClass(/active/)
    await expect(page.locator('#page-history')).not.toHaveClass(/active/)

    // Clicking the Studio label while menu is already open closes the menu without navigating
    await studioBtn.locator('.dock-studio-label-text').click()
    await expect(studioMenu).toBeHidden()
    await expect(page.locator('#page-dashboard')).toHaveClass(/active/)

    // Reopen via caret and switch directly to Paper2Code
    await studioCaret.click()
    await expect(studioMenu).toBeVisible()
    await studioMenu.locator('[data-dock-page="paper2code"]').click()
    await expect(page.locator('#page-paper2code')).toHaveClass(/active/)
    await expect(studioBtn).toHaveAttribute('data-recent-studio', 'paper2code')
    await expect(studioBtn.locator('.dock-studio-label-text')).toHaveText('Paper2Code')
  })

  test('in morphed circular-icon mode with document tabs, jumps directly on click, opens menu on re-click, opens the tab menu on right-click, and supports ArrowDown', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockBaseRoutes(page, { uiLayout: 'dock', documents: DOCS })
    await page.route('**/api/library/doc-split-1/pdf', route =>
      route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }),
    )
    await page.addInitScript(() => {
      localStorage.setItem('easypaper_dock_last_studio_page_v1', 'history')
    })
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    // Open a document tab so Dock enters morphed circular-icon mode
    await page.locator('#page-dashboard').getByRole('link', { name: '논문 열기' }).click()
    await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)
    await page.waitForFunction(() => {
      const cluster = document.querySelector('#dock-nav-cluster')
      return cluster && Math.abs(cluster.getBoundingClientRect().left - 60) < 2
    })

    const studioBtn = page.locator('#dock-nav-cluster [data-dock-studio]')
    const studioMenu = page.locator('#dock-studio-menu')

    // 1. From active document tab, left-click jumps directly to recent Studio page (history) without opening menu
    await studioBtn.click()
    await expect(page.locator('#page-history')).toHaveClass(/active/)
    await expect(studioBtn).toHaveClass(/active/)
    await expect(studioMenu).toBeHidden()

    // 2. Re-click while active on history -> opens floating menu
    await studioBtn.click()
    await expect(studioMenu).toBeVisible()
    await expect(studioMenu).toHaveClass(/is-open/)
    await page.keyboard.press('Escape')
    await expect(studioMenu).toBeHidden()

    // 3. Switch back to the open document tab
    await page.locator('.workspace-tab-controls').getByRole('tab', { name: /Split Studio Paper/ }).click()
    await expect(studioBtn).not.toHaveClass(/active/)

    // 4. Right-click on the circular icon of a recent Studio page opens the tab menu of that page (split view), and only that
    const tabMenu = page.locator('.workspace-tab-context-menu')
    await studioBtn.click({ button: 'right' })
    await expect(tabMenu).toBeVisible()
    await expect(studioMenu).toBeHidden()
    await expect(studioBtn).not.toHaveClass(/active/)
    await page.keyboard.press('Escape')
    await expect(tabMenu).toBeHidden()

    // 5. Keyboard ArrowDown on focused Studio button opens floating menu directly
    await studioBtn.focus()
    await page.keyboard.press('ArrowDown')
    await expect(studioMenu).toBeVisible()
    await expect(studioMenu).toHaveClass(/is-open/)
  })
})
