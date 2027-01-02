import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

async function openModelSettings(page, handle) {
  await mockBaseRoutes(page, { documents: [] })
  await page.route('**/api/settings/system', route => handle(route) || route.fallback())
  await gotoApp(page)
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-model' } })))
}

test('settings that could not be loaded are never saved over with form defaults', async ({ page }) => {
  let loads = 0
  let failing = true
  const saves = []
  await openModelSettings(page, route => {
    if (route.request().method() === 'POST') {
      saves.push(route.request().postDataJSON())
      return route.fulfill({ json: { message: 'ok', restarting: false } })
    }
    loads += 1
    return failing ? route.fulfill({ status: 500, json: { detail: 'down' } }) : null
  })
  await expect.poll(() => loads).toBeGreaterThan(0)
  const mail = page.locator('#setting-openalex-mailto')
  const change = () => mail.evaluate(el => { el.value = 'me@example.org'; el.dispatchEvent(new Event('change', { bubbles: true })) })

  await change()
  await expect(page.locator('#toast.error')).toBeVisible()
  expect(saves).toEqual([])

  // The failed attempt loaded the settings again, so the next change is saved on top of real values.
  failing = false
  await change()
  await expect(mail).toHaveValue('')  // the stored value is in the form
  await change()
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0].openalex_mailto).toBe('me@example.org')
})

test('a failed API key removal is not reported as saved', async ({ page }) => {
  await openModelSettings(page, route => (route.request().method() === 'POST'
    ? route.fulfill({ status: 500, json: { detail: 'refused' } })
    : null))
  await page.evaluate(() => {
    window.__toasts = []
    const toast = document.getElementById('toast')
    new MutationObserver(() => window.__toasts.push(toast.className)).observe(toast, { attributes: true })
  })
  await page.locator('[data-api-key-delete="openai"]').evaluate(el => el.click())
  await expect.poll(() => page.evaluate(() => window.__toasts.length)).toBeGreaterThan(0)
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => window.__toasts.filter(name => /success/.test(name)))).toEqual([])
  await expect(page.locator('#setting-openai-key')).toHaveAttribute('data-delete-requested', 'false')
})

test('a save sends only what changed here, so choices from another window survive', async ({ page }) => {
  const saves = []
  await page.route('**/api/availability', route => route.fulfill({ json: { antigravity: false, claude_code: true, codex: true } }))
  await openModelSettings(page, route => {
    if (route.request().method() === 'POST') {
      saves.push(route.request().postDataJSON())
      return route.fulfill({ json: { message: 'ok', restarting: false } })
    }
    return route.fulfill({ json: {
      ollama_host: 'http://localhost:11434', available_models: [], api_keys: {}, openalex_mailto: '',
      default_ai_provider: 'claude_code', default_ai_model: 'opus|high',
      trans_provider: 'claude_code', trans_model: 'opus|high',
      chat_provider: 'codex', chat_model: 'gpt-5.4|high',
      analysis_provider: 'codex', analysis_model: 'gpt-5.4|high',
      pdf_parser_engine: 'pdfplumber',
    } })
  })
  const mail = page.locator('#setting-openalex-mailto')
  await expect(page.locator('#setting-ollama-host')).toHaveValue('http://localhost:11434')
  const change = value => mail.evaluate((el, value) => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })) }, value)
  // Until a save is answered, the next one sends its fields again. The app notes the answer under this key.
  const answered = () => expect.poll(() => page.evaluate(key => {
    const value = localStorage.getItem(key)
    localStorage.removeItem(key)
    return value
  }, 'easypaper_easy_english_model_revision')).not.toBeNull()
  await change('me@example.org')
  await expect.poll(() => saves.length).toBe(1)
  expect(saves[0]).toEqual({ openalex_mailto: 'me@example.org' })
  await answered()

  // Translation follows the default model, chat does not.
  const picker = page.locator('#setting-default-ai-provider')
  await picker.locator('.provider-picker-btn').click()
  await picker.locator('.picker-model-item', { hasText: 'Sonnet' }).first().click()
  await expect.poll(() => saves.length).toBe(2)
  expect(Object.keys(saves[1]).sort()).toEqual([
    'default_ai_model', 'default_ai_provider', 'trans_model', 'trans_provider'])
  expect(saves[1].trans_model).toBe(saves[1].default_ai_model)

  await answered()
  await change('you@example.org')
  await expect.poll(() => saves.length).toBe(3)
  expect(saves[2]).toEqual({ openalex_mailto: 'you@example.org' })
})

test('an open settings screen shows what another window or device saved, but keeps unsaved input', async ({ page }) => {
  const system = {
    ollama_host: 'http://localhost:11434', available_models: [], api_keys: {}, openalex_mailto: 'old@example.org',
    default_ai_provider: 'claude_code', default_ai_model: 'opus|high', trans_provider: 'claude_code', trans_model: 'opus|high',
    chat_provider: 'claude_code', chat_model: 'opus|high', pdf_parser_engine: 'pdfplumber',
    default_prompt_template: 'Translate {{TEXT}} {{RULES_TEXT}}', translation_prompt_template: '',
  }
  let loads = 0
  await page.route('**/api/availability', route => route.fulfill({ json: { antigravity: true, claude_code: true, codex: true } }))
  await openModelSettings(page, route => {
    if (route.request().method() === 'POST') return route.fulfill({ json: { message: 'ok', restarting: false } })
    loads += 1
    return route.fulfill({ json: system })
  })
  const mail = page.locator('#setting-openalex-mailto')
  const chatModel = page.locator('#setting-chat-provider .provider-picker-btn')
  await expect(mail).toHaveValue('old@example.org')
  await expect(chatModel).toContainText('Opus')

  // Another window of this browser saves.
  Object.assign(system, { openalex_mailto: 'new@example.org', chat_model: 'sonnet|high' })
  await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'easypaper_easy_english_model_revision' })))
  await expect(mail).toHaveValue('new@example.org')
  await expect(chatModel).toContainText('Sonnet')

  // Another device saves; this window notices when the reader comes back to it.
  system.openalex_mailto = 'device@example.org'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(mail).toHaveValue('device@example.org')

  // Text that is not saved yet stays.
  await mail.evaluate(el => { el.value = 'typing@exam' })
  system.openalex_mailto = 'other@example.org'
  let before = loads
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => loads).toBeGreaterThan(before)
  await page.waitForTimeout(300)
  await expect(mail).toHaveValue('typing@exam')
  await mail.evaluate(el => { el.value = 'device@example.org' })

  const rule = page.locator('#setting-prompt-template [data-role="input"]')
  await rule.evaluate(el => { el.value = 'Keep names' })
  before = loads
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(() => loads).toBeGreaterThan(before)
  await page.waitForTimeout(300)
  await expect(rule).toHaveValue('Keep names')
  await expect(mail).toHaveValue('device@example.org')
  await rule.evaluate(el => { el.value = '' })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(mail).toHaveValue('other@example.org')

  // A closed settings screen asks for nothing.
  await page.evaluate(() => document.getElementById('settings-modal').classList.add('hidden'))
  before = loads
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.waitForTimeout(300)
  expect(loads).toBe(before)
})
