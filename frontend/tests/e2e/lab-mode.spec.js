import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

for (const role of ['master', 'member']) {
  test(`Lab Mode displays ${role} controls on the connected server`, async ({ page }) => {
    await mockBaseRoutes(page)
    await page.route('**/api/auth/me', route => route.fulfill({ json: { username: 'alice', role, lab_mode: true } }))
    await page.route('**/api/lab/models', route => route.fulfill({ json: { enabled: true, models: [] } }))
    await page.route('**/api/lab/models/events', route => route.fulfill({ contentType: 'text/event-stream', body: ': heartbeat\n\n' }))
    await page.route('**/api/lab/inference', route => route.fulfill({ json: { engine: 'ollama', url: 'http://localhost:11434', models: ['test'], model: 'test' } }))
    await page.route('**/api/inference/servers', route => route.fulfill({ json: { servers: [{ id: 'gpu', name: 'GPU', engine: 'ollama', models: ['test'], model: 'test' }], default_id: 'gpu' } }))
    await page.route('**/api/me/model-settings', route => route.fulfill({ json: {} }))
    await page.route('**/api/lab/users', route => route.fulfill({ json: [{ id: 'member-id', username: '<script>alert(1)</script>', role: 'member', active: true }] }))
    await gotoApp(page)
    await page.evaluate(() => document.dispatchEvent(new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-general' } })))
    await page.locator('#settings-nav-lab').click()
    await expect(page.locator('#tab-lab')).toBeVisible()
    await expect(page.locator('#settings-nav-account + #settings-nav-lab')).toHaveCount(1)
    const openGuide = page.locator('#tab-lab .lab-introduction > button').first()
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await openGuide.click()
    const guide = page.locator('.lab-guide-dialog')
    const next = guide.locator('.lab-guide-footer button').last()
    const nextScene = guide.locator('.lab-guide-controls button').nth(3)
    await expect(guide).toBeVisible()
    const progress = guide.getByRole('list', { name: '설정 단계' })
    const current = progress.locator('[aria-current=step]')
    await expect(progress.getByRole('listitem')).toHaveCount(3)
    await expect(current).toContainText('다운로드 및 설치')
    await expect(guide.locator('.lab-guide-footer button').first()).toBeDisabled()
    await expect(guide.locator('.lab-demo-transcript')).toContainText('install-docker.sh')
    await nextScene.click()
    await expect(guide.locator('.lab-demo-transcript')).toContainText('install-inference.sh')
    while (await nextScene.isEnabled()) await nextScene.click()
    await next.click()
    await expect(current).toContainText('접속 방법 선택')
    await expect(progress.locator('.is-completed')).toHaveCount(1)
    await guide.locator('.lab-guide-footer button').first().click()
    await expect(current).toContainText('다운로드 및 설치')
    await expect(progress.locator('.is-completed')).toHaveCount(0)
    while (await nextScene.isEnabled()) await nextScene.click()
    await next.click()
    await expect(guide.locator('.segmented-control button').first()).toHaveAttribute('aria-pressed', 'true')
    await next.click()
    await expect(current).toContainText('접속 준비')
    await expect(progress.locator('.is-completed')).toHaveCount(2)
    await expect(guide.locator('.lab-demo-transcript')).toContainText('ssh -o ExitOnForwardFailure')
    while (await nextScene.isEnabled()) await nextScene.click()
    await next.click()
    await expect(guide).not.toBeVisible()
    await expect(openGuide).toBeFocused()
    await openGuide.click()
    await expect(current).toContainText('다운로드 및 설치')
    await expect(guide.locator('.lab-guide-controls button').nth(1)).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(guide).not.toBeVisible()
    await expect(page.locator('#lab-personal-form')).toBeHidden()
    await expect(page.locator('#lab-status')).toContainText('alice')
    if (role === 'master') {
      await expect(page.locator('#lab-admin')).toBeVisible()
      const enabled = await page.locator('#lab-enabled').isChecked()
      await page.locator('#lab-mode-form .lab-help-button').first().click()
      await expect(page.locator('#lab-enabled-help')).toBeVisible()
      await expect(page.locator('#lab-enabled')).toBeChecked({ checked: enabled })
      await expect(page.locator('.lab-delete-button')).toHaveCount(1)
      await expect(page.locator('.lab-delete-button')).toHaveCSS('background-color', 'rgb(239, 68, 68)')
      await expect(page.locator('#lab-members')).toContainText('<script>alert(1)</script>')
      await expect(page.locator('#lab-members script')).toHaveCount(0)
    } else {
      await expect(page.locator('#lab-admin')).toBeHidden()
    }
  })
}

test('switching server accounts archives browser drafts outside exported localStorage', async ({ page }) => {
  await mockBaseRoutes(page)
  await page.route('**/api/auth/check', route => route.fulfill({ json: { status: 'authenticated', username: 'bob', account_id: 'bob-id' } }))
  await page.addInitScript(() => {
    if (!localStorage.getItem('__lab_test_seeded')) {
      localStorage.setItem('__lab_test_seeded', '1')
      localStorage.setItem('__easypaper_active_account', 'alice-id')
      localStorage.setItem('easypaper_test_draft', 'Alice private draft')
    }
  })
  await gotoApp(page)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('__easypaper_active_account'))).toBe('bob-id')
  expect(await page.evaluate(() => localStorage.getItem('easypaper_test_draft'))).toBeNull()
  const archived = await page.evaluate(async () => new Promise((resolve, reject) => {
    const open = indexedDB.open('easypaper-account-storage', 1)
    open.onsuccess = () => {
      const request = open.result.transaction('accounts').objectStore('accounts').get('alice-id')
      request.onsuccess = () => { resolve(request.result); open.result.close() }
      request.onerror = () => reject(request.error)
    }
  }))
  expect(archived.easypaper_test_draft).toBe('Alice private draft')
})

test('Lab member personal CLI login polling stops after switching engine', async ({ page }) => {
  await mockBaseRoutes(page)
  await page.route('**/api/auth/me', route => route.fulfill({ json: { username: 'alice', role: 'member', lab_mode: true } }))
  await page.route('**/api/lab/inference', route => route.fulfill({ json: { engine: 'ollama', models: ['test'], model: 'test' } }))
  await page.route('**/api/me/model-settings', route => route.fulfill({ json: { provider: 'codex', model: 'test' } }))
  await page.route('**/api/me/providers/codex/login', route => route.fulfill({ json: { status: 'pending' } }))
  let polls = 0
  await page.route('**/api/me/providers/codex', route => {
    polls += 1
    return route.fulfill({ json: { status: 'pending', instructions: 'Enter code TEST-CODE in your browser' } })
  })
  await gotoApp(page)
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-general' } })))
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-model' } })))
  await page.locator('#lab-cli-login').click()
  await expect(page.locator('#lab-cli-output')).toContainText('TEST-CODE')
  await page.evaluate(() => {
    const select = document.getElementById('lab-personal-provider')
    select.value = 'ollama'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(page.locator('#lab-cli-actions')).toBeHidden()
  const count = polls
  await page.waitForTimeout(2200)
  expect(polls).toBe(count)
})

test('Lab member saves personal models in AI settings and sees errors there', async ({ page }) => {
  await mockBaseRoutes(page)
  await page.route('**/api/auth/me', route => route.fulfill({ json: { username: 'alice', role: 'member', lab_mode: true } }))
  await page.route('**/api/lab/inference', route => route.fulfill({ json: { engine: 'ollama', model: 'test' } }))
  await page.route('**/api/inference/servers', route => route.fulfill({ json: { servers: [{ id: 'gpu', name: 'GPU', engine: 'ollama', models: ['test', 'my-model'], model: 'test' }], default_id: 'gpu' } }))
  let personal = {}
  let fail = false
  await page.route('**/api/me/model-settings', async route => {
    if (route.request().method() === 'PUT') {
      if (fail) return route.fulfill({ status: 400, json: { detail: 'Model unavailable' } })
      personal = route.request().postDataJSON()
    }
    await route.fulfill({ json: personal })
  })
  await gotoApp(page)
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-model' } })))
  await expect(page.locator('#lab-personal-shared-model')).toHaveValue('test')
  await page.locator('#lab-personal-shared-model').selectOption('my-model', { force: true })
  await page.locator('#lab-personal-form button[type=submit]').click()
  await expect.poll(() => personal.model).toBe('my-model')
  await page.locator('#settings-nav-general').click()
  await page.locator('#settings-nav-model').click()
  await expect(page.locator('#lab-personal-shared-model')).toHaveValue('my-model')
  fail = true
  await page.locator('#lab-personal-form button[type=submit]').click()
  await expect(page.locator('#lab-personal-status')).toHaveText('Model unavailable')
  await expect(page.locator('#lab-personal-status')).toBeVisible()
})
