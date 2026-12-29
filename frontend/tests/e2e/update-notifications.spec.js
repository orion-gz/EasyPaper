import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

async function mockUpdateEndpoints(page, {
  postUpdateShow,
  updateAvailable,
  developerComment = '',
  developerComments,
  postUpdateDeveloperComment = '',
  postUpdateDeveloperComments,
}) {
  await page.route('**/api/settings/update-check-config', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ interval: body.interval, last_checked_at: null }) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ interval: 'weekly', last_checked_at: null }) })
  })
  await page.route('**/api/settings/update-check', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      ok: true, current_version: 'abc1234', current_version_date: '2026-07-15',
      latest_version: 'def5678', latest_version_date: '2026-07-21', update_available: updateAvailable,
      changelog: updateAvailable ? [
        { sha: 'def5678', subject: 'feat: 새 기능 추가' },
        { sha: 'aaa1111', subject: 'fix: 버그 수정' },
      ] : [],
      developer_comment: updateAvailable ? developerComment : '',
      ...(developerComments !== undefined ? { developer_comments: updateAvailable ? developerComments : [] } : {}),
    }),
  }))
  await page.route('**/api/settings/post-update-notice', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      show: postUpdateShow, version: 'abc1234', version_date: '2026-07-15',
      changelog: postUpdateShow ? [{ sha: 'aaa', subject: 'fix: 세션 토큰 서명 키 취약점 수정' }] : [],
      developer_comment: postUpdateShow ? postUpdateDeveloperComment : '',
      ...(postUpdateDeveloperComments !== undefined ? { developer_comments: postUpdateShow ? postUpdateDeveloperComments : [] } : {}),
    }),
  }))
}

test('방금 업데이트된 직후에는 완료 안내만 뜨고, 새 업데이트 확인 팝업과 겹치지 않는다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: true, updateAvailable: true })
  await gotoApp(page, { navigateToLibrary: false })
  await page.waitForTimeout(1000)

  await expect(page.locator('#update-complete-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-available-modal')).toHaveClass(/hidden/)
  await expect(page.locator('#update-complete-version-line')).toHaveText('버전 2026-07-15 · abc1234로 업데이트되었습니다.')

  await page.click('#update-complete-confirm-btn')
  await expect(page.locator('#update-complete-modal')).toHaveClass(/hidden/)
})

test('방금 업데이트되지 않았고 새 업데이트가 있으면 변경 로그 팝업이 뜬다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: true })
  await gotoApp(page, { navigateToLibrary: false })
  await page.waitForTimeout(1000)

  await expect(page.locator('#update-complete-modal')).toHaveClass(/hidden/)
  await expect(page.locator('#update-available-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-available-version-line')).toHaveText('2026-07-15 · abc1234 → 2026-07-21 · def5678')
  await expect(page.locator('#update-available-changelog')).toContainText('feat: 새 기능 추가')
  await expect(page.locator('#update-available-changelog')).toContainText('fix: 버그 수정')

  await page.click('#update-available-later-btn')
  await expect(page.locator('#update-available-modal')).toHaveClass(/hidden/)
})

test('업데이트도 없고 방금 업데이트되지도 않았으면 아무 팝업도 뜨지 않는다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: false })
  await gotoApp(page, { navigateToLibrary: false })
  await page.waitForTimeout(1000)

  await expect(page.locator('#update-complete-modal')).toHaveClass(/hidden/)
  await expect(page.locator('#update-available-modal')).toHaveClass(/hidden/)
})

test('설정 화면에서 업데이트 확인 버튼을 누르면 새 업데이트가 있을 때만 변경 로그가 표시되고 실행 버튼이 활성화된다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: true })
  // 이 테스트는 설정 화면의 수동 확인/실행 버튼만 검증한다 - 자동 백그라운드
  // 확인 팝업이 함께 뜨면 설정 모달 클릭을 가로채므로 꺼둔다.
  await page.route('**/api/settings/update-check-config', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ interval: 'never', last_checked_at: null }),
  }))

  await gotoApp(page)
  await page.waitForTimeout(600)
  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(400)

  // 확인 전에는 실행 버튼이 비활성 상태여야 한다
  await expect(page.locator('#system-update-run-btn')).toBeDisabled()
  await expect(page.locator('#system-update-changelog-box')).toHaveClass(/hidden/)

  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)

  await expect(page.locator('#system-update-changelog-box')).not.toHaveClass(/hidden/)
  await expect(page.locator('#system-update-version-line')).toHaveText('2026-07-15 · abc1234 → 2026-07-21 · def5678')
  await expect(page.locator('#system-update-changelog')).toContainText('feat: 새 기능 추가')
  await expect(page.locator('#system-update-changelog')).toContainText('fix: 버그 수정')
  await expect(page.locator('#system-update-run-btn')).toBeEnabled()
  await expect(page.locator('#system-update-status')).toHaveText('새 업데이트가 있습니다.')
})

test('설정 화면에서 업데이트 확인 결과 이미 최신 버전이면 실행 버튼이 계속 비활성 상태로 남는다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: false })

  await gotoApp(page)
  await page.waitForTimeout(600)
  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(400)

  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)

  await expect(page.locator('#system-update-status')).toHaveText('이미 최신 버전입니다.')
  await expect(page.locator('#system-update-run-btn')).toBeDisabled()
  await expect(page.locator('#system-update-changelog-box')).toHaveClass(/hidden/)
})

test('업데이트 실행 후 확인을 다시 누르지 않고는 실행 버튼을 다시 활성화할 수 없다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: true })
  await page.route('**/api/settings/update-check-config', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ interval: 'never', last_checked_at: null }),
  }))

  await gotoApp(page)
  await page.waitForTimeout(600)
  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(400)

  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)
  await expect(page.locator('#system-update-run-btn')).toBeEnabled()

  // 다시 확인을 누르면(예: 그 사이 최신 버전이 됐다고 가정) 실행 버튼이 다시 비활성화된다
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: false })
  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)
  await expect(page.locator('#system-update-run-btn')).toBeDisabled()
})

test('설정 화면에서 업데이트 확인 주기를 변경하면 저장된다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: false })

  let savedInterval = null
  await page.route('**/api/settings/update-check-config', async route => {
    if (route.request().method() === 'POST') {
      savedInterval = route.request().postDataJSON().interval
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ interval: savedInterval, last_checked_at: null }) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ interval: 'weekly', last_checked_at: null }) })
  })

  await gotoApp(page)
  await page.waitForTimeout(600)
  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(400)

  await expect(page.locator('#setting-update-check-interval')).toHaveValue('weekly')
  await page.selectOption('#setting-update-check-interval', 'never')
  await page.waitForTimeout(300)

  expect(savedInterval).toBe('never')
})

test('현재 버전 텍스트를 클릭하면 CHANGELOG.md 전체 내용을 보여주는 팝업이 뜬다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: false })
  await page.route('**/api/settings/changelog', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ version: 'abc1234', version_date: '2026-07-22', content: '# Changelog\n\n## 2026-07-22\n\n- feat: 새 기능 추가 (#110)\n- fix: 버그 수정 (#111)\n' }),
  }))

  await gotoApp(page)
  await page.waitForTimeout(600)
  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(400)

  await expect(page.locator('#current-version-label')).toHaveText('현재 버전: 2026-07-22 · abc1234')
  await expect(page.locator('#full-changelog-modal')).toHaveClass(/hidden/)
  await page.click('#current-version-label')
  await expect(page.locator('#full-changelog-modal')).not.toHaveClass(/hidden/)

  await expect(page.locator('#full-changelog-content h2').first()).toHaveText('2026-07-22')
  await expect(page.locator('#full-changelog-content')).toContainText('새 기능 추가')
  await expect(page.locator('#full-changelog-content')).toContainText('버그 수정')

  await page.click('#full-changelog-close-btn')
  await expect(page.locator('#full-changelog-modal')).toHaveClass(/hidden/)
})

test('Docker 등 Git 미지원 배포(system_update_supported=false)에서는 시스템 업데이트 섹션을 숨기고 자동 확인을 생략한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await page.route('**/api/auth/check', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'authenticated', username: 'admin', is_admin: true, system_update_supported: false, boot_id: 'boot-1' }),
  }))
  let updateChecked = false
  await page.route('**/api/settings/update-check', route => {
    updateChecked = true
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, update_available: false, changelog: [] }) })
  })

  await gotoApp(page)
  await page.waitForTimeout(600)
  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(300)

  await expect(page.locator('#system-update-section')).toHaveClass(/hidden/)
  expect(updateChecked).toBe(false)
})

test('업데이트 실행 API가 500 HTTP 오류를 반환하면 재시작으로 오판하지 않고 실제 오류 메시지를 표시한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: true })
  await page.route('**/api/settings/update-check-config', route => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ interval: 'never', last_checked_at: null }),
  }))
  await page.route('**/api/settings/update', route => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ detail: '내부 서버 빌드 오류' }),
  }))

  await gotoApp(page)
  await page.waitForTimeout(600)
  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(300)

  await page.click('#system-update-check-btn')
  await expect(page.locator('#system-update-run-btn')).toBeEnabled()

  await page.click('#system-update-run-btn')
  await page.click('.custom-confirm-modal .confirm-btn')
  await page.waitForTimeout(400)

  await expect(page.locator('#system-update-status')).toContainText('내부 서버 빌드 오류')
  await expect(page.locator('#system-update-status')).not.toContainText('서버 재시작을 감지했습니다')
  await expect(page.locator('#system-update-run-btn')).toBeEnabled()
})

test('웹 업데이트 팝업과 설정 화면에서 개발자 코멘트가 있으면 표시하고 없으면 숨긴다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, {
    postUpdateShow: false,
    updateAvailable: true,
    developerComment: '이번 업데이트는 번역 속도를 크게 개선했습니다!',
  })

  await gotoApp(page, { navigateToLibrary: false })
  await page.waitForTimeout(800)

  await expect(page.locator('#update-available-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-available-dev-comment')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-available-dev-comment-text')).toHaveText('이번 업데이트는 번역 속도를 크게 개선했습니다!')
  await page.click('#update-available-later-btn')

  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(300)

  await expect(page.locator('#system-update-dev-comment')).toHaveClass(/hidden/)
  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)

  await expect(page.locator('#system-update-dev-comment')).not.toHaveClass(/hidden/)
  await expect(page.locator('#system-update-dev-comment-text')).toHaveText('이번 업데이트는 번역 속도를 크게 개선했습니다!')

  // 코멘트가 비어 있는 응답이면 즉시 숨긴다
  await mockUpdateEndpoints(page, { postUpdateShow: false, updateAvailable: true, developerComment: '' })
  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)
  await expect(page.locator('#system-update-dev-comment')).toHaveClass(/hidden/)
})

test('웹 업데이트 완료 모달에서도 개발자 코멘트가 있으면 표시하고 없으면 숨긴다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, {
    postUpdateShow: true,
    updateAvailable: false,
    postUpdateDeveloperComment: '업데이트해 주셔서 감사합니다!',
  })

  await gotoApp(page, { navigateToLibrary: false })
  await page.waitForTimeout(800)

  await expect(page.locator('#update-complete-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-complete-dev-comment')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-complete-dev-comment-text')).toHaveText('업데이트해 주셔서 감사합니다!')
})

test('Tauri 데스크탑 업데이트 팝업과 설정 화면에서 개발자 코멘트를 표시·숨김 처리한다', async ({ page }) => {
  await page.addInitScript(() => {
    if (window.parent !== window) return
    localStorage.setItem('easypaper_tauri_update_check_interval', 'daily')
    localStorage.removeItem('easypaper_tauri_update_last_checked_at')
    const callbacks = new Map()
    let callbackId = 0
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: cb => { callbacks.set(++callbackId, cb); return callbackId },
      invoke: async (command) => {
        if (command === 'plugin:app|version') return '1.6.8'
        if (command === 'plugin:updater|check') {
          return { rid: 1, currentVersion: '1.6.8', version: '1.6.9', body: '## 변경 사항\n- 데스크탑 안정성 개선' }
        }
        return null
      },
    }
  })

  await mockBaseRoutes(page, { documents: [] })
  let devComment = '데스크탑 1.6.9에서 메모리 사용량을 줄였어요.'
  await page.route('**/api/settings/update-developer-comment*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ comment: devComment }),
  }))

  await gotoApp(page, { navigateToLibrary: false })
  await page.waitForTimeout(800)

  await expect(page.locator('#update-available-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-available-version-line')).toHaveText('v1.6.8 → v1.6.9')
  await expect(page.locator('#update-available-dev-comment')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-available-dev-comment-text')).toHaveText(devComment)
  await page.click('#update-available-later-btn')

  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(300)

  await expect(page.locator('#tauri-update-dev-comment')).not.toHaveClass(/hidden/)
  await expect(page.locator('#tauri-update-dev-comment-text')).toHaveText(devComment)

  // 코멘트가 비어 있으면 숨김 처리
  devComment = ''
  await page.click('#tauri-update-check-btn')
  await page.waitForTimeout(300)
  await expect(page.locator('#tauri-update-notes-box')).not.toHaveClass(/hidden/)
  await expect(page.locator('#tauri-update-dev-comment')).toHaveClass(/hidden/)
})

test('웹 업데이트 팝업과 설정 화면에서 여러 버전의 개발자 코멘트를 표시하고 단일·숨김 상태로 전환한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await mockUpdateEndpoints(page, {
    postUpdateShow: false,
    updateAvailable: true,
    developerComment: 'v1.7.2: <img src=x onerror=window.__devCommentXss=1>\nv1.7.1: AI 패널을 개선했어요.',
    developerComments: [
      { version: '1.7.2', comment: '<img src=x onerror=window.__devCommentXss=1>' },
      { version: '1.7.1', comment: 'AI 패널을 개선했어요.' },
    ],
  })

  await gotoApp(page, { navigateToLibrary: false })
  await page.waitForTimeout(800)

  await expect(page.locator('#update-available-modal')).not.toHaveClass(/hidden/)
  await expect(page.locator('#update-available-dev-comment')).not.toHaveClass(/hidden/)
  const modalItems = page.locator('#update-available-dev-comment-text .update-dev-comment-item')
  await expect(modalItems).toHaveCount(2)
  await expect(modalItems.nth(0).locator('.update-dev-comment-version')).toHaveText('v1.7.2')
  await expect(modalItems.nth(0).locator('.update-dev-comment-item-text')).toHaveText('<img src=x onerror=window.__devCommentXss=1>')
  await expect(modalItems.nth(1).locator('.update-dev-comment-version')).toHaveText('v1.7.1')
  await expect(modalItems.nth(1).locator('.update-dev-comment-item-text')).toHaveText('AI 패널을 개선했어요.')
  expect(await page.evaluate(() => window.__devCommentXss)).toBeUndefined()
  await page.click('#update-available-later-btn')

  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(300)
  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)

  const settingsItems = page.locator('#system-update-dev-comment-text .update-dev-comment-item')
  await expect(settingsItems).toHaveCount(2)

  // 단일 버전 응답으로 바뀌면 목록 DOM이 깨끗이 비워지고 평문 1줄로 표시된다
  await mockUpdateEndpoints(page, {
    postUpdateShow: false,
    updateAvailable: true,
    developerComment: '단일 버전 코멘트',
    developerComments: [{ version: '1.7.2', comment: '단일 버전 코멘트' }],
  })
  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)
  await expect(settingsItems).toHaveCount(0)
  await expect(page.locator('#system-update-dev-comment-text')).toHaveText('단일 버전 코멘트')

  // 빈 목록 응답이면 숨김 처리된다
  await mockUpdateEndpoints(page, {
    postUpdateShow: false,
    updateAvailable: true,
    developerComment: '',
    developerComments: [],
  })
  await page.click('#system-update-check-btn')
  await page.waitForTimeout(300)
  await expect(page.locator('#system-update-dev-comment')).toHaveClass(/hidden/)
})

test('Tauri 데스크탑 업데이트 확인 시 현재·대상 버전을 전달해 여러 버전의 개발자 코멘트를 표시한다', async ({ page }) => {
  await page.addInitScript(() => {
    if (window.parent !== window) return
    localStorage.setItem('easypaper_tauri_update_check_interval', 'daily')
    localStorage.removeItem('easypaper_tauri_update_last_checked_at')
    const callbacks = new Map()
    let callbackId = 0
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: cb => { callbacks.set(++callbackId, cb); return callbackId },
      invoke: async (command) => {
        if (command === 'plugin:app|version') return '1.6.8'
        if (command === 'plugin:updater|check') {
          return { rid: 1, currentVersion: '1.6.8', version: '1.7.0', body: '## 변경 사항\n- 누적 업데이트' }
        }
        return null
      },
    }
  })

  await mockBaseRoutes(page, { documents: [] })
  const requestedParams = []
  await page.route('**/api/settings/update-developer-comment*', route => {
    const url = new URL(route.request().url())
    requestedParams.push({
      from_version: url.searchParams.get('from_version'),
      to_version: url.searchParams.get('to_version'),
    })
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        comment: 'v1.7.0: 1.7.0 코멘트\nv1.6.9: 1.6.9 코멘트',
        comments: [
          { version: '1.7.0', comment: '1.7.0 코멘트' },
          { version: '1.6.9', comment: '1.6.9 코멘트' },
        ],
      }),
    })
  })

  await gotoApp(page, { navigateToLibrary: false })
  await expect(page.locator('#update-available-modal')).not.toHaveClass(/hidden/)

  expect(requestedParams).toEqual([{ from_version: '1.6.8', to_version: '1.7.0' }])
  const modalItems = page.locator('#update-available-dev-comment-text .update-dev-comment-item')
  await expect(modalItems).toHaveCount(2)
  await expect(modalItems.nth(0).locator('.update-dev-comment-version')).toHaveText('v1.7.0')
  await expect(modalItems.nth(0).locator('.update-dev-comment-item-text')).toHaveText('1.7.0 코멘트')
  await expect(modalItems.nth(1).locator('.update-dev-comment-version')).toHaveText('v1.6.9')
  await expect(modalItems.nth(1).locator('.update-dev-comment-item-text')).toHaveText('1.6.9 코멘트')
  await page.click('#update-available-later-btn')

  await page.click('#sidebar-settings-btn')
  await page.click('.tab-btn[data-tab="tab-info"]')
  await page.waitForTimeout(300)

  const settingsItems = page.locator('#tauri-update-dev-comment-text .update-dev-comment-item')
  await expect(settingsItems).toHaveCount(2)
  await expect(settingsItems.nth(0).locator('.update-dev-comment-version')).toHaveText('v1.7.0')
  await expect(settingsItems.nth(1).locator('.update-dev-comment-version')).toHaveText('v1.6.9')
})
