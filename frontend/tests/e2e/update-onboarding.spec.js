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
  await expect(modal.locator('.guide-step')).toHaveCount(20)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('/로 시각화 요청')
  await expect(page.locator('#update-onboarding-prev')).toBeDisabled()
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
  const video = page.locator('#update-onboarding-screen')
  await expect(video).toHaveAttribute('src', '/update-onboarding/sandbox-ko-dark.webm')
  await expect(video).toHaveAttribute('aria-label', '/로 시각화 요청 사용 장면 미리보기')
  // Twenty slide names must not push the video past the dialog.
  expect(await page.locator('.update-onboarding-body').evaluate(body => body.scrollWidth <= body.clientWidth)).toBe(true)
  await expect.poll(() => video.evaluate(v => v.currentTime), { timeout: 8000 }).toBeGreaterThan(0.5)

  const toggle = page.locator('#update-onboarding-toggle')
  await expect(toggle).toHaveAttribute('aria-label', '영상 일시정지')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-label', '영상 재생')
  await expect.poll(() => video.evaluate(v => v.paused)).toBe(true)

  for (const [heading, kind] of [
    ['더 빠른 확대·축소', 'zoom'], ['수식을 한 덩어리로', 'formula'], ['논문 사이의 연결 강도', 'strength'], ['논문 한눈에 보기', 'brief'],
    ['본문 검색과 라이브러리 질문', 'search'], ['글쓰기 보조', 'writing'], ['관련 연구', 'related'], ['인용 복사·내보내기', 'cite'],
    ['Zotero 동기화', 'zotero'], ['그림·표·수식 AI 설명', 'explain'], ['대화형 AI 답변', 'a2ui'], ['화이트보드', 'whiteboard'],
    ['연구 그래프', 'graph'], ['Paper2Code', 'paper2code'], ['AI 어시스턴트', 'chat'],
  ]) {
    await page.click('#update-onboarding-next')
    await expect(page.locator('#update-onboarding-heading')).toHaveText(heading)
    await expect(video).toHaveAttribute('src', `/update-onboarding/${kind}-ko-dark.webm`)
  }
  // The lists of smaller changes close the tour, this release's first.
  for (const first of ['잘리지 않는 그림·표 미리보기', '번역문 수식 표시', '실시간 답변과 번역', '질문에 쓸 문서 고르기']) {
    await page.click('#update-onboarding-next')
    await expect(page.locator('#update-onboarding-heading')).toHaveText('그 밖에 좋아진 점')
    await expect(page.locator('#update-onboarding-list li').first()).toContainText(first)
  }
  await expect(page.locator('#update-onboarding-next')).toHaveText('시작하기')
  await page.click('#update-onboarding-next')
  await expect(modal).toHaveClass(/hidden/)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('easypaper_update_onboarding_version'))).toBe('5')

  await page.reload()
  await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })
  await page.waitForTimeout(500)
  await expect(modal).toHaveClass(/hidden/)

  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.click('#restart-update-onboarding')
  await expect(modal).not.toHaveClass(/hidden/)
  // The button replays this release only, even for a user who just saw the older slides too.
  await expect(modal.locator('.guide-step')).toHaveCount(5)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('/로 시각화 요청')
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

// A first install has no tour version at all; mockBaseRoutes' seed only fills an empty value.
async function freshInstall(page) {
  await mockBaseRoutes(page, { workspaceSettings: { onboarding_version: 0 } })
  await page.route('**/api/settings/system', route => route.fulfill({ json: {
    read_only: true, available_models: [], trans_provider: 'ollama', trans_model: 'lab-model', chat_provider: 'ollama', chat_model: 'lab-model',
  } }))
  await page.addInitScript(() => {
    if (sessionStorage.getItem('fresh-install')) return
    sessionStorage.setItem('fresh-install', '1')
    localStorage.removeItem('easypaper_update_onboarding_version')
  })
  await page.goto('/index.html')
  await expect(page.locator('#onboarding-modal')).not.toHaveClass(/hidden/)
}
// A server with an assigned model needs no setup, so this is the shortest way to the last step.
async function finishSetup(page, purpose) {
  await page.locator(`[data-purpose-mode="${purpose}"]`).click()
  await page.click('#onboarding-purpose-next-btn')
  await page.locator('#onboarding-fields .onboarding-card').first().click()
  await expect(page.locator('#onboarding-question')).toHaveText('첫 문서를 열 준비가 됐어요')
}
const stored = (page, key) => page.evaluate(key => localStorage.getItem(key), key)

test('설정을 마친 신규 사용자에게 연구 기능을 둘러보게 하고 첫 문서를 연다', async ({ page }) => {
  await freshInstall(page)
  await finishSetup(page, 'research')
  await page.click('#onboarding-action')
  const modal = page.locator('#update-onboarding-modal'), heading = page.locator('#update-onboarding-heading')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(page.locator('#onboarding-modal')).toHaveClass(/hidden/)
  await expect(page.locator('#update-onboarding-title')).toHaveText('EasyPaper 둘러보기')
  await expect(modal.locator('.guide-step')).toHaveCount(9)
  const video = page.locator('#update-onboarding-screen'), next = page.locator('#update-onboarding-next')
  for (const [title, kind] of [
    ['원문과 번역을 나란히', 'viewer'], ['문서 AI 채팅', 'a2ui'], ['그림·표·수식 AI 설명', 'explain'], ['하이라이트와 메모', 'annotate'],
    ['본문 검색과 라이브러리 질문', 'search'], ['논문 한눈에 보기', 'brief'], ['관련 연구', 'related'], ['글쓰기 보조', 'writing'],
  ]) {
    await expect(heading).toHaveText(title)
    await expect(video).toHaveAttribute('src', `/update-onboarding/${kind}-ko-dark.webm`)
    // Every slide needs its recording: a missing file leaves the video without a picture.
    await expect.poll(() => video.evaluate(v => v.videoWidth), { timeout: 8000 }).toBeGreaterThan(0)
    await next.click()
  }
  await expect(page.locator('#update-onboarding-list li')).toHaveCount(7)
  await page.setViewportSize({ width: 1024, height: 720 })
  expect(await page.locator('.update-onboarding-body').evaluate(body => body.scrollHeight - body.clientHeight)).toBeLessThanOrEqual(0)
  await expect(next).toHaveText('첫 문서 열기')
  const chooser = page.waitForEvent('filechooser')
  await next.click()
  await chooser
  await expect(modal).toHaveClass(/hidden/)

  // Neither this tour nor the changes of the installed version come up again.
  await page.reload()
  await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })
  await page.waitForTimeout(500)
  await expect(modal).toHaveClass(/hidden/)
  expect(await stored(page, 'easypaper_update_onboarding_version')).toBe('5')
})

test('일반 문서 사용자에게는 연구 전용 기능을 빼고 보여준다', async ({ page }) => {
  await freshInstall(page)
  await finishSetup(page, 'general')
  await page.click('#onboarding-action')
  const heading = page.locator('#update-onboarding-heading'), titles = []
  await expect(page.locator('#update-onboarding-modal .guide-step')).toHaveCount(6)
  for (let step = 0; step < 6; step += 1) {
    titles.push(await heading.textContent())
    if (step < 5) await page.click('#update-onboarding-next')
  }
  expect(titles).toEqual(['원문과 번역을 나란히', '문서 AI 채팅', '그림·표·수식 AI 설명', '하이라이트와 메모', '본문 검색과 라이브러리 질문', '이런 것도 할 수 있어요'])
  await expect(page.locator('#update-onboarding-list')).toContainText('원문만 읽기')
  await expect(page.locator('#update-onboarding-list')).not.toContainText('Paper2Code')
})

test('설정을 건너뛴 신규 사용자는 다음 실행에 둘러보기를 한 번 보고, 그다음 버전부터 새 기능만 본다', async ({ page }) => {
  await freshInstall(page)
  await page.keyboard.press('Escape')
  const modal = page.locator('#update-onboarding-modal'), title = page.locator('#update-onboarding-title')
  await expect(page.locator('#onboarding-modal')).toHaveClass(/hidden/)
  await expect(modal).toHaveClass(/hidden/)

  await page.reload()
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(title).toHaveText('EasyPaper 둘러보기')
  await page.keyboard.press('Escape')
  await expect(modal).toHaveClass(/hidden/)

  // An update later on: the same dialog now shows changes and starts at the first slide.
  await page.evaluate(() => localStorage.setItem('easypaper_update_onboarding_version', '4'))
  await page.reload()
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(title).toHaveText('새로운 기능')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('/로 시각화 요청')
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
  await expect(page.locator('#update-onboarding-screen')).toHaveAttribute('src', '/update-onboarding/sandbox-ko-light.webm')
})

test('동작 줄이기 설정에서는 마지막 장면에 멈춰 있다가 재생 버튼으로 재생한다', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await seedUnseenTour(page)
  await mockBaseRoutes(page, { workspaceSettings: { preferred_workspace_mode: 'general' } })
  await page.goto('/index.html')
  const modal = page.locator('#update-onboarding-modal')
  await expect(modal).not.toHaveClass(/hidden/)
  // Visuals in AI answers work in both workspace modes, so the slide has no Research-mode note.
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
  // The test server has no Range support, so the seek to the final frame is not asserted here.
  const video = page.locator('#update-onboarding-screen')
  await expect.poll(() => video.evaluate(v => v.readyState >= 2 && v.paused), { timeout: 8000 }).toBe(true)

  const toggle = page.locator('#update-onboarding-toggle')
  await expect(toggle).toHaveAttribute('aria-label', '영상 재생')
  await toggle.click()
  await expect.poll(() => video.evaluate(v => !v.paused && v.currentTime < 5), { timeout: 8000 }).toBe(true)

  // The research graph is Research-only, so General-mode users get the note on its slide.
  for (let step = 0; step < 3; step += 1) await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('논문 사이의 연결 강도')
  await expect(page.locator('#update-onboarding-mode-note')).toBeVisible()
  // Zotero sync works in both modes; the whiteboard has the note again.
  for (let step = 0; step < 6; step += 1) await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('Zotero 동기화')
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
  for (let step = 0; step < 3; step += 1) await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('화이트보드')
  await expect(page.locator('#update-onboarding-mode-note')).toBeVisible()
  // The AI assistant works in both workspace modes, so its slide has no Research-mode note.
  for (let step = 0; step < 3; step += 1) await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('AI 어시스턴트')
  await expect(page.locator('#update-onboarding-mode-note')).toBeHidden()
})

test('이전 소개를 본 사용자에게는 새 슬라이드만 보여준다', async ({ page }) => {
  await seedUnseenTour(page, '4')
  await mockBaseRoutes(page)
  await page.goto('/index.html')
  const modal = page.locator('#update-onboarding-modal')
  await expect(modal).not.toHaveClass(/hidden/)
  await expect(modal.locator('.guide-step')).toHaveCount(5)
  await expect(page.locator('#update-onboarding-heading')).toHaveText('/로 시각화 요청')
  for (const heading of ['더 빠른 확대·축소', '수식을 한 덩어리로', '논문 사이의 연결 강도']) {
    await page.click('#update-onboarding-next')
    await expect(page.locator('#update-onboarding-heading')).toHaveText(heading)
  }
  await page.click('#update-onboarding-next')
  await expect(page.locator('#update-onboarding-heading')).toHaveText('그 밖에 좋아진 점')

  // The list slide replaces the video and its pause button; going back restores both.
  const list = page.locator('#update-onboarding-list'), video = page.locator('#update-onboarding-screen')
  await expect(list.locator('li')).toHaveCount(7)
  await page.setViewportSize({ width: 1024, height: 720 })
  const overflow = () => page.locator('.update-onboarding-body').evaluate(body => body.scrollHeight - body.clientHeight)
  expect(await overflow()).toBeLessThanOrEqual(0)
  await expect(page.locator('#update-onboarding-next')).toHaveText('시작하기')
  await expect(video).toBeHidden()
  await expect(page.locator('#update-onboarding-toggle')).toBeHidden()
  await expect.poll(() => video.evaluate(v => v.paused)).toBe(true)
  await page.click('#update-onboarding-prev')
  await expect(list).toBeHidden()
  await expect(video).toBeVisible()
  await expect.poll(() => video.evaluate(v => !v.paused)).toBe(true)
})
