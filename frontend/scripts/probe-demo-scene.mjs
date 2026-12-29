// Runs one demo scene's setup without recording, then a step file you write, so new scenes can be built
// with screenshots instead of full recordings.
// Usage: npm run build && node scripts/probe-demo-scene.mjs <scene> <outDir> <stepFile.mjs> [ko|en] [light|dark]
// The step file default-exports async ({ page, shot, reader, data }) => {}; shot(name) saves <outDir>/<name>.png
// and reader() is the active document iframe. Errors are printed and saved as error.png.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from '@playwright/test'
import { SAMPLE_PDF_A, mockBaseRoutes } from '../tests/e2e/helpers.js'
import { installStreams, scenes } from './update-onboarding-scenes.mjs'

const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist')
const [name, outDir, stepFile, locale = 'ko', theme = 'light'] = process.argv.slice(2)
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' }
// record-update-onboarding.mjs caches the arXiv papers here; the sample PDF stands in when they are missing.
const cached = id => join(tmpdir(), 'easypaper-demo-pdfs', `${{ doc_attention: '1706.03762', doc_flash: '2205.14135', doc_mamba: '2312.00752' }[id]}.pdf`)

const server = createServer(async (request, response) => {
  let file = join(dist, normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)))
  if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html')
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' })
  response.end(await readFile(file))
})
await new Promise(done => server.listen(0, '127.0.0.1', done))
const browser = await chromium.launch()
const scene = scenes[name]
const data = scene.data(locale)
const page = await (await browser.newContext({ viewport: { width: 1120, height: 700 }, colorScheme: theme })).newPage()
await page.addInitScript(({ locale, theme }) => {
  const seen = { easypaper_onboarding_seen: '1', easypaper_onboarding_version: '1', easypaper_update_onboarding_version: '999',
    easypaper_disable_primer: 'true', easypaper_ui_locale: locale, theme }
  for (const [key, value] of Object.entries(seen)) localStorage.setItem(key, value)
}, { locale, theme })
await page.addInitScript(installStreams, data.streams || {})
await mockBaseRoutes(page, { documents: data.documents || [], folders: data.folders || [],
  languageSettings: { ui_locale: locale, default_source_language: 'auto', target_language: locale } })
await page.route('**/api/library/*/pdf', async route => {
  const file = cached(new URL(route.request().url()).pathname.split('/').at(-2))
  return route.fulfill({ contentType: 'application/pdf', body: existsSync(file) ? await readFile(file) : SAMPLE_PDF_A })
})
await scene.routes?.(page, data)
await page.goto(`http://127.0.0.1:${server.address().port}/index.html`)
await page.locator('#page-dashboard.active').waitFor()
await scene.prepare(page, data)
const shot = shotName => page.screenshot({ path: join(outDir, `${shotName}.png`) })
const reader = () => page.frameLocator('.workspace-document-frame:not([hidden])')
try {
  await (await import(pathToFileURL(resolve(stepFile)).href)).default({ page, shot, reader, data })
} catch (error) {
  console.log('ERR', error.message.split('\n')[0])
  await shot('error')
}
await browser.close()
server.close()
