import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, SAMPLE_PDF_B, gotoApp, mockBaseRoutes } from './helpers.js'

const DOCS = [
  {
    id: 'doc-research-1',
    filename: 'paper-research.pdf',
    total_pages: 1,
    metadata: { title: 'Research Mode Paper' },
    translated_pages: [],
    document_mode: 'research',
  },
  {
    id: 'doc-general-1',
    filename: 'doc-general.pdf',
    total_pages: 1,
    metadata: { title: 'General Mode Report' },
    translated_pages: [],
    document_mode: 'general',
  },
]

async function mockDockWithDocs(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { uiLayout: 'dock', documents: DOCS })
  await page.route('**/api/library/doc-research-1/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }),
  )
  await page.route('**/api/library/doc-general-1/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_B }),
  )
  await page.route('**/api/library?*', async route => {
    const url = new URL(route.request().url())
    const docMode = url.searchParams.get('document_mode')
    const filtered = docMode ? DOCS.filter(d => d.document_mode === docMode) : DOCS
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ documents: filtered, total: filtered.length }),
    })
  })
}

test.describe('Dock EasyPaper logo mode switch and merge animation', () => {
  test('keeps EasyPaper logo as Home navigation when no document tabs are open on desktop', async ({ page }) => {
    await mockDockWithDocs(page)
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    const brandBtn = page.locator('.dock-brand-btn[data-dock-home]')
    const badge = brandBtn.locator('.dock-brand-mode-badge')
    const tip = brandBtn.locator('.dock-brand-tip')

    await expect(brandBtn).toHaveAttribute('data-brand-action', 'home')
    await expect(badge).toHaveCSS('opacity', '0')

    // Go to Library, hover logo (tooltip stays hidden since mode pill is visible), click returns to Dashboard
    await page.locator('#dock-nav-cluster [data-dock-page="library"]').click()
    await expect(page.locator('#page-library')).toHaveClass(/active/)
    await brandBtn.hover()
    await expect(tip).toHaveCSS('opacity', '0')

    await brandBtn.click()
    await expect(page.locator('#page-dashboard')).toHaveClass(/active/)
    await expect(page.locator('body')).toHaveAttribute('data-workspace-mode', 'research')
  })

  test('plays merge animation into logo when a tab opens, reveals swap affordance + tooltip on hover, and switches to General mode in one click', async ({ page }) => {
    await mockDockWithDocs(page)
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    // Observe transient merge animation elements/classes as a document tab opens
    await page.evaluate(() => {
      window.__mergeTrace = { sawGhost: false, sawMergingClass: false }
      const observer = new MutationObserver(() => {
        if (document.querySelector('.dock-mode-merge-ghost')) window.__mergeTrace.sawGhost = true
        if (document.querySelector('.dock-brand-btn.is-mode-merging')) window.__mergeTrace.sawMergingClass = true
      })
      observer.observe(document.querySelector('.dock-brand-area'), {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
      })
      window.__mergeObserver = observer
    })

    // Open Research paper tab -> triggers dock morph + mode pill merge into logo
    await page.locator('#page-dashboard').getByRole('link', { name: '논문 열기' }).click()
    await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)

    const brandBtn = page.locator('.dock-brand-btn[data-dock-home]')
    const badge = brandBtn.locator('.dock-brand-mode-badge')
    const tip = brandBtn.locator('.dock-brand-tip')
    const swapIcon = brandBtn.locator('.dock-brand-swap-icon')

    // Confirm merge animation actually fired (flying pill ghost + logo absorption state)
    await page.waitForFunction(() => window.__mergeTrace.sawGhost && window.__mergeTrace.sawMergingClass)
    // Wait for ephemeral ghost to clean up and merge animation to settle
    await expect(page.locator('.dock-mode-merge-ghost')).toHaveCount(0)
    await expect(brandBtn).not.toHaveClass(/is-mode-merging/, { timeout: 2500 })

    // Persistent mode-switch state and visible corner swap badge
    await expect(brandBtn).toHaveAttribute('data-brand-action', 'switch-mode')
    await expect(brandBtn).toHaveAttribute('data-target-mode', 'general')
    await expect(brandBtn).toHaveAttribute('aria-label', '일반 문서 모드로 전환')
    await expect(badge).toHaveCSS('opacity', '1')

    // Hovering logo reveals crisp swap icon and fully in-viewport tooltip
    await brandBtn.hover()
    await expect(tip).toHaveText('일반 문서 모드로 전환')
    await expect(tip).toHaveCSS('opacity', '1')
    await expect(swapIcon).toHaveCSS('opacity', '1')
    const tipBox = await tip.boundingBox()
    expect(tipBox.x).toBeGreaterThanOrEqual(8)

    // One-click switches immediately to General mode
    await brandBtn.click()
    await expect(page.locator('body')).toHaveAttribute('data-workspace-mode', 'general')
    await expect(page.locator('.dock-mode-pill [data-dock-mode="general"]')).toHaveAttribute('aria-selected', 'true')
  })

  test('supports bidirectional one-click switching when both modes have open document tabs and unmerges cleanly on tab close', async ({ page }) => {
    await mockDockWithDocs(page)
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    const brandBtn = page.locator('.dock-brand-btn[data-dock-home]')
    const tip = brandBtn.locator('.dock-brand-tip')

    // Open a Research paper tab
    await page.locator('#page-dashboard').getByRole('link', { name: '논문 열기' }).click()
    await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)
    await expect(brandBtn).toHaveAttribute('data-target-mode', 'general')

    // Switch to General mode via logo button
    await brandBtn.click()
    await expect(page.locator('body')).toHaveAttribute('data-workspace-mode', 'general')
    await expect(page.locator('body')).not.toHaveClass(/dock-has-doc-tabs/)
    await expect(brandBtn).toHaveAttribute('data-brand-action', 'home')

    // Open a General document tab via General Library -> triggers merge in General mode too
    await page.locator('#dock-nav-cluster [data-dock-page="library"]').click()
    await expect(page.locator('#page-library')).toHaveClass(/active/)
    await page.locator('#page-library .doc-card', { hasText: 'General Mode Report' }).click()
    await page.getByRole('button', { name: '문서 열기' }).click()
    await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)
    await expect(brandBtn).toHaveAttribute('data-brand-action', 'switch-mode')
    await expect(brandBtn).toHaveAttribute('data-target-mode', 'research')
    await expect(brandBtn).toHaveAttribute('aria-label', '연구 모드로 전환')

    await brandBtn.hover()
    await expect(tip).toHaveText('연구 모드로 전환')
    await expect(tip).toHaveCSS('opacity', '1')

    // One-click switches back to Research mode with its open paper tab intact
    await brandBtn.click()
    await expect(page.locator('body')).toHaveAttribute('data-workspace-mode', 'research')
    await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)
    await expect(brandBtn).toHaveAttribute('data-target-mode', 'general')
    await expect(page.locator('.workspace-tab-controls').getByRole('tab', { name: /Research Mode Paper/ })).toBeVisible()

    // Close the Research paper tab -> unmerges cleanly back to resting brand + visible mode pill
    await page.locator('.workspace-tab-controls').getByRole('button', { name: 'Research Mode Paper 닫기' }).click()
    await expect(page.locator('body')).not.toHaveClass(/dock-has-doc-tabs/)
    await expect(brandBtn).toHaveAttribute('data-brand-action', 'home')
    await expect(brandBtn.locator('.dock-brand-mode-badge')).toHaveCSS('opacity', '0')
    await expect(page.locator('.dock-mode-pill [data-dock-mode="research"]')).toBeVisible()
  })
})
