import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const SAMPLE_PDF_A = fs.readFileSync(path.join(__dirname, 'fixtures/sample-a.pdf'))
export const SAMPLE_PDF_B = fs.readFileSync(path.join(__dirname, 'fixtures/sample-b.pdf'))
export const SAMPLE_PDF_CITATION = fs.readFileSync(path.join(__dirname, 'fixtures/sample-citation.pdf'))

// Generate a real multipage PDF without an additional fixture dependency.
export function multipagePdf(count, contentForPage, pageHeight = 792) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${count} /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  for (let i = 0; i < count; i++) {
    const content = contentForPage?.(i + 1) ?? `BT /F1 18 Tf 50 700 Td (Performance page ${i + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 ${pageHeight}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`)
    objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
  }
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  objects.forEach((object, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${object}\nendobj\n` })
  const xref = pdf.length
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`
  pdf += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return Buffer.from(pdf)
}

/**
 * 로그인 이후의 기본 화면(라이브러리)까지 도달하는 데 필요한 최소한의
 * /api/** 목(mock) 응답을 등록한다. 개별 테스트는 이 기반 위에
 * page.route()를 추가로 덮어써서 시나리오별 응답을 얹는다.
 *
 * @param {import('@playwright/test').Page} page
 * @param {object} [overrides] - { documents, folders } 등 확장 옵션
 */
export async function mockBaseRoutes(page, {
  documents = [],
  folders = [],
  workspaceSettings = {},
  languageSettings = { ui_locale: 'ko', default_source_language: 'auto', target_language: 'ko' },
  uiLayout = 'classic',
} = {}) {
  // Tests start with the update onboarding (feature tour) already seen unless they seed a value first.
  await page.addInitScript(defaultLayout => {
    if (localStorage.getItem('easypaper_update_onboarding_version') === null) localStorage.setItem('easypaper_update_onboarding_version', '999')
    if (defaultLayout !== null && localStorage.getItem('easypaper_ui_layout_v1') === null) {
      localStorage.setItem('easypaper_ui_layout_v1', defaultLayout)
    }
    // The settings pane scrolls smoothly, and a click that lands while it is still moving is lost.
    const instantScroll = new CSSStyleSheet()
    instantScroll.replaceSync('.settings-content { scroll-behavior: auto !important }')
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, instantScroll]
  }, uiLayout)
  // Desktop window tests use a native bridge stub; the connection bootstrap
  // still needs the local-only control endpoint before any API requests.
  await page.route('**/desktop/connection', route => {
    const origin = new URL(route.request().url()).origin
    return route.fulfill({ json: {
      enabled: false, server_url: '', onboarded: true, remote: false,
      destination: origin + '/', local_url: origin + '/', error: null,
    } })
  })
  await page.route('**/api/**', async route => {
    const url = route.request().url()

    if (/\/inference\/servers\/[^/]+\/(shared-models|model-catalog)$/.test(new URL(url).pathname)) {
      return route.fulfill({ json: { models: [], notice: '' } })
    }
    if (new URL(url).pathname === '/api/inference/servers') {
      return route.fulfill({ json: { servers: [], default_id: null } })
    }
    if (url.includes('/api/auth/check')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'authenticated', username: 'admin' }) })
    }
    if (url.includes('/api/languages')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ languages: [
        { code: 'ko', translation_key: 'language.ko' }, { code: 'en', translation_key: 'language.en' },
        { code: 'ja', translation_key: 'language.ja' }, { code: 'fr', translation_key: 'language.fr' },
      ] }) })
    }
    if (url.includes('/api/settings/language')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(languageSettings) })
    }
    if (url.includes('/api/settings/workspace')) {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          onboarding_version: 1,
          current_onboarding_version: 1,
          preferred_workspace_mode: 'research',
          document_type_options: {},
          ...workspaceSettings,
        }),
      })
    }
    if (url.includes('/api/document-types')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ modes: [] }) })
    }
    if (url.includes('/api/settings/system')) {
      return route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({
          ollama_host: 'http://localhost:11434', available_models: [],
          default_ai_provider: 'ollama', default_ai_model: '',
          trans_provider: 'ollama', trans_model: '', chat_provider: 'ollama', chat_model: '',
          analysis_provider: 'ollama', analysis_model: '', library_provider: 'ollama', library_model: '',
          whiteboard_provider: 'ollama', whiteboard_model: '',
          paper2code_provider: 'ollama', paper2code_model: '',
          figure_provider: 'ollama', figure_model: '',
          openai_api_key: '', gemini_api_key: '', claude_api_key: '', translation_prompt_template: '',
        }),
      })
    }
    if (url.includes('/api/availability')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ antigravity: false, claude_code: false, codex: false }) })
    }
    if (new URL(url).pathname === '/api/background-jobs/events') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: snapshot\ndata: {"jobs":[]}\n\n',
      })
    }
    if (new URL(url).pathname === '/api/background-jobs') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ jobs: [], document_tasks: [] }),
      })
    }
    if (url.includes('/api/settings/update-check-config')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ interval: 'never', last_checked_at: null }) })
    }
    if (url.includes('/api/settings/post-update-notice')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ show: false, version: 'test0000', version_date: '2026-01-01', changelog: [], developer_comment: '', developer_comments: [] }) })
    }
    if (url.includes('/api/settings/update-developer-comment')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ comment: '', comments: [] }) })
    }
    const emptyLibraryViews = {
      '/api/library/dashboard': { stats: {}, recent_papers: [] },
      '/api/library/dashboard/insights': { insights: [] },
      '/api/library/graph': { nodes: [], edges: [] },
      '/api/library/timeline': { events: [] },
      '/api/library/reading-stats': { total_seconds: 0, total_seconds_by_day: {}, paper_stats: [] },
      '/api/library/reading-analytics-summary': { paper_stats: {} },
      '/api/library/pending-imports': { pending_imports: [], total: 0 },
      '/api/zotero/connection': {
        configured: false,
        user_id: '',
        library_type: 'user',
        group_ids: [],
        allow_group_folder_push: false,
        enabled: false,
        auto_sync_interval_min: 15,
        remote_delete_policy: 'trash',
        local_delete_policy: 'unlink_only',
        prefer_local_api: true,
        sync_notes: true,
        sync_tags: true,
        sync_auto_tags: false,
        push_ai_tags: false,
        sync_collections: true,
        sync_pdfs: true,
        last_library_version: 0,
        group_versions: {},
        last_synced_at: null,
        last_status: null,
        last_error: null,
        backoff_until: null,
        updated_at: null,
        has_api_key: false,
        credential_storage: { available: true },
        local_api_available: false,
        delegated_to_remote: false,
        open_conflicts_count: 0,
      },
      '/api/zotero/conflicts': { conflicts: [], count: 0 },
    }
    const emptyLibraryView = emptyLibraryViews[new URL(url).pathname]
    if (emptyLibraryView) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(emptyLibraryView) })
    }
    if (url.includes('/api/library/folders')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ folders }) })
    }
    if (url.includes('/api/library/trash')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ documents: [], total: 0 }) })
    }
    if (url.includes('/brief-visual')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'unavailable', visual: null }) })
    }
    if (new URL(url).pathname === '/api/artifacts') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ artifacts: [], papers: {} }) })
    }
    if (url.includes('/api/library') && !url.includes('/pdf') && !url.includes('/images') && !url.includes('/history')) {
      const idMatch = url.match(/\/api\/library\/([^/?]+)$/)
      if (idMatch) {
        const doc = documents.find(d => d.id === idMatch[1])
        if (doc) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(doc) })
        return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: '문서를 찾을 수 없습니다.' }) })
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ documents, total: documents.length }) })
    }
    if (url.match(/\/api\/library\/[^/]+\/images/)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ images: [] }) })
    }
    if (url.match(/\/api\/chat\/[^/]+\/history/)) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ history: [] }) })
    }
    if (url.includes('/outline')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ outline: [] }) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) })
  })
}

/** 새로고침 초기 라우팅이 끝난 뒤 라이브러리로 이동한다. */
export async function reloadToLibrary(page) {
  await page.reload()
  await page.locator('#workspace-tab-panel').waitFor({ state: 'visible' })
  await page.locator('.sidebar-nav-item[data-page="library"]').click()
  await page.locator('#page-library.active').waitFor({ state: 'visible' })
}

/** 좁은 화면의 서랍형 사이드바를 연다. 서랍이 없는 너비에서는 아무것도 하지 않는다. */
export async function openMobileSidebar(page) {
  const toggle = page.locator('#mobile-sidebar-toggle')
  if (await toggle.isVisible() && !await page.evaluate(() => document.body.classList.contains('mobile-nav-open'))) await toggle.click()
}

/** 로그인 상태로 앱을 열고(온보딩은 건너뜀) 라이브러리 화면이 뜰 때까지 기다린다. */
export async function gotoApp(page, { navigateToLibrary = true } = {}) {
  await page.addInitScript(() => {
    localStorage.setItem('easypaper_onboarding_seen', '1')
    localStorage.setItem('easypaper_onboarding_version', '1')
    localStorage.setItem('easypaper_disable_primer', 'true')
  })
  await page.goto('/index.html')
  if (navigateToLibrary) {
    await page.locator('#page-dashboard.active').waitFor({ state: 'visible' })
    const mobileToggle = page.locator('#mobile-sidebar-toggle')
    if (await mobileToggle.isVisible()) {
      const isOpen = await page.locator('#app-sidebar').evaluate(el => el.classList.contains('mobile-open'))
      if (!isOpen) await mobileToggle.click()
    } else if (await page.locator('#app-sidebar').evaluate(element => element.classList.contains('collapsed'))) {
      await page.locator('#sidebar-toggle-btn').click()
    }
    const libraryNav = page.locator('.sidebar-nav-item[data-page="library"]')
    await libraryNav.waitFor({ state: 'visible' })
    await libraryNav.click()
    await page.locator('#page-library.active').waitFor({ state: 'visible' })
    await page.waitForFunction(() => location.hash === '#library')
  }
}

// Reader DOM now belongs to the active document's isolated browsing context.
export function activeReader(page) {
  return page.frameLocator('.workspace-document-frame:not([hidden])')
}
export async function evaluateReader(page, callback, argument) {
  const handle = await page.locator('.workspace-document-frame:not([hidden])').elementHandle()
  const frame = await handle.contentFrame()
  return frame.evaluate(callback, argument)
}

// Convert reader viewport coordinates to top-level mouse coordinates, including UI zoom.
export async function readerPoint(page, x, y) {
  const frame = page.locator('.workspace-document-frame:not([hidden])')
  const bounds = await frame.boundingBox()
  const width = await evaluateReader(page, () => window.innerWidth)
  const scale = bounds.width / width
  return { x: bounds.x + x * scale, y: bounds.y + y * scale }
}


// Document tools start collapsed; tests enter the panel through its control.
export async function openReaderTools(reader) {
  await reader.locator('#viewer-screen:not(.document-workspace-loading) #document-tool-notes').waitFor({ state: 'attached' })
  await reader.locator('#chat-toggle-btn').waitFor({ state: 'visible' })
  if (await reader.locator('#chat-sidebar').evaluate(node => node.classList.contains('hidden'))) {
    await reader.locator('#chat-toggle-btn').click()
  }
  await reader.locator('#chat-sidebar').waitFor({ state: 'visible' })
}


export async function waitForReaderReady(page, { text = true } = {}) {
  await activeReader(page).locator('#viewer-screen:not(.document-workspace-loading) #document-fit-width').waitFor({ state: 'attached' })
  await evaluateReader(page, () => document.fonts.ready.then(() => undefined))
  // Lazy PDF rendering continues after the reader controls are initialized.
  if (text) await activeReader(page).locator('.textLayer[data-segmented="true"]').first().waitFor({ state: 'visible' })
}

// Questions go through the shell AI panel; open a document tab and the panel on it.
export async function openAiPanel(page, docId) {
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, docId)
  await activeReader(page).locator('#viewer-screen:not(.document-workspace-loading) #document-find').waitFor({ state: 'visible', timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await page.locator('#ai-panel').waitFor({ state: 'visible' })
}

export async function askAiPanel(page, text) {
  await page.locator('#ai-panel-input').fill(text)
  await page.locator('#ai-panel-input').press('Enter')
}

export const aiPanelAnswer = page => page.locator('#ai-panel-messages .chat-message.assistant:not(.temp-typing) .message-bubble').last()

// Answer the next document chat by hand: __pushChat(text) sends SSE text, __endChat() closes the stream.
export async function controlChatStream(page) {
  await page.evaluate(() => {
    const original = window.fetch
    window.fetch = async (url, init) => {
      if (!String(url).includes('/api/chat/stream')) return original(url, init)
      const encoder = new TextEncoder()
      let push
      const body = new ReadableStream({ start(controller) { push = controller } })
      window.__pushChat = text => push.enqueue(encoder.encode(text))
      window.__endChat = () => push.close()
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
  })
}
