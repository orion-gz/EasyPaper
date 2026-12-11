// Records the update onboarding clips from the real frontend (dist) with sample data.
// Usage: npm run build && node scripts/record-update-onboarding.mjs [--site] [scene|ko|en|light|dark ...]
// Output: public/update-onboarding/<feature>-<locale>-<theme>.webm. Rebuild afterwards so dist picks them up.
// --site records every scene at 2x for the release page: ../website/media/<scene>-<locale>-<theme>.mp4 plus a .jpg
// poster, encoded with $FFMPEG (default: ffmpeg on PATH), which must have libx264.
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { SAMPLE_PDF_A, mockBaseRoutes } from '../tests/e2e/helpers.js'
import { ONBOARDING_SCENES, scenes } from './update-onboarding-scenes.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(root, 'dist')
const args = process.argv.slice(2)
const site = args.includes('--site')
const out = site ? join(root, '..', 'website', 'media') : join(root, 'public', 'update-onboarding')
const SCALE = site ? 2 : 1
const FFMPEG = process.env.FFMPEG || 'ffmpeg'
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

// A visible pointer for the recording; real input events drive it. Reader documents live in same-origin
// iframes, which keep pointer events to themselves, so they forward them to the top-level cursor.
function installCursor() {
  if (window !== window.top) {
    for (const type of ['mousemove', 'mousedown', 'mouseup']) {
      addEventListener(type, event => {
        const frame = window.frameElement?.getBoundingClientRect()
        if (!frame) return
        const scale = frame.width / innerWidth
        window.top.__demoCursor?.(type, frame.left + event.clientX * scale, frame.top + event.clientY * scale)
      }, true)
    }
    return
  }
  const install = () => {
    const cursor = document.createElement('div')
    cursor.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;transform:translate(-80px,-80px)'
    cursor.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24" style="filter:drop-shadow(0 1px 2px rgba(0,0,0,.5));transition:transform .12s"><path d="M4 2l15 11-6.5 1.2L9 21z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
    document.documentElement.append(cursor)
    const icon = cursor.firstChild
    window.__demoCursor = (type, x, y) => {
      if (type === 'mousemove') cursor.style.transform = `translate(${x - 4}px, ${y - 2}px)`
      if (type === 'mousedown') icon.style.transform = 'scale(.82)'
      if (type === 'mouseup') icon.style.transform = ''
    }
    for (const type of ['mousemove', 'mousedown', 'mouseup']) addEventListener(type, event => window.__demoCursor(type, event.clientX, event.clientY), true)
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install)
  else install()
}

// SSE responses arrive event by event, like the real server, so the UI animates as it builds.
// A stream entry is [delayMs, payload] or [delayMs, payload, eventName] for named events.
function installStreams(streams) {
  const nativeFetch = window.fetch
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href)
    const stream = streams[url.pathname]
    if (!stream) return nativeFetch(input, init)
    const encoder = new TextEncoder()
    const body = new ReadableStream({
      async start(controller) {
        for (const [delay, event, name] of stream) {
          await new Promise(resolve => setTimeout(resolve, delay))
          controller.enqueue(encoder.encode(`${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(event)}\n\n`))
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

function checkEncoder() {
  let encoders = ''
  try { encoders = execFileSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch {}
  if (!encoders.includes('libx264')) {
    console.error('FFMPEG with libx264 not found; set FFMPEG=/path/to/ffmpeg (for example from `pip install imageio-ffmpeg`).')
    process.exit(1)
  }
}

// Screencast frames arrive only when the page changes; each frame is held until the next one, then resampled to 30 fps.
async function encodeMp4(frames, endSeconds, file) {
  const dir = await mkdtemp(join(tmpdir(), 'easypaper-frames-'))
  try {
    const names = []
    for (const [index, frame] of frames.entries()) {
      names.push(`f${String(index).padStart(5, '0')}.jpg`)
      await writeFile(join(dir, names[index]), frame.data)
    }
    const list = names.map((name, index) => {
      const gap = (index + 1 < frames.length ? frames[index + 1].seconds : endSeconds) - frames[index].seconds
      return `file '${name}'\nduration ${Math.max(gap, 0.001).toFixed(6)}`
    })
    // The concat demuxer ignores the last entry's duration unless the file is repeated.
    await writeFile(join(dir, 'list.txt'), `${list.join('\n')}\nfile '${names.at(-1)}'\n`)
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'),
      // setparams tags the frames themselves; FFmpeg 9 lets frame properties override -color_* output options.
      '-vf', `fps=30,scale=${VIEWPORT.width * SCALE}:${VIEWPORT.height * SCALE}:flags=lanczos:in_range=pc:out_range=tv:in_color_matrix=bt601:out_color_matrix=bt709,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709`,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '20', '-movflags', '+faststart', '-an', file])
    await copyFile(join(dir, names.at(-1)), file.replace(/\.mp4$/, '.jpg'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const wanted = args.filter(arg => arg !== '--site')
const pick = (list, value) => !list.some(item => wanted.includes(item)) || wanted.includes(value)
const sceneNames = site ? Object.keys(scenes) : ONBOARDING_SCENES
if (site) checkEncoder()
const server = await serve()
const base = `http://127.0.0.1:${server.address().port}`
const pdfs = await loadPdfs()
const browser = await chromium.launch()
await mkdir(out, { recursive: true })
try {
  for (const name of sceneNames) {
    const scene = scenes[name]
    if (!pick(sceneNames, name)) continue
    for (const theme of THEMES) for (const locale of LOCALES) {
      if (!pick(THEMES, theme) || !pick(LOCALES, locale)) continue
      const data = scene.data(locale)
      const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: theme, deviceScaleFactor: SCALE })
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
      const file = join(out, `${name}-${locale}-${theme}.${site ? 'mp4' : 'webm'}`)
      const frames = []
      const size = { width: VIEWPORT.width * SCALE, height: VIEWPORT.height * SCALE }
      await page.screencast.start(site
        ? { size, quality: 90, onFrame: ({ data, timestamp }) => { frames.push({ data, timestamp }) } }
        : { path: file, size, quality: 90 })
      await scene.play(page, motion(page), data)
      const end = Date.now()
      await page.screencast.stop()
      if (site) {
        // Frame timestamps are wall-clock milliseconds; the last frame is held until the scene ended.
        const start = frames[0].timestamp
        await encodeMp4(frames.map(frame => ({ data: frame.data, seconds: (frame.timestamp - start) / 1000 })), (end - start) / 1000, file)
      }
      await context.close()
      console.log('recorded', file)
    }
  }
} finally {
  await browser.close()
  server.close()
}
