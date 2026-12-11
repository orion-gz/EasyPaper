import { test, expect } from '@playwright/test'
import { mockBaseRoutes } from './helpers.js'

// Runs before mockBaseRoutes' seed: an existing user who has not seen this release's tour (first navigation only).
async function seedUnseenTour(page) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('tour-seeded')) return
    sessionStorage.setItem('tour-seeded', '1')
    localStorage.setItem('easypaper_update_onboarding_version', '0')
  })
}

test('기존 사용자에게 새 기능 소개를 한 번 보여주고 설정에서 다시 연다', async ({ page }) => {
  await seedUnseenTour(page)
  await mockBaseRoutes(page)
  await page.goto('/index.html')

  const modal = page.locator('#update-onboarding-modal')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(page.locator('#onboarding-modal')).toHaveClass(/hidden/)
  await expect(modal.locator('.guide-step')).toHaveCount(3)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('화이트보드')
  await expect(page.locator('#update-onboarding-prev')).toBeDisabled()
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
  await expect(modal.locator('.tour-card')).toHaveCount(2)
  await expect(modal.locator('.tour-memo')).toHaveText('인코더만 남기면 어떨까?', { timeout: 8000 })

  const toggle = page.locator('#update-onboarding-toggle')
  await expect(toggle).toHaveAttribute('aria-label', '애니메이션 일시정지')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-label', '애니메이션 재생')

  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('연구 그래프')
  await expect(modal.locator('.tour-node')).toHaveCount(5)
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('Paper2Code')
  await expect(page.locator('#update-onboarding-next')).toHaveText('시작하기')
  await page.click('#update-onboarding-next')
  await expect(modal).toHaveClass(/hidden/)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('easypaper_update_onboarding_version'))).toBe('1')

  await page.reload()
  await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })
  await page.waitForTimeout(500)
  await expect(modal).toHaveClass(/hidden/)

  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.click('#restart-update-onboarding')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('화이트보드')
  await page.keyboard.press('Escape')
  await expect(modal).toHaveClass(/hidden/)
})

test('첫 온보딩을 띄운 실행에서는 새 기능 소개를 띄우지 않는다', async ({ page }) => {
  await seedUnseenTour(page)
  await mockBaseRoutes(page, { workspaceSettings: { onboarding_version: 0 } })
  await page.goto('/index.html')
  await expect(page.locator('#onboarding-modal')).not.toHaveClass(/hidden/)
  await page.waitForTimeout(800)
  await expect(page.locator('#update-onboarding-modal')).toHaveClass(/hidden/)
})

test('업데이트 완료 안내를 닫은 뒤 새 기능 소개를 띄운다', async ({ page }) => {
  await seedUnseenTour(page)
  await mockBaseRoutes(page)
  await page.route('**/api/settings/post-update-notice', route => route.fulfill({ json: {
    show: true, version: 'abc1234', version_date: '2026-12-11', changelog: [], developer_comment: '',
  } }))
  await page.goto('/index.html')
  await expect(page.locator('#update-complete-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-onboarding-modal')).toHaveClass(/hidden/)
  await page.click('#update-complete-confirm-btn')
  await expect(page.locator('#update-onboarding-modal')).not.toHaveClass(/hidden/)
})

test('동작 줄이기 설정에서는 마지막 장면을 정지 화면으로 보여준다', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await seedUnseenTour(page)
  await mockBaseRoutes(page, { workspaceSettings: { preferred_workspace_mode: 'general' } })
  await page.goto('/index.html')
  const modal = page.locator('#update-onboarding-modal')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-onboarding-toggle')).toBeHidden()
  await expect(modal.locator('.tour-memo')).toHaveText('인코더만 남기면 어떨까?')
  await expect(page.locator('#update-onboarding-mode-note')).toBeVisible()
})
