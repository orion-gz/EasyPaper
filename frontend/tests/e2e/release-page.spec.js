import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'

// The release page (website/) is a static site; serve it from disk under the same sub-path as GitHub Pages.
const SITE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../website')
const SITE = 'https://site.test/EasyPaper/'
const API = 'https://api.github.com/repos/orion-gz/EasyPaper/releases/latest'
const FALLBACK = 'https://github.com/orion-gz/EasyPaper/releases/latest'
const RELEASE = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/release-latest.json'), 'utf8'))
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.json': 'application/json' }

const UA = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
}

async function serveSite(page, { release = RELEASE, status = 200 } = {}) {
  const hits = { api: 0 }
  await page.route(`${SITE}**`, route => {
    const relative = decodeURIComponent(new URL(route.request().url()).pathname.slice('/EasyPaper/'.length)) || 'index.html'
    const file = path.join(SITE_DIR, relative)
    if (!file.startsWith(SITE_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: '' })
    // Clips are large; an empty body is enough for src assertions.
    if (file.endsWith('.mp4')) return route.fulfill({ status: 200, contentType: 'video/mp4', body: '' })
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) })
  })
  await page.route(API, route => {
    hits.api += 1
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(status === 200 ? release : { message: 'API rate limit exceeded' }) })
  })
  return hits
}

const primary = page => page.locator('#download-primary')

test.describe('windows', () => {
  test.use({ userAgent: UA.windows })
  test('windows gets the setup exe', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(primary(page)).toHaveAttribute('href', /_x64-setup\.exe$/)
    await expect(page.locator('#download-version')).toContainText('1.6.9')
    await expect(page.locator('#download-other a[data-asset$="_x64_en-US.msi"]')).toHaveCount(1)
  })
})

test.describe('mac', () => {
  test.use({ userAgent: UA.mac })
  test('mac shows the Apple Silicon note', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(primary(page)).toHaveAttribute('href', /_aarch64\.dmg$/)
    await expect(page.locator('#mac-silicon-note')).toBeVisible()
  })
  test('falls back when the OS asset is missing', async ({ page }) => {
    await serveSite(page, { release: { ...RELEASE, assets: RELEASE.assets.filter(asset => !asset.name.endsWith('.dmg')) } })
    await page.goto(SITE)
    await expect(page.locator('#download-version')).toContainText('1.6.9')
    await expect(primary(page)).toHaveAttribute('href', FALLBACK)
  })
})

test.describe('linux', () => {
  test.use({ userAgent: UA.linux })
  test('linux gets the deb', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(primary(page)).toHaveAttribute('href', /_amd64\.deb$/)
    await expect(page.locator('#download-other a[data-asset$=".x86_64.rpm"]')).toHaveCount(1)
    await expect(page.locator('#mac-silicon-note')).toBeHidden()
  })
  test('falls back when the API fails', async ({ page }) => {
    await serveSite(page, { status: 403 })
    await page.goto(SITE)
    await page.waitForLoadState('networkidle')
    await expect(primary(page)).toHaveAttribute('href', FALLBACK)
  })
  test('caches the release per session', async ({ page }) => {
    const hits = await serveSite(page)
    await page.goto(SITE)
    await expect(primary(page)).toHaveAttribute('href', /_amd64\.deb$/)
    await page.reload()
    await expect(primary(page)).toHaveAttribute('href', /_amd64\.deb$/)
    expect(hits.api).toBe(1)
  })
})

test.describe('mobile', () => {
  test.use({ userAgent: UA.android })
  test('mobile gets the platform list', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(page.locator('#download-other a[data-asset]')).toHaveCount(5)
    await expect(primary(page)).toBeHidden()
    await expect(page.locator('#download-other')).toHaveAttribute('open', '')
  })
})

test.describe('language', () => {
  test.use({ userAgent: UA.windows, locale: 'en-US' })
  test('language follows the browser and the switch', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    const ko = page.locator('[data-locale-switch] button[data-locale="ko"]')
    await ko.click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
    await expect(ko).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
  })
  test('works when storage throws', async ({ page }) => {
    await page.addInitScript(() => {
      for (const name of ['localStorage', 'sessionStorage']) {
        Object.defineProperty(window, name, { get() { throw new DOMException('blocked', 'SecurityError') } })
      }
    })
    await serveSite(page)
    await page.goto(SITE)
    await expect(primary(page)).toHaveAttribute('href', /_x64-setup\.exe$/)
    await page.locator('[data-locale-switch] button[data-locale="ko"]').click()
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
  })
})

test.describe('korean browser', () => {
  test.use({ userAgent: UA.windows, locale: 'ko-KR' })
  test('korean browsers start in Korean', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(page.locator('html')).toHaveAttribute('lang', 'ko')
    await expect(page.locator('[data-locale-switch] button[data-locale="ko"]')).toHaveAttribute('aria-pressed', 'true')
  })
})
