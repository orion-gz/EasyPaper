import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, gotoApp, mockBaseRoutes } from './helpers.js'

const DOCS = [
  {
    id: 'doc-studio-1',
    filename: 'studio-test.pdf',
    total_pages: 1,
    metadata: { title: 'Studio Alignment Paper' },
    translated_pages: [],
    document_mode: 'research',
  },
]

async function waitForStudioMenuSettled(page) {
  const menu = page.locator('#dock-studio-menu')
  await expect(menu).toBeVisible()
  await expect(menu).toHaveClass(/is-open/)
  await page.waitForFunction(() => {
    const items = [...document.querySelectorAll('#dock-studio-menu .dock-studio-item')]
    if (!items.length) return false
    return items.every(el => {
      const style = getComputedStyle(el)
      return Number.parseFloat(style.opacity) > 0.98 && (style.transform === 'none' || style.transform === 'matrix(1, 0, 0, 1, 0, 0)')
    })
  })
  return menu
}

async function measureDockStudioGeometry(page) {
  return page.evaluate(() => {
    const trigger = document.querySelector('#dock-nav-cluster [data-dock-studio]')
    const cluster = document.querySelector('#dock-nav-cluster')
    const menu = document.querySelector('#dock-studio-menu')
    const items = [...menu.querySelectorAll('.dock-studio-item')]
    const tRect = trigger.getBoundingClientRect()
    const cRect = cluster.getBoundingClientRect()
    const mRect = menu.getBoundingClientRect()
    const itemTops = items.map(el => el.getBoundingClientRect().top)
    return {
      viewportWidth: window.innerWidth,
      triggerCenterX: tRect.left + tRect.width / 2,
      triggerBottom: tRect.bottom,
      clusterBottom: cRect.bottom,
      anchorBottom: Math.max(tRect.bottom, cRect.bottom),
      menuLeft: mRect.left,
      menuRight: mRect.right,
      menuTop: mRect.top,
      menuWidth: mRect.width,
      menuCenterX: mRect.left + mRect.width / 2,
      firstItemTop: Math.min(...itemTops),
    }
  })
}

test.describe('Dock Studio floating menu alignment and gap', () => {
  test('centers directly below the Studio button with comfortable vertical gap across UI scales when no document tabs are open', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockBaseRoutes(page, { uiLayout: 'dock', documents: DOCS })
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    const trigger = page.locator('#dock-nav-cluster [data-dock-studio]')
    await expect(trigger).toBeVisible()

    for (const scale of [0.9, 1, 1.25]) {
      await page.evaluate(value => {
        document.documentElement.style.zoom = String(value)
      }, scale)

      await trigger.click()
      await waitForStudioMenuSettled(page)

      const geom = await measureDockStudioGeometry(page)
      const gap = geom.firstItemTop - geom.anchorBottom
      const margin = 12 * scale

      // Must align horizontally with the Studio button center (within 2px), not the whole nav cluster center
      expect(Math.abs(geom.menuCenterX - geom.triggerCenterX), `scale=${scale}`).toBeLessThanOrEqual(2)
      // Must leave comfortable vertical breathing room below the outer dock pill
      expect(gap, `scale=${scale} gap`).toBeGreaterThanOrEqual(14 * scale - 1)
      expect(gap, `scale=${scale} gap`).toBeLessThanOrEqual(20 * scale + 1)
      // Must remain inside viewport margins
      expect(geom.menuLeft, `scale=${scale} left`).toBeGreaterThanOrEqual(margin - 1)
      expect(geom.menuRight, `scale=${scale} right`).toBeLessThanOrEqual(geom.viewportWidth - margin + 1)

      await page.keyboard.press('Escape')
      await expect(page.locator('#dock-studio-menu')).toBeHidden()
    }
  })

  test('preserves alignment/clamping and vertical gap when document tabs morph the dock to the left', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await mockBaseRoutes(page, { uiLayout: 'dock', documents: DOCS })
    await page.route('**/api/library/doc-studio-1/pdf', route =>
      route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }),
    )
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    // Open a document tab from the dashboard so body enters .dock-has-doc-tabs morphed state
    await page.locator('#page-dashboard').getByRole('link', { name: '논문 열기' }).click()
    await expect(page.locator('body')).toHaveClass(/dock-has-doc-tabs/)

    // Wait for the dock-nav-cluster left morph transition (480ms) to finish settling
    await page.waitForFunction(() => {
      const cluster = document.querySelector('#dock-nav-cluster')
      return cluster && Math.abs(cluster.getBoundingClientRect().left - 60) < 2
    })

    const trigger = page.locator('#dock-nav-cluster [data-dock-studio]')
    for (const scale of [0.9, 1]) {
      await page.evaluate(value => {
        document.documentElement.style.zoom = String(value)
      }, scale)

      await trigger.click()
      await waitForStudioMenuSettled(page)

      const geom = await measureDockStudioGeometry(page)
      const gap = geom.firstItemTop - geom.anchorBottom
      const margin = 12 * scale
      const expectedLeft = Math.max(
        margin,
        Math.min(geom.triggerCenterX - geom.menuWidth / 2, geom.viewportWidth - geom.menuWidth - margin),
      )

      expect(Math.abs(geom.menuLeft - expectedLeft), `morphed scale=${scale}`).toBeLessThanOrEqual(2)
      expect(gap, `morphed scale=${scale} gap`).toBeGreaterThanOrEqual(14 * scale - 1)
      expect(gap, `morphed scale=${scale} gap`).toBeLessThanOrEqual(20 * scale + 1)
      expect(geom.menuLeft, `morphed scale=${scale} left`).toBeGreaterThanOrEqual(margin - 1)

      await page.keyboard.press('Escape')
      await expect(page.locator('#dock-studio-menu')).toBeHidden()
    }
  })

  test('clamps cleanly inside the right viewport margin on narrow screens without overflowing', async ({ page }) => {
    await page.setViewportSize({ width: 820, height: 900 })
    await mockBaseRoutes(page, { uiLayout: 'dock', documents: DOCS })
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })

    const trigger = page.locator('#dock-nav-cluster [data-dock-studio]')
    await trigger.click()
    await waitForStudioMenuSettled(page)

    const geom = await measureDockStudioGeometry(page)
    expect(geom.menuLeft).toBeGreaterThanOrEqual(11)
    expect(geom.menuRight).toBeLessThanOrEqual(geom.viewportWidth - 11)
    expect(geom.firstItemTop - geom.anchorBottom).toBeGreaterThanOrEqual(14)
  })
})
