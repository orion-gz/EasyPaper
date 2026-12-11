// Records the update onboarding clips from the real frontend (dist) with sample data.
// Usage: npm run build && node scripts/record-update-onboarding.mjs [whiteboard|graph|paper2code|light|dark ...]
// Output: public/update-onboarding/<feature>-<locale>-<theme>.webm. Rebuild afterwards so dist picks them up.
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { SAMPLE_PDF_A, mockBaseRoutes } from '../tests/e2e/helpers.js'
import { scenes } from './update-onboarding-scenes.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const out = join(root, 'public', 'update-onboarding')
const VIEWPORT = { width: 1120, height: 700 }
const LOCALES = ['ko', 'en']
const THEMES = ['light', 'dark']
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.webm': 'video/webm' }

// Real arXiv papers make the whiteboard thumbnails readable; they are cached outside the repo, never committed.
const ARXIV = { doc_attention: '1706.03762', doc_flash: '2205.14135', doc_mamba: '2312.00752' }
async function loadPdfs() {
  const cache = join(tmpdir(), 'easypaper-demo-pdfs')
  await mkdir(cache, { recursive: true })
  const pdfs = {}
  for (const [id, arxiv] of Object.entries(ARXIV)) {
    const file = join(cache, `${arxiv}.pdf`)
    try {
      if (!existsSync(file)) {
        const response = await fetch(`https://arxiv.org/pdf/${arxiv}`)
        if (!response.ok) throw new Error(String(response.status))
        await writeFile(file, Buffer.from(await response.arrayBuffer()))
      }
      pdfs[id] = await readFile(file)
    } catch (error) {
      console.warn(`arXiv ${arxiv} unavailable (${error.message}); using the sample PDF`)
      pdfs[id] = SAMPLE_PDF_A
    }
  }
  return pdfs
}

function serve() {
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
    let file = join(dist, path)
    if (!existsSync(file) || !extname(file)) file = join(dist, 'index.html')
    response.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' })
    response.end(await readFile(file))
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)))
}

// A visible pointer for the recording; real input events drive it.
function installCursor() {
  const install = () => {
    const cursor = document.createElement('div')
    cursor.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-80px,-80px)'
    cursor.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,.5));transition:transform .12s"><path d="M4 2l15 11-6.5 1.2L9 21z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
    document.documentElement.append(cursor)
    const icon = cursor.firstChild
    addEventListener('mousemove', event => { cursor.style.transform = `translate(${event.clientX - 4}px, ${event.clientY - 2}px)` }, true)
    addEventListener('mousedown', () => { icon.style.transform = 'scale(.82)' }, true)
    addEventListener('mouseup', () => { icon.style.transform = '' }, true)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install)
  else install()
}

// SSE responses arrive event by event, like the real server, so the UI animates as it builds.
function installStreams(streams) {
  const nativeFetch = window.fetch
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href)
    const stream = streams[url.pathname]
    if (!stream) return nativeFetch(input, init)
    const encoder = new TextEncoder()
    const body = new ReadableStream({
      async start(controller) {
        for (const [delay, event] of stream) {
          await new Promise(resolve => setTimeout(resolve, delay))
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
        }
        // Lets a scene switch its mocked server state once the stream has finished.
        await window.__demoStreamDone?.()
        controller.close()
      },
    })
    return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
  }
}

const motion = page => ({
  async glide(target, steps = 28) {
    const box = await target.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps })
  },
  async click(target, { pause = 280, steps } = {}) {
    await target.waitFor({ state: 'visible' })
    await this.glide(target, steps)
    await page.waitForTimeout(pause)
    await target.click()
  },
})

const wanted = process.argv.slice(2)
const pick = (list, value) => !list.some(item => wanted.includes(item)) || wanted.includes(value)
const server = await serve()
const base = `http://127.0.0.1:${server.address().port}`
const pdfs = await loadPdfs()
const browser = await chromium.launch()
await mkdir(out, { recursive: true })
try {
  for (const [name, scene] of Object.entries(scenes)) {
    if (!pick(Object.keys(scenes), name)) continue
    for (const theme of THEMES) for (const locale of LOCALES) {
      if (!pick(THEMES, theme)) continue
      const data = scene.data(locale)
      const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: theme, deviceScaleFactor: 1 })
      const page = await context.newPage()
      await page.addInitScript(({ locale, theme }) => {
        localStorage.setItem('easypaper_onboarding_seen', '1')
        localStorage.setItem('easypaper_onboarding_version', '1')
        localStorage.setItem('easypaper_update_onboarding_version', '999')
        localStorage.setItem('easypaper_disable_primer', 'true')
        localStorage.setItem('easypaper_ui_locale', locale)
        localStorage.setItem('theme', theme)
      }, { locale, theme })
      await page.addInitScript(installCursor)
      await page.addInitScript(installStreams, data.streams || {})
      await mockBaseRoutes(page, {
        documents: data.documents || [], folders: data.folders || [],
        languageSettings: { ui_locale: locale, default_source_language: 'auto', target_language: locale },
      })
      await page.route('**/api/library/*/pdf', route => {
        const id = new URL(route.request().url()).pathname.split('/').at(-2)
        return route.fulfill({ contentType: 'application/pdf', body: pdfs[id] || SAMPLE_PDF_A })
      })
      await scene.routes?.(page, data)
      await page.goto(`${base}/index.html`)
      await page.locator('#page-dashboard.active').waitFor()
      await scene.prepare(page, data)
      await page.mouse.move(VIEWPORT.width * 0.62, VIEWPORT.height * 0.6)
      const file = join(out, `${name}-${locale}-${theme}.webm`)
      await page.screencast.start({ path: file, size: VIEWPORT, quality: 90 })
      await scene.play(page, motion(page), data)
      await page.screencast.stop()
      await context.close()
      console.log('recorded', file)
    }
  }
} finally {
  await browser.close()
  server.close()
}
