import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

async function setupDock(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { uiLayout: 'dock' })
  let logoutCalls = 0
  await page.route('**/api/auth/logout', route => {
    logoutCalls += 1
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    })
  })
  await gotoApp(page, { navigateToLibrary: false })
  await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })
  return { getLogoutCalls: () => logoutCalls }
}

test.describe('Floating Dock and Account settings logout buttons', () => {
  test('logs out from the Floating Dock right utility bar', async ({ page }) => {
    const { getLogoutCalls } = await setupDock(page)

    const dockLogoutBtn = page.locator('.dock-right-utils [data-dock-logout]')
    await expect(dockLogoutBtn).toBeVisible()
    await expect(dockLogoutBtn).toHaveAttribute('aria-label', /.+/)

    await dockLogoutBtn.click()
    await expect(page.locator('.custom-confirm-modal')).toBeVisible()
    expect(getLogoutCalls()).toBe(0)

    await page.locator('.custom-confirm-modal .confirm-btn').click()
    await expect.poll(getLogoutCalls).toBe(1)
    await expect(page.locator('#login-screen')).toHaveClass(/active/)
  })

  test('logs out from Settings > Account & Security and closes the settings modal', async ({ page }) => {
    const { getLogoutCalls } = await setupDock(page)

    await page.locator('.dock-right-utils [data-dock-settings]').click()
    await expect(page.locator('#settings-modal')).toHaveClass(/is-visible/)

    await page.locator('#settings-nav-account').click()
    const accountLogoutBtn = page.locator('#tab-account #account-logout-btn')
    await expect(accountLogoutBtn).toBeVisible()

    // Works without filling the password-change form above it
    await accountLogoutBtn.click()
    await expect(page.locator('.custom-confirm-modal')).toBeVisible()
    expect(getLogoutCalls()).toBe(0)

    await page.locator('.custom-confirm-modal .confirm-btn').click()
    await expect.poll(getLogoutCalls).toBe(1)
    await expect(page.locator('#settings-modal')).not.toHaveClass(/is-visible/)
    await expect(page.locator('#login-screen')).toHaveClass(/active/)
  })
})
