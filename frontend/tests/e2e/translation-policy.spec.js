import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

test('연구와 일반 문서 워크스페이스의 번역 모드를 따로 저장한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await page.route('**/api/document-types', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ modes: [
      { value: 'research', types: [{ value: 'research_paper', mode: 'research', label: '연구 논문' }] },
      { value: 'general', types: [{ value: 'other', mode: 'general', label: '기타 문서' }] },
    ] }),
  }))
  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_translation_mode_research', 'pane')
    localStorage.setItem('easypaper_translation_mode_general', 'scroll')
  })

  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-translation"]').click()
  await expect(page.locator('#setting-translation-mode')).toHaveValue('pane')
  await expect(page.locator("#settings-mode-badge")).toHaveText("연구 모드")
  await expect(page.locator("#setting-translation-mode-scope")).toHaveCount(0)
  await page.locator('#close-settings-btn').click()

  await page.locator('#workspace-mode-switch [data-workspace-mode="general"]').click()
  await expect(page.locator('.dash-root.is-general')).toBeVisible()
  await page.locator('#sidebar-settings-btn').click()
  await expect(page.locator('#settings-modal')).toBeVisible()
  await page.locator('[data-tab="tab-translation"]').click()
  await expect(page.locator('#setting-translation-mode')).toHaveValue('scroll')
  await expect(page.locator("#setting-translation-mode-scope")).toHaveCount(0)
  await expect(page.locator("#settings-mode-badge")).toHaveText("일반 문서 모드")
  await page.locator("#setting-translation-mode").selectOption("auto")
  await page.locator('#close-settings-btn').click()

  await page.locator('#workspace-mode-switch [data-workspace-mode="research"]').click()
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-translation"]').click()
  await expect(page.locator('#setting-translation-mode')).toHaveValue('pane')
  expect(await page.evaluate(() => localStorage.getItem('easypaper_translation_mode_general'))).toBe('auto')
})

test('설정 화면이 현재 워크스페이스 모드의 값과 항목 구성을 보여준다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem('easypaper_style', 'literal')
    localStorage.setItem('easypaper_ignore_table', 'false')
  })

  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-translation"]').click()
  await expect(page.locator("#settings-mode-badge")).toHaveText("연구 모드")
  await expect(page.locator('#setting-trans-style')).toHaveValue('literal')
  await expect(page.locator('#setting-ignore-table')).not.toBeChecked()
  await page.locator('[data-tab="tab-viewer"]').click()
  await expect(page.locator('#setting-disable-citation-overlay').locator('..')).toBeVisible()

  await page.locator('#close-settings-btn').click()
  await expect(page.locator('#settings-modal')).toBeHidden()
  await page.locator('#workspace-mode-switch [data-workspace-mode="general"]').click()
  await expect(page.locator('.dash-root.is-general')).toBeVisible()
  await page.locator('#sidebar-settings-btn').click()
  await expect(page.locator('#settings-modal')).toBeVisible()
  await page.locator('[data-tab="tab-translation"]').click()
  await expect(page.locator("#settings-mode-badge")).toHaveText("일반 문서 모드")
  await expect(page.locator('#setting-trans-style')).toHaveValue('natural')
  await expect(page.locator('#setting-translation-mode')).toHaveValue('scroll')
  await expect(page.locator('#setting-ignore-table')).not.toBeChecked()
  await expect(page.locator("#settings-mode-badge")).toHaveText("일반 문서 모드")
  await expect(page.locator('#setting-disable-citation-overlay').locator('..')).toBeHidden()
  await page.locator('[data-tab="tab-automation"]').click()
  await expect(page.locator('#settings-keywords-label')).toHaveText('고급 어휘 자동 생성')
  await expect(page.locator('#setting-disable-suggested-questions').locator('..')).toBeVisible()
  await expect(page.locator('#settings-nav-automation')).toHaveText('AI 자동 생성')

  await page.locator('[data-tab="tab-translation"]').click()
  await page.locator('#setting-trans-style').selectOption('summary')
  await page.locator('#setting-ignore-table').locator('..').click()
  expect(await page.evaluate(() => localStorage.getItem('easypaper_ignore_table_general'))).toBe('true')

  await page.locator('#close-settings-btn').click()
  await expect(page.locator('#settings-modal')).toBeHidden()
  await page.locator('#workspace-mode-switch [data-workspace-mode="research"]').click()
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('[data-tab="tab-translation"]').click()
  await expect(page.locator("#settings-mode-badge")).toHaveText("연구 모드")
  await expect(page.locator('#setting-trans-style')).toHaveValue('literal')
  await expect(page.locator('#setting-ignore-table')).not.toBeChecked()
})

test('번역 범위 선택에서 문서 전체 페이지 목록을 잡 API에 전달한다', async ({ page }) => {
  const doc = {
    id: 'doc-scope', filename: 'Scope.pdf', total_pages: 1,
    metadata: { title: 'Scoped translation' }, translated_pages: [],
  }
  let restartPayload = null

  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-scope/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/jobs/doc-scope/restart', route => {
    restartPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ job: { status: 'running', total_pages: 1, target_pages: [1] } }),
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc-scope' })
  await expect(activeReader(page).locator('#viewer-screen')).toHaveClass(/active/)
  await activeReader(page).locator('#toolbar-kebab-btn').click()
  await activeReader(page).locator('#translation-scope-btn').click()
  await activeReader(page).locator('.translation-scope-modal [data-scope="all"]').click()

  await expect.poll(() => restartPayload).not.toBeNull()
  expect(restartPayload.page_numbers).toEqual([1])
})

test('워크스페이스 모드별 테마와 강조색을 독립적으로 적용한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await page.addInitScript(() => {
    if (localStorage.getItem('easypaper_custom_themes_v1')) return
    localStorage.setItem('easypaper_theme_research', 'light')
    localStorage.setItem('easypaper_theme_general', 'dark')
    localStorage.setItem('easypaper_accent_color_research', '#e0677a')
    localStorage.setItem('easypaper_accent_color_general', '#1c9c6b')
  })
  await gotoApp(page)

  await expect(page.locator('body')).toHaveClass(/light-theme/)
  expect(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent-mid').trim())).toBe('#e0677a')

  await page.locator('#workspace-mode-switch [data-workspace-mode="general"]').click()
  await expect(page.locator('.dash-root.is-general')).toBeVisible()
  await expect(page.locator('body')).not.toHaveClass(/light-theme/)
  expect(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent-mid').trim())).toBe('#1c9c6b')

  await page.locator('#sidebar-theme-toggle-btn').click()
  expect(await page.evaluate(() => localStorage.getItem('easypaper_theme_general'))).toBe('light')
  await page.locator('#sidebar-settings-btn').click()
  await expect(page.locator('#settings-modal')).toBeVisible()
  await expect(page.locator("#settings-mode-badge")).toHaveText("일반 문서 모드")
  await expect(page.locator("#settings-theme-scope")).toHaveCount(0)
  await page.locator('[data-group=accent] summary').click()
  await page.locator('[data-color-token="accent-mid"]').fill('#5457b8')
  await page.locator('[data-theme-apply]').click()
  expect(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent-mid').trim())).toBe('#5457b8')

  await page.locator('#close-settings-btn').click()
  await page.locator('#workspace-mode-switch [data-workspace-mode="research"]').click()
  await expect(page.locator('body')).toHaveClass(/light-theme/)
  expect(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent-mid').trim())).toBe('#e0677a')
  await page.reload()
  await page.locator('#workspace-mode-switch [data-workspace-mode="general"]').click()
  // Both modes are light by now, so only the accent shows that the switch is done.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--accent-mid').trim())).toBe('#5457b8')
  await expect(page.locator('body')).toHaveClass(/light-theme/)
})

test('버튼을 누르고 있는 동안 페이지 문구를 불러와도 클릭이 사라지지 않는다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await gotoApp(page)
  const general = page.locator('#workspace-mode-switch [data-workspace-mode="general"]')
  const label = await general.evaluateHandle(button => button.firstChild)
  await general.hover()
  await page.mouse.down()
  // Opening a page translates the whole document again.
  await page.evaluate(() => { location.hash = '#notes' })
  await expect(page.locator('#page-notes')).toHaveClass(/active/)
  await page.mouse.up()
  // WebKit sends no click when the text under the pointer was replaced meanwhile.
  await expect(page.locator('body')).toHaveAttribute('data-workspace-mode', 'general')
  expect(await general.evaluate((button, node) => button.firstChild === node, label)).toBe(true)
})

test('설정 모달을 빠르게 다시 열어도 열린 상태를 유지한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await expect(page.locator('#settings-modal')).toBeVisible()
  await page.locator('#close-settings-btn').click()
  await page.locator('#sidebar-settings-btn').click()
  await page.waitForTimeout(350)
  await expect(page.locator('#settings-modal')).toBeVisible()
})

test('설정 카테고리를 키보드로 전환하고 좁은 화면에서 상단 메뉴로 배치한다', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })
  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()

  const categoryButtons = page.locator('.settings-nav .tab-btn')
  await expect(categoryButtons).toHaveCount(11)
  await expect(page.locator('#settings-nav-shortcuts')).toHaveText('단축키')
  await expect(page.locator('#settings-nav-general')).toHaveAttribute('aria-selected', 'true')

  await expect(page.locator('.settings-nav-group-label')).toHaveText(['읽기', 'AI·번역', '관리'])
  await page.locator('#settings-nav-general').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('#settings-nav-viewer')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('#settings-nav-shortcuts')).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('#settings-nav-translation')).toBeFocused()
  await expect(page.locator('#settings-nav-translation')).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('#tab-translation .settings-category-header h3')).toHaveText('번역')
  await expect(page.locator('#tab-translation')).toBeVisible()
  await expect(page.locator('#setting-target-lang')).toBeVisible()

  await page.setViewportSize({ width: 600, height: 800 })
  await expect.poll(() => page.locator('.settings-nav').evaluate(element => getComputedStyle(element).flexDirection)).toBe('row')
  await expect(page.locator('.settings-nav')).toHaveAttribute('aria-orientation', 'horizontal')
  await expect(page.locator('.settings-content')).toBeVisible()
})
