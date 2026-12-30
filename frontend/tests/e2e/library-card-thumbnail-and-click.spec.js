import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_B } from './helpers.js'

const PORTRAIT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="612" height="792" viewBox="0 0 612 792">
  <rect width="612" height="792" fill="#ffffff"/>
  <rect x="24" y="24" width="564" height="744" fill="none" stroke="#111111" stroke-width="8"/>
  <text x="50%" y="220" text-anchor="middle" font-size="36" fill="#111111">EEGNet Paper Cover</text>
</svg>`

const LANDSCAPE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="450" viewBox="0 0 800 450">
  <rect width="800" height="450" fill="#ffffff"/>
  <rect x="20" y="20" width="760" height="410" fill="none" stroke="#111111" stroke-width="8"/>
  <text x="50%" y="225" text-anchor="middle" font-size="36" fill="#111111">Landscape Slide Deck</text>
</svg>`

const documents = [
  {
    id: 'paper-portrait',
    filename: 'eegnet.pdf',
    total_pages: 30,
    created_at: '2026-07-13T00:00:00Z',
    metadata: { primer_shown: true, title: 'EEGNet: A Compact Convolutional Neural Network' },
    translated_pages: [1, 2],
  },
  {
    id: 'paper-landscape',
    filename: 'slides.pdf',
    total_pages: 12,
    created_at: '2026-07-14T00:00:00Z',
    metadata: { primer_shown: true, title: 'Conference Slides Deck' },
    translated_pages: [],
  },
]

async function openLibraryWithLayout(page, uiLayout) {
  await mockBaseRoutes(page, { documents, uiLayout })
  await page.route('**/api/library/paper-portrait/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/paper-landscape/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_B }))
  await page.route('**/api/library/paper-portrait/cover*', route => route.fulfill({ contentType: 'image/svg+xml', body: PORTRAIT_SVG }))
  await page.route('**/api/library/paper-landscape/cover*', route => route.fulfill({ contentType: 'image/svg+xml', body: LANDSCAPE_SVG }))

  await gotoApp(page, { navigateToLibrary: uiLayout !== 'dock' })
  if (uiLayout === 'dock') {
    await page.locator('#dock-nav-cluster [data-dock-page="library"]').click()
    await expect(page.locator('#page-library')).toHaveClass(/active/)
  }
  await expect(page.locator('.doc-card[data-id="paper-portrait"]')).toBeVisible()
}

for (const uiLayout of ['dock', 'arc', 'classic']) {
  test(`${uiLayout}: cover preserves full aspect ratio without cropping, card click opens viewer, Info button opens detail pane`, async ({ page }) => {
    await openLibraryWithLayout(page, uiLayout)
    await expect(page.locator('body')).toHaveAttribute('data-ui-layout', uiLayout)

    // 1. Verify BOTH portrait and landscape covers render uncropped at their natural aspect ratios
    for (const [docId, expectedRatio] of [['paper-portrait', 612 / 792], ['paper-landscape', 800 / 450]]) {
      const card = page.locator(`.doc-card[data-id="${docId}"]`)
      const img = card.locator('.lib-card-thumb img')
      await expect.poll(() => img.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true)

      const metrics = await card.evaluate(cardEl => {
        const thumb = cardEl.querySelector('.lib-card-thumb')
        const imgEl = thumb.querySelector('img')
        const thumbRect = thumb.getBoundingClientRect()
        const imgRect = imgEl.getBoundingClientRect()
        const style = getComputedStyle(imgEl)
        return {
          objectFit: style.objectFit,
          renderedRatio: imgRect.width / imgRect.height,
          insideHorizontally: imgRect.left >= thumbRect.left - 1 && imgRect.right <= thumbRect.right + 1,
          insideVertically: imgRect.top >= thumbRect.top - 1 && imgRect.bottom <= thumbRect.bottom + 1,
          width: imgRect.width,
          height: imgRect.height,
        }
      })

      expect(metrics.objectFit).toBe('contain')
      expect(metrics.width).toBeGreaterThan(20)
      expect(metrics.height).toBeGreaterThan(20)
      expect(metrics.insideHorizontally).toBe(true)
      expect(metrics.insideVertically).toBe(true)
      expect(Math.abs(metrics.renderedRatio - expectedRatio)).toBeLessThan(0.05)
    }

    // 2. Verify Info button replaces old Open button and opens the right-side detail pane (not viewer)
    const portraitCard = page.locator('.doc-card[data-id="paper-portrait"]')
    await expect(portraitCard.locator('.doc-open-btn')).toHaveCount(0)
    const infoBtn = portraitCard.locator('.doc-info-btn')
    await expect(infoBtn).toContainText('정보')

    await portraitCard.hover()
    await infoBtn.click()
    await expect(page.locator('#lib-detail-panel')).toHaveClass(/open/)
    await expect(page.locator('#lib-detail-title')).toHaveText('EEGNet: A Compact Convolutional Neural Network')
    await expect(page.locator('iframe[data-document-id="paper-portrait"]')).toHaveCount(0)

    await page.locator('#lib-detail-close-btn').click()
    await expect(page.locator('#lib-detail-panel')).not.toHaveClass(/open/)

    // 3. Verify clicking the card's thumbnail opens the viewer directly (not detail pane)
    await portraitCard.locator('.lib-card-thumb').click()
    await expect(page.locator('iframe[data-document-id="paper-portrait"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('#lib-detail-panel')).not.toHaveClass(/open/)

    // Return to Library and verify clicking the card's title also opens the viewer directly
    if (uiLayout === 'dock') {
      await page.locator('#dock-nav-cluster [data-dock-page="library"]').click()
    } else {
      await page.locator('.sidebar-nav-item[data-page="library"]').click()
    }
    await expect(page.locator('#page-library')).toHaveClass(/active/)

    const landscapeCard = page.locator('.doc-card[data-id="paper-landscape"]')
    await landscapeCard.locator('.doc-card-title').click()
    await expect(page.locator('iframe[data-document-id="paper-landscape"]')).toBeVisible({ timeout: 20_000 })
    await expect(page.locator('#lib-detail-panel')).not.toHaveClass(/open/)

    // Return to Library and verify List View consistency (row click -> viewer, info button -> detail pane)
    if (uiLayout === 'dock') {
      await page.locator('#dock-nav-cluster [data-dock-page="library"]').click()
    } else {
      await page.locator('.sidebar-nav-item[data-page="library"]').click()
    }
    await page.getByRole('button', { name: '리스트 보기' }).click()
    const row = page.locator('.doc-list-row[data-id="paper-portrait"]')
    await expect(row).toBeVisible()
    await row.locator('.doc-info-btn').click()
    await expect(page.locator('#lib-detail-panel')).toHaveClass(/open/)
  })
}
