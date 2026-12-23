import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'

// The release page (website/) is a static site; serve it from disk under the same sub-path as GitHub Pages.
const SITE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../../website')
const SITE = 'https://site.test/EasyPaper/'
const API = 'https://api.github.com/repos/orion-gz/EasyPaper/releases/latest'
const REPO_API = 'https://api.github.com/repos/orion-gz/EasyPaper'
const FALLBACK = 'https://github.com/orion-gz/EasyPaper/releases/latest'
const RELEASE = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/release-latest.json'), 'utf8'))
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.json': 'application/json' }

const UA = {
  windows: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  linux: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  android: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  linuxArm: 'Mozilla/5.0 (X11; Linux aarch64; rv:128.0) Gecko/20100101 Firefox/128.0',
}

async function serveSite(page, { release = RELEASE, status = 200, stars = 1234, starsStatus = 200 } = {}) {
  const hits = { api: 0, repo: 0 }
  // Keep test runs out of the site's analytics.
  await page.route('https://www.googletagmanager.com/**', route => route.abort())
  await page.route(REPO_API, route => {
    hits.repo += 1
    return route.fulfill({ status: starsStatus, contentType: 'application/json', body: JSON.stringify(starsStatus === 200 ? { stargazers_count: stars } : { message: 'API rate limit exceeded' }) })
  })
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

test('the nav shows the star count and links to the repo to star it', async ({ page }) => {
  const hits = await serveSite(page)
  await page.goto(SITE)
  const star = page.locator('[data-star]')
  await expect(star).toHaveAttribute('href', 'https://github.com/orion-gz/EasyPaper')
  await expect(star).toHaveAttribute('aria-label', /star/i)
  await expect(star.locator('[data-star-count]')).toHaveText('1.2K')
  await page.reload()
  await expect(star.locator('[data-star-count]')).toHaveText('1.2K')
  expect(hits.repo).toBe(1)
})

test('the star link still works when the count cannot load', async ({ page }) => {
  await serveSite(page, { starsStatus: 403 })
  await page.goto(SITE)
  await page.waitForLoadState('networkidle')
  const star = page.locator('[data-star]')
  await expect(star).toBeVisible()
  await expect(star.locator('[data-star-count]')).toBeHidden()
})

test.describe('linux on arm', () => {
  test.use({ userAgent: UA.linuxArm })
  test('an arm linux visitor is not handed the x86 deb', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(page.locator('#download-other a[data-asset]')).toHaveCount(5)
    await expect(primary(page)).toBeHidden()
    await expect(page.locator('#download-other')).toHaveAttribute('open', '')
  })
})

test.describe('phone width', () => {
  test.use({ userAgent: UA.android, locale: 'en-US', viewport: { width: 360, height: 780 } })
  test('nothing runs past the right edge of a 360px screen', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await page.waitForLoadState('networkidle')
    for (const selector of ['.hero h1', '.hero-side', '#hero-video', '.features-side', '#feature-panel', '#feature-video']) {
      const box = await page.locator(selector).boundingBox()
      expect(box.x + box.width, selector).toBeLessThanOrEqual(360)
    }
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

test.describe('demos', () => {
  test.use({ userAgent: UA.windows, locale: 'ko-KR', colorScheme: 'light' })
  test('feature tabs swap the clip', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    const tab = page.locator('[role="tab"][data-scene="annotate"]')
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('#feature-video')).toHaveAttribute('src', /media\/annotate-ko-light\.mp4$/)
    await expect(page.locator('[role="tab"][data-scene="a2ui"]')).toHaveAttribute('aria-selected', 'false')
  })
  test('the feature explorer opens on a clip the hero does not show', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(page.locator('#hero-video')).toHaveAttribute('src', /media\/viewer-ko-light\.mp4$/)
    await expect(page.locator('#feature-video')).toHaveAttribute('src', /media\/a2ui-ko-light\.mp4$/)
    await expect(page.locator('[role="tab"][data-scene="viewer"]')).toHaveCount(0)
  })
  test('tabs answer the arrow keys of their orientation', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await page.locator('[role="tab"][aria-selected="true"]').focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.locator('[role="tab"][data-scene="brief"]')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[role="tab"][data-scene="brief"]')).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(page.locator('[role="tab"][data-scene="a2ui"]')).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('[role="tablist"]')).toHaveAttribute('aria-orientation', 'vertical')
    await page.setViewportSize({ width: 800, height: 900 })
    await expect(page.locator('[role="tablist"]')).toHaveAttribute('aria-orientation', 'horizontal')
  })
  test('playback controls sit under the recording, not on it', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(page.locator('.window .video-play')).toHaveCount(0)
    await expect(page.locator('figcaption .video-play')).toHaveCount(2)
    await expect(page.locator('#features figcaption .video-play')).toHaveText(/재생|일시정지/)
  })
  test('a clip that cannot load still shows its poster', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await page.locator('[role="tab"][data-scene="a2ui"]').click()
    await expect.poll(() => page.locator('#feature-video').evaluate(node => getComputedStyle(node).opacity)).toBe('1')
  })
  test('providers list the four CLIs', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    const names = await page.locator('#providers li').allTextContents()
    for (const name of ['Claude Code', 'Codex', 'Antigravity', 'Ollama']) expect(names.join(' ')).toContain(name)
  })
  test('every i18n key exists in both locales', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    const missing = await page.evaluate(async () => {
      const { STRINGS } = await import('./main.js')
      const keys = [...document.querySelectorAll('[data-i18n]')].map(node => node.dataset.i18n)
        .concat([...document.querySelectorAll('[data-i18n-aria]')].map(node => node.dataset.i18nAria))
      return keys.filter(key => !(key in STRINGS.ko) || !(key in STRINGS.en))
    })
    expect(missing).toEqual([])
  })
})

test.describe('dark demos', () => {
  test.use({ userAgent: UA.windows, locale: 'ko-KR', colorScheme: 'dark' })
  test('clips follow theme and language', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await expect(page.locator('#hero-video')).toHaveAttribute('src', /media\/viewer-ko-dark\.mp4$/)
    await page.locator('[data-locale-switch] button[data-locale="en"]').click()
    await expect(page.locator('#hero-video')).toHaveAttribute('src', /media\/viewer-en-dark\.mp4$/)
    await expect(page.locator('#feature-video')).toHaveAttribute('src', /media\/a2ui-en-dark\.mp4$/)
  })
})

test.describe('theme toggle', () => {
  test.use({ userAgent: UA.windows, locale: 'en-US', colorScheme: 'dark' })
  test('the toggle overrides the system theme, swaps the clips and is remembered', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    const toggle = page.locator('[data-theme-toggle]')
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('#hero-video')).toHaveAttribute('src', /viewer-en-dark\.mp4$/)
    await toggle.click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('#hero-video')).toHaveAttribute('src', /viewer-en-light\.mp4$/)
    await expect(page.locator('#feature-video')).toHaveAttribute('src', /-light\.mp4$/)
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(251, 251, 250)')
    await page.reload()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect(page.locator('#hero-video')).toHaveAttribute('src', /viewer-en-light\.mp4$/)
  })
})

test.describe('reduced motion', () => {
  test.use({ userAgent: UA.windows, reducedMotion: 'reduce' })
  test('reduced motion does not autoplay', async ({ page }) => {
    // The context option alone sometimes reaches the page late; set it on the page before loading.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await serveSite(page)
    await page.goto(SITE)
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true)
    const video = page.locator('#hero-video')
    await expect(video).toHaveAttribute('src', /viewer-/)
    await expect(video).not.toHaveAttribute('autoplay', /.*/)
    expect(await video.evaluate(node => node.paused)).toBe(true)
    await expect(page.locator('.video-play').first()).toBeVisible()
  })
})

test('every scene has a clip and a poster per language and theme', () => {
  const html = fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8')
  const scenes = new Set([...html.matchAll(/data-scene="(\w+)"/g)].map(match => match[1]))
  expect(scenes.size).toBe(11)
  const expected = [...scenes].flatMap(scene => ['ko', 'en'].flatMap(locale => ['light', 'dark'].flatMap(theme => ['mp4', 'jpg'].map(type => `${scene}-${locale}-${theme}.${type}`))))
  expect(fs.readdirSync(path.join(SITE_DIR, 'media')).sort()).toEqual(expected.sort())
})

test('local URLs are relative', () => {
  const html = fs.readFileSync(path.join(SITE_DIR, 'index.html'), 'utf8')
  const urls = [...html.matchAll(/\s(?:src|href|poster)="([^"]*)"/g)].map(match => match[1])
  expect(urls.length).toBeGreaterThan(5)
  expect(urls.filter(url => url.startsWith('/'))).toEqual([])
})

test.describe('search and sharing metadata', () => {
  test('the head names the canonical page and absolute preview image', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    const base = 'https://orion-gz.github.io/EasyPaper/'
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', base)
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', base)
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', `${base}media/viewer-en-light.jpg`)
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute('content', 'summary_large_image')
    const ld = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent())
    expect(ld['@type']).toBe('SoftwareApplication')
    expect(ld.license).toMatch(/agpl/i)
  })
  test('robots.txt points crawlers at the sitemap, which lists the page', () => {
    const robots = fs.readFileSync(path.join(SITE_DIR, 'robots.txt'), 'utf8')
    expect(robots).toContain('Sitemap: https://orion-gz.github.io/EasyPaper/sitemap.xml')
    expect(fs.readFileSync(path.join(SITE_DIR, 'sitemap.xml'), 'utf8')).toContain('<loc>https://orion-gz.github.io/EasyPaper/</loc>')
  })
})

test.describe('hero stability', () => {
  test.use({ userAgent: UA.windows, locale: 'ko-KR', viewport: { width: 1440, height: 900 } })
  test('opening other platforms does not move the headline', async ({ page }) => {
    await serveSite(page)
    await page.goto(SITE)
    await page.waitForLoadState('networkidle')
    const top = () => page.locator('.hero h1').evaluate(node => Math.round(node.getBoundingClientRect().top + scrollY))
    const before = await top()
    await page.locator('#download-other summary').click()
    await expect(page.locator('#download-other li').first()).toBeVisible()
    expect(await top()).toBe(before)
  })
})
