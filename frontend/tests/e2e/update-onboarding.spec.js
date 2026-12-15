import { test, expect } from '@playwright/test'
import { mockBaseRoutes } from './helpers.js'

// Runs before mockBaseRoutes' seed: an existing user who has not seen this release's tour (first navigation only).
async function seedUnseenTour(page, seen = '0') {
  await page.addInitScript(seen => {
    if (sessionStorage.getItem('tour-seeded')) return
    sessionStorage.setItem('tour-seeded', '1')
    localStorage.setItem('easypaper_update_onboarding_version', seen)
  }, seen)
}

test('기존 사용자에게 새 기능 소개를 한 번 보여주고 설정에서 다시 연다', async ({ page }) => {
  await seedUnseenTour(page)
  await mockBaseRoutes(page)
  await page.goto('/index.html')

  const modal = page.locator('#update-onboarding-modal')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(page.locator('#onboarding-modal')).toHaveClass(/hidden/)
  await expect(modal.locator('.guide-step')).toHaveCount(7)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('대화형 AI 답변')
  await expect(page.locator('#update-onboarding-prev')).toBeDisabled()
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
  const video = page.locator('#update-onboarding-screen')
  await expect(video).toHaveAttribute('src', '/update-onboarding/a2ui-ko-dark.webm')
  await expect(video).toHaveAttribute('aria-label', '대화형 AI 답변 사용 장면 미리보기')
  // Seven slide names must not push the video past the dialog.
  expect(await page.locator('.update-onboarding-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true)
  await expect.poll(() => video.evaluate(v => v.currentTime), { timeout: 8000 }).toBeGreaterThan(0.5)

  const toggle = page.locator('#update-onboarding-toggle')
  await expect(toggle).toHaveAttribute('aria-label', '영상 일시정지')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-label', '영상 재생')
  await expect.poll(() => video.evaluate(v => v.paused)).toBe(true)

  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('그림·표·수식 AI 설명')
  await expect(video).toHaveAttribute('src', '/update-onboarding/explain-ko-dark.webm')
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('그 밖에 좋아진 점')
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('화이트보드')
  await expect(video).toHaveAttribute('src', '/update-onboarding/whiteboard-ko-dark.webm')
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('연구 그래프')
  await expect(video).toHaveAttribute('src', '/update-onboarding/graph-ko-dark.webm')
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('Paper2Code')
  await expect(video).toHaveAttribute('src', '/update-onboarding/paper2code-ko-dark.webm')
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('AI 어시스턴트')
  await expect(page.locator('#update-onboarding-next')).toHaveText('시작하기')
  await expect(video).toHaveAttribute('src', '/update-onboarding/chat-ko-dark.webm')
  await page.click('#update-onboarding-next')
  await expect(modal).toHaveClass(/hidden/)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('easypaper_update_onboarding_version'))).toBe('3')

  await page.reload()
  await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })
  await page.waitForTimeout(500)
  await expect(modal).toHaveClass(/hidden/)

  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.click('#restart-update-onboarding')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(modal.locator('.guide-step')).toHaveCount(7)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('대화형 AI 답변')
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

test('업데이트 완료 안내를 닫은 뒤 새 기능 소개를 라이트 테마 영상으로 띄운다', async ({ page }) => {
  await seedUnseenTour(page)
  await page.addInitScript(() => localStorage.setItem('theme', 'light'))
  await mockBaseRoutes(page)
  await page.route('**/api/settings/post-update-notice', route => route.fulfill({ json: {
    show: true, version: 'abc1234', version_date: '2026-12-11', changelog: [], developer_comment: '',
  } }))
  await page.goto('/index.html')
  await expect(page.locator('#update-complete-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-onboarding-modal')).toHaveClass(/hidden/)
  await page.click('#update-complete-confirm-btn')
  await expect(page.locator('#update-onboarding-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-onboarding-screen')).toHaveAttribute('src', '/update-onboarding/a2ui-ko-light.webm')
})

test('동작 줄이기 설정에서는 마지막 장면에 멈춰 있다가 재생 버튼으로 재생한다', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await seedUnseenTour(page)
  await mockBaseRoutes(page, { workspaceSettings: { preferred_workspace_mode: 'general' } })
  await page.goto('/index.html')
  const modal = page.locator('#update-onboarding-modal')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
  // The test server has no Range support, so the seek to the final frame is not asserted here.
  const video = page.locator('#update-onboarding-screen')
  await expect.poll(() => video.evaluate(v => v.readyState >= 2 && v.paused), { timeout: 8000 }).toBe(true)

  const toggle = page.locator('#update-onboarding-toggle')
  await expect(toggle).toHaveAttribute('aria-label', '영상 재생')
  await toggle.click()
  await expect.poll(() => video.evaluate(v => !v.paused && v.currentTime < 5), { timeout: 8000 }).toBe(true)

  // Explanations work in both modes; the whiteboard is Research-only, so General-mode users get the note there.
  for (let step = 0; step < 3; step += 1) await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('화이트보드')
  await expect(page.locator('#update-onboarding-mode-note')).toBeVisible()
  // The AI assistant works in both workspace modes, so its slide has no Research-mode note.
  for (let step = 0; step < 3; step += 1) await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('AI 어시스턴트')
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
})

test('이전 소개를 본 사용자에게는 새 슬라이드만 보여준다', async ({ page }) => {
  await seedUnseenTour(page, '2')
  await mockBaseRoutes(page)
  await page.goto('/index.html')
  const modal = page.locator('#update-onboarding-modal')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(modal.locator('.guide-step')).toHaveCount(3)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('대화형 AI 답변')
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('그림·표·수식 AI 설명')
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('그 밖에 좋아진 점')
  await expect(page.locator('#update-onboarding-next')).toHaveText('시작하기')

  // The list slide replaces the video and its pause button; going back restores both.
  const list = page.locator('#update-onboarding-list'), video = page.locator('#update-onboarding-screen')
  await expect(list.locator('li')).toHaveCount(5)
  await expect(video).toBeHidden()
  await expect(page.locator('#update-onboarding-toggle')).toBeHidden()
  await expect.poll(() => video.evaluate(v => v.paused)).toBe(true)
  await page.click('#update-onboarding-prev')
  await expect(list).toBeHidden()
  await expect(video).toBeVisible()
  await expect.poll(() => video.evaluate(v => !v.paused)).toBe(true)
})
