import fs from 'node:fs'
import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

test.setTimeout(60_000)

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const docA = {
  id: 'art-doc-a',
  filename: 'eegnet.pdf',
  total_pages: 6,
  created_at: '2026-12-01T00:00:00Z',
  metadata: { title: 'EEGNet Compact CNN', primer_shown: true },
  translated_pages: [],
  document_mode: 'research',
  document_type: 'research_paper',
  source_language: 'en',
  detected_source_language: 'en',
  preferred_target_language: 'ko',
  processing_policy: 'inherit',
  content_revision: 1,
}

const docB = {
  id: 'art-doc-b',
  filename: 'roformer.pdf',
  total_pages: 8,
  created_at: '2026-12-02T00:00:00Z',
  metadata: { title: 'RoFormer Rotary Position', primer_shown: true },
  translated_pages: [],
  document_mode: 'research',
  document_type: 'research_paper',
  source_language: 'en',
  detected_source_language: 'en',
  preferred_target_language: 'ko',
  processing_policy: 'inherit',
  content_revision: 1,
}

const papersMap = {
  [docA.id]: { id: docA.id, title: docA.metadata.title, document_mode: 'research' },
  [docB.id]: { id: docB.id, title: docB.metadata.title, document_mode: 'research' },
}

const sse = (frames) => frames.map(([name, payload]) =>
  `event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`
).join('')

const makeSandboxCanvasSurface = (surfaceId, title, badgeText = 'Bandpass Ready') => ({
  version: '1.0',
  surfaceId,
  catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
  rootId: 'vis',
  dataModel: {},
  components: [{
    id: 'vis',
    type: 'SandboxVisual',
    title,
    caption: 'Interactive canvas visual with theme color-mix tokens.',
    height: 220,
    html: `
      <div class="ep-card viz-shell">
        <div class="viz-head"><span id="viz-badge">${badgeText}</span></div>
        <canvas id="viz-cv" width="320" height="100" style="width:320px;height:100px;display:block"></canvas>
      </div>`,
    css: `
      .viz-shell {
        background: color-mix(in srgb, var(--ep-accent) 10%, var(--ep-surface));
        border: 1px solid color-mix(in srgb, var(--ep-accent) 30%, var(--ep-border));
        padding: 12px;
        border-radius: 10px;
      }
      .viz-head { font-weight: 700; margin-bottom: 8px; color: var(--ep-text); }`,
    js: `
      const cv = document.getElementById('viz-cv');
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#2563eb';
      ctx.fillRect(10, 12, 180, 28);
      ctx.fillStyle = '#10b981';
      ctx.fillRect(10, 52, 260, 24);
      document.getElementById('viz-badge').dataset.drawn = 'yes';`,
  }],
})

const makeA2uiSurface = (surfaceId, title) => ({
  version: '1.0',
  surfaceId,
  catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
  rootId: 'root',
  dataModel: {},
  components: [
    { id: 'root', type: 'Column', children: ['tabs'] },
    {
      id: 'tabs',
      type: 'Tabs',
      defaultTabId: 'overview',
      tabs: [
        { id: 'overview', label: 'Overview', childId: 'metric' },
        { id: 'scores', label: 'Scores', childId: 'bars' },
      ],
    },
    { id: 'metric', type: 'Metric', label: 'F1 Score', value: '92.4%', delta: '+3.1%', doc_id: docA.id, page_num: 3 },
    {
      id: 'bars',
      type: 'BarChart',
      title: 'Model Accuracy',
      unit: '%',
      items: [
        { label: 'EEGNet', value: 92.4 },
        { label: 'Baseline', value: 87.1 },
      ],
    },
  ],
})

const makeLocalOnlySandboxSurface = (surfaceId, title, fallbackText) => ({
  version: '1.0',
  surfaceId,
  catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
  rootId: 'vis',
  dataModel: {},
  components: [{
    id: 'vis',
    type: 'SandboxVisual',
    title,
    fallbackText,
    height: 180,
    html: '<div id="should-not-run">Unsafe</div>',
    css: '',
    js: 'window.__ranUnsafe = true;',
  }],
})

function assertValidPng(buffer, label) {
  expect(buffer.length, `${label}: PNG byte length`).toBeGreaterThan(200)
  expect(buffer.subarray(0, 8).equals(PNG_SIG), `${label}: PNG signature`).toBe(true)
  expect(buffer.subarray(12, 16).toString('ascii'), `${label}: IHDR chunk type`).toBe('IHDR')
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  expect(width, `${label}: PNG width`).toBeGreaterThan(0)
  expect(height, `${label}: PNG height`).toBeGreaterThan(0)
  return { width, height }
}

async function readDownloadBuffer(download) {
  const filePath = await download.path()
  expect(filePath).toBeTruthy()
  return fs.readFileSync(filePath)
}

async function mockArtifactsApi(page, initialArtifacts, initialPapers = papersMap) {
  const state = {
    artifacts: structuredClone(initialArtifacts),
    papers: structuredClone(initialPapers),
    calls: [],
  }
  const stripPayload = ({ payload: _p, ...meta }) => meta
  const nextPin = () => Math.min(0, ...state.artifacts.filter(a => a.pin_order != null).map(a => a.pin_order)) - 1

  await page.route('**/api/artifacts**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const body = request.postDataJSON?.() || {}
    if (method !== 'GET') state.calls.push([method, url.pathname, body])

    if (url.pathname === '/api/artifacts/pin-order' && method === 'PUT') {
      const ids = body.artifact_ids || []
      for (const item of state.artifacts) {
        if (ids.includes(item.id)) item.pin_order = ids.indexOf(item.id)
      }
      return route.fulfill({ json: { status: 'ok' } })
    }

    const oneMatch = url.pathname.match(/^\/api\/artifacts\/([^/]+)$/)
    if (oneMatch) {
      const id = decodeURIComponent(oneMatch[1])
      const found = state.artifacts.find(a => a.id === id)
      if (!found) return route.fulfill({ status: 404, json: { detail: { code: 'artifact_not_found' } } })
      if (method === 'GET') return route.fulfill({ json: { artifact: found } })
      if (method === 'PATCH') {
        if (body.title !== undefined) found.title = body.title
        if (body.caption !== undefined) found.caption = body.caption
        if (body.pinned !== undefined) found.pin_order = body.pinned ? nextPin() : null
        found.updated_at = new Date().toISOString()
        return route.fulfill({ json: { artifact: stripPayload(found) } })
      }
      if (method === 'DELETE') {
        state.artifacts = state.artifacts.filter(a => a.id !== id)
        return route.fulfill({ json: { status: 'deleted' } })
      }
    }

    const mode = url.searchParams.get('document_mode')
    const docId = url.searchParams.get('doc_id')
    const q = (url.searchParams.get('q') || '').trim().toLowerCase()
    const includePayload = url.searchParams.get('include_payload') === '1'
    let rows = state.artifacts.slice()
    if (mode) rows = rows.filter(a => (a.document_mode || 'research') === mode)
    if (docId) rows = rows.filter(a => (a.doc_ids || []).includes(docId))
    if (q) {
      rows = rows.filter(a => {
        const paperTitles = (a.doc_ids || []).map(id => state.papers[id]?.title || '')
        return [a.title, a.caption, ...paperTitles].some(v => String(v || '').toLowerCase().includes(q))
      })
    }
    rows.sort((a, b) => {
      const ap = a.pin_order ?? null
      const bp = b.pin_order ?? null
      if (ap !== null && bp === null) return -1
      if (ap === null && bp !== null) return 1
      if (ap !== null && bp !== null && ap !== bp) return ap - bp
      return Date.parse(b.updated_at || b.created_at) - Date.parse(a.updated_at || a.created_at)
    })
    return route.fulfill({
      json: {
        artifacts: includePayload ? rows : rows.map(stripPayload),
        papers: state.papers,
      },
    })
  })
  return state
}

test('Chat auto-archives a visual into AI Chats → 아티팩트 with search, filter, drill-down, pin, rename, source chat jump, and delete', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [docA, docB] })

  const conversation = {
    id: 'conv-eeg',
    kind: 'document',
    target: docA.id,
    target_label: docA.metadata.title,
    title: 'EEGNet Analysis',
    legacy: 0,
    created_at: '2026-12-20T09:00:00Z',
    last_message_at: '2026-12-20T09:00:00Z',
    pin_order: null,
    locked: 0,
    paper_ids: [docA.id],
    document_mode: 'research',
  }

  const seededBrief = {
    id: 'art_brief_b',
    title: 'RoFormer Rotation Brief',
    caption: 'Rotary positional encoding angles',
    artifact_kind: 'sandbox_visual',
    source_kind: 'brief',
    source_conversation_id: null,
    source_conversation_exists: false,
    source_message_id: null,
    document_mode: 'research',
    doc_ids: [docB.id],
    local_only: false,
    pin_order: null,
    created_at: '2026-12-25T10:00:00Z',
    updated_at: '2026-12-25T10:00:00Z',
    payload: makeSandboxCanvasSurface('surf_brief_b', 'RoFormer Rotation Brief', 'RoPE Ready'),
  }
  const artifactState = await mockArtifactsApi(page, [seededBrief])

  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { conversation, messages: [{ id: 1, role: 'user', content: 'Hello' }, { id: 2, role: 'assistant', content: 'Ready.' }] } })
    : route.fulfill({ json: { conversations: [conversation], papers: { [docA.id]: { title: docA.metadata.title, document_mode: 'research', name: '', pin_order: null, locked: false } } } }))

  const liveSurface = {
    ...makeSandboxCanvasSurface('surf_live_1', 'EEGNet Filter Dashboard', 'Filter Active'),
    artifactId: 'art_live_1',
  }
  await page.route('**/api/chat/stream', route => {
    artifactState.artifacts.unshift({
      id: 'art_live_1',
      title: 'EEGNet Filter Dashboard',
      caption: 'Interactive bandpass filter dashboard',
      artifact_kind: 'sandbox_visual',
      source_kind: 'chat_document',
      source_conversation_id: conversation.id,
      source_conversation_exists: true,
      source_message_id: 99,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: null,
      created_at: '2026-12-30T12:00:00Z',
      updated_at: '2026-12-30T12:00:00Z',
      payload: liveSurface,
    })
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse([
        ['context', { mode: 'standalone', a2ui_enabled: true, sandbox_visual_allowed: true }],
        ['answer', { delta: 'Generated the filter dashboard.' }],
        ['evidence', { items: [] }],
        ['verification', { status: 'not_run', risks: [] }],
        ['a2ui', liveSurface],
        ['done', { answer_message_id: 99 }],
      ]),
    })
  })

  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await page.click('#page-chats .aic-row[data-type="conv"]')
  await expect(page.locator('#ai-panel-inline')).toBeVisible()

  // Mark the mounted inline panel so we prove switching tabs never unmounts it.
  await page.evaluate(() => {
    document.getElementById('ai-panel-inline').dataset.e2eIdentity = 'keep-alive'
  })

  // Send a chat message whose SSE response streams a SandboxVisual with artifactId.
  await page.fill('#ai-panel-inline-input', 'Visualize bandpass filter')
  await page.click('#ai-panel-inline-send')
  await expect(page.locator('#ai-panel-inline-messages iframe.a2ui-sandbox-frame').first()).toBeVisible()

  // Badge auto-refreshes to 2 via easypaper:artifacts-updated.
  const artifactsTab = page.locator('#page-chats .aic-mode-tab[data-mode="artifacts"]')
  await expect(artifactsTab.locator('.aic-mode-badge')).toHaveText('2')

  // Switch to 아티팩트 tab and verify inline panel stays mounted (hidden).
  await artifactsTab.click()
  await expect(page.locator('#ai-panel-inline')).toHaveAttribute('data-e2e-identity', 'keep-alive')
  await expect(page.locator('#ai-panel-inline')).toBeHidden()
  await expect(page.locator('#page-chats .aic-pane-main .aic-row')).toHaveCount(2)

  // Open the newly auto-archived artifact and verify interactive canvas renders.
  await page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'EEGNet Filter Dashboard' }).locator('.aic-row-open').click()
  const stageFrame = page.locator('.aic-artifact-stage-body iframe.a2ui-sandbox-frame')
  await expect(stageFrame).toBeVisible()
  await expect(stageFrame.contentFrame().locator('#viz-badge')).toHaveText('Filter Active')
  await expect(stageFrame.contentFrame().locator('#viz-badge')).toHaveAttribute('data-drawn', 'yes')

  // Filter by Brief -> only RoFormer brief shown.
  await page.locator('#page-chats .aic-artifact-filter').selectOption('brief')
  await expect(page.locator('#page-chats .aic-pane-main .aic-row')).toHaveCount(1)
  await expect(page.locator('#page-chats .aic-pane-main .aic-row').first()).toContainText('RoFormer Rotation Brief')

  // Filter by paper drill-down -> open EEGNet group and go back.
  await page.locator('#page-chats .aic-artifact-filter').selectOption('paper')
  await expect(page.locator('#page-chats .aic-pane-main .aic-row')).toHaveCount(2)
  await page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'EEGNet Compact CNN' }).locator('.aic-row-open').click()
  await expect(page.locator('#page-chats .aic-slider')).toHaveClass(/drilled/)
  await expect(page.locator('#page-chats .aic-pane-detail .aic-row')).toHaveCount(1)
  await page.locator('#page-chats .aic-back-btn').click()
  await expect(page.locator('#page-chats .aic-slider')).not.toHaveClass(/drilled/)

  // Search works across caption/title/paper.
  await page.locator('#page-chats .aic-artifact-filter').selectOption('all')
  await page.locator('#page-chats .aic-artifact-search').fill('rotary')
  await expect(page.locator('#page-chats .aic-pane-main .aic-row')).toHaveCount(1)
  await expect(page.locator('#page-chats .aic-pane-main .aic-row').first()).toContainText('RoFormer Rotation Brief')
  await page.locator('#page-chats .aic-artifact-search').fill('')
  await expect(page.locator('#page-chats .aic-pane-main .aic-row')).toHaveCount(2)

  // Pin RoFormer brief via stage action -> moves to top.
  await page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'RoFormer Rotation Brief' }).locator('.aic-row-open').click()
  await expect(page.locator('.aic-artifact-stage-title')).toHaveText('RoFormer Rotation Brief')
  await page.locator('.aic-artifact-stage-actions [data-stage-action="pin"]').click()
  await expect(page.locator('#page-chats .aic-pane-main .aic-row').first()).toContainText('RoFormer Rotation Brief')
  await expect(page.locator('#page-chats .aic-pane-main .aic-row').first()).toHaveClass(/pinned/)

  // Rename via stage button.
  await page.locator('.aic-artifact-stage-actions [data-stage-action="rename"]').click()
  await page.locator('.custom-confirm-modal .folder-dialog-input').fill('RoPE Angles Renamed')
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(page.locator('.aic-artifact-stage-title')).toHaveText('RoPE Angles Renamed')
  await expect(page.locator('#page-chats .aic-pane-main .aic-row').first()).toContainText('RoPE Angles Renamed')

  // Jump back to source chat from EEGNet artifact -> inline panel stays mounted with same identity.
  await page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'EEGNet Filter Dashboard' }).locator('.aic-row-open').click()
  await page.locator('.aic-artifact-stage-actions [data-stage-action="open-chat"]').click()
  await expect(page.locator('#ai-panel-inline')).toBeVisible()
  await expect(page.locator('#ai-panel-inline')).toHaveAttribute('data-e2e-identity', 'keep-alive')

  // Switch back to 아티팩트 and delete the renamed brief.
  await artifactsTab.click()
  await page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'RoPE Angles Renamed' }).locator('.aic-row-open').click()
  await page.locator('.aic-artifact-stage-actions [data-stage-action="delete"]').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(page.locator('#page-chats .aic-pane-main .aic-row')).toHaveCount(1)
  await expect(page.locator('.aic-artifact-stage-empty')).toBeVisible()
})

test('Notes → 아티팩트 shows badge without altering 전체 count, cleans up iframes on switch, and opens artifact in AI Chats', async ({ page }) => {
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [docA] })

  await mockArtifactsApi(page, [
    {
      id: 'art_note_brief',
      title: 'EEGNet Brief Visual',
      caption: 'Briefing diagram',
      artifact_kind: 'sandbox_visual',
      source_kind: 'brief',
      source_conversation_id: null,
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: 0,
      created_at: '2026-12-28T10:00:00Z',
      updated_at: '2026-12-28T10:00:00Z',
      payload: makeSandboxCanvasSurface('surf_note_brief', 'EEGNet Brief Visual', 'Notes Canvas'),
    },
    {
      id: 'art_note_a2ui',
      title: 'EEGNet Metric Tabs',
      caption: 'A2UI declarative metrics',
      artifact_kind: 'a2ui',
      source_kind: 'chat_document',
      source_conversation_id: null,
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: null,
      created_at: '2026-12-27T10:00:00Z',
      updated_at: '2026-12-27T10:00:00Z',
      payload: makeA2uiSurface('surf_note_a2ui', 'EEGNet Metric Tabs'),
    },
  ])
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [], papers: {} } }))

  await gotoApp(page)
  await page.evaluate(id => {
    localStorage.setItem(`easypaper_annotations_${id}`, JSON.stringify({
      page_1: [{ type: 'highlight', text: 'key claim', startOffset: 0, endOffset: 9, color: '#eab308', createdAt: '2026-12-01T00:00:00Z' }],
    }))
    localStorage.setItem(`easypaper_memos_${id}`, JSON.stringify({
      page_1: [{ id: 'memo_1', pageNum: 1, content: 'paper note', x: 10, y: 10 }],
    }))
  }, docA.id)

  await page.click('.sidebar-nav-item[data-page="notes"]')
  const artifactsTab = page.locator('.notes-tab-btn[data-subtab="artifacts"]')
  const allTab = page.locator('.notes-tab-btn[data-subtab="all"]')
  await expect(artifactsTab.locator('.notes-tab-count')).toHaveText('2')
  // 전체 counts annotations (1 highlight + 1 memo = 2), unaffected by artifacts.
  await expect(allTab.locator('.notes-tab-count')).toHaveText('2')

  await artifactsTab.click()
  const cards = page.locator('.notes-artifact-card')
  await expect(cards).toHaveCount(2)
  const noteFrame = cards.first().locator('iframe.a2ui-sandbox-frame')
  await expect(noteFrame).toBeVisible()
  await expect(noteFrame.contentFrame().locator('#viz-badge')).toHaveText('Notes Canvas')
  await expect(cards.nth(1).locator('.a2ui-metric-value')).toHaveText('92.4%')

  // Switch away -> iframes are cleaned up completely; switch back -> clean re-mount.
  await page.locator('.notes-tab-btn[data-subtab="memo"]').click()
  await expect(page.locator('.notes-tab-content iframe.a2ui-sandbox-frame')).toHaveCount(0)
  await artifactsTab.click()
  await expect(page.locator('.notes-tab-content iframe.a2ui-sandbox-frame')).toHaveCount(1)

  // Deep link to AI Chats → 아티팩트 selects that exact artifact.
  await cards.nth(1).locator('a[href="#chats?artifact=art_note_a2ui"]').click()
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#chats?artifact=art_note_a2ui')
  await expect(page.locator('#page-chats.active')).toBeVisible()
  await expect(page.locator('#page-chats .aic-mode-tab[data-mode="artifacts"]')).toHaveClass(/active/)
  await expect(page.locator('.aic-artifact-stage-title')).toHaveText('EEGNet Metric Tabs')
  await expect(page.locator('.aic-artifact-stage-body .a2ui-metric-value')).toHaveText('92.4%')
  expect(pageErrors.filter(m => !m.includes('localStorage'))).toEqual([])
})

test('Exports standalone .html and valid 2x .png from mounted SandboxVisual, unmounted list kebab menu, and declarative A2UI', async ({ page }) => {
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [docA] })
  await mockArtifactsApi(page, [
    {
      id: 'art_sb_mounted',
      title: 'Mounted Canvas Visual',
      caption: 'Uses color-mix and canvas',
      artifact_kind: 'sandbox_visual',
      source_kind: 'chat_document',
      source_conversation_id: null,
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: 0,
      created_at: '2026-12-30T10:00:00Z',
      updated_at: '2026-12-30T10:00:00Z',
      payload: makeSandboxCanvasSurface('surf_mounted', 'Mounted Canvas Visual', 'Mounted Ready'),
    },
    {
      id: 'art_sb_unmounted',
      title: 'Unmounted Scripted Canvas',
      caption: 'Captured offscreen via kebab menu',
      artifact_kind: 'sandbox_visual',
      source_kind: 'brief',
      source_conversation_id: null,
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: null,
      created_at: '2026-12-29T10:00:00Z',
      updated_at: '2026-12-29T10:00:00Z',
      payload: makeSandboxCanvasSurface('surf_unmounted', 'Unmounted Scripted Canvas', 'Offscreen Ready'),
    },
    {
      id: 'art_a2ui_export',
      title: 'Declarative Score Widget',
      caption: 'Tabs and BarChart export',
      artifact_kind: 'a2ui',
      source_kind: 'chat_document',
      source_conversation_id: null,
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: null,
      created_at: '2026-12-28T10:00:00Z',
      updated_at: '2026-12-28T10:00:00Z',
      payload: makeA2uiSurface('surf_a2ui_exp', 'Declarative Score Widget'),
    },
  ])
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [], papers: {} } }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#chats?artifact=art_sb_mounted' })
  const stageFrame = page.locator('.aic-artifact-stage-body iframe.a2ui-sandbox-frame')
  await expect(stageFrame).toBeVisible()
  await expect(stageFrame.contentFrame().locator('#viz-badge')).toHaveAttribute('data-drawn', 'yes')

  // 1. Standalone HTML download from SandboxVisual
  const [sbHtmlDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.aic-artifact-stage-actions [data-stage-action="export-html"]').click(),
  ])
  expect(sbHtmlDownload.suggestedFilename()).toMatch(/\.html$/)
  const sbHtml = (await readDownloadBuffer(sbHtmlDownload)).toString('utf8')
  expect(sbHtml.toLowerCase()).toContain('<!doctype html>')
  expect(sbHtml).toContain('<title>Mounted Canvas Visual</title>')
  expect(sbHtml).toContain('window.easypaper = Object.freeze')
  expect(sbHtml).toContain('viz: createVizRuntime()')
  expect(sbHtml).toContain('setupCanvas: setupCanvas')
  expect(sbHtml).toContain('--ep-accent:')
  expect(sbHtml).toContain('--ep-surface:')

  // 2. 2× PNG download from mounted SandboxVisual (live <canvas> + color-mix())
  const [sbMountedPng] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.aic-artifact-stage-actions [data-stage-action="export-png"]').click(),
  ])
  expect(sbMountedPng.suggestedFilename()).toMatch(/\.png$/)
  assertValidPng(await readDownloadBuffer(sbMountedPng), 'mounted SandboxVisual')

  // 3. 2× PNG download from unmounted SandboxVisual via list kebab menu
  const unmountedRow = page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'Unmounted Scripted Canvas' })
  await unmountedRow.hover()
  await unmountedRow.locator('[data-action="menu"]').click()
  const [sbUnmountedPng] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.chat-item-menu').getByRole('menuitem', { name: 'PNG 내보내기' }).click(),
  ])
  expect(sbUnmountedPng.suggestedFilename()).toMatch(/\.png$/)
  assertValidPng(await readDownloadBuffer(sbUnmountedPng), 'unmounted SandboxVisual')
  // Confirm temporary offscreen iframe was removed after capture.
  await expect(page.locator('body > iframe[sandbox="allow-scripts"]')).toHaveCount(0)

  // 4. Standalone HTML & 2× PNG download from declarative A2UI surface
  await page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'Declarative Score Widget' }).locator('.aic-row-open').click()
  await expect(page.locator('.aic-artifact-stage-body .a2ui-metric-value')).toHaveText('92.4%')

  const [a2uiHtmlDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.aic-artifact-stage-actions [data-stage-action="export-html"]').click(),
  ])
  expect(a2uiHtmlDownload.suggestedFilename()).toMatch(/\.html$/)
  const a2uiHtml = (await readDownloadBuffer(a2uiHtmlDownload)).toString('utf8')
  expect(a2uiHtml.toLowerCase()).toContain('<!doctype html>')
  expect(a2uiHtml).toContain('<title>Declarative Score Widget</title>')
  expect(a2uiHtml).toContain('a2ui-tab-btn')
  expect(a2uiHtml).toContain('<script>')

  const [a2uiPngDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.aic-artifact-stage-actions [data-stage-action="export-png"]').click(),
  ])
  expect(a2uiPngDownload.suggestedFilename()).toMatch(/\.png$/)
  assertValidPng(await readDownloadBuffer(a2uiPngDownload), 'declarative A2UI')
  expect(pageErrors.filter(m => !m.includes('localStorage'))).toEqual([])
})

test('Renaming or deleting selected artifact in Notes updates or clears the AI Chats stage on return', async ({ page }) => {
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [docA] })
  await mockArtifactsApi(page, [
    {
      id: 'art_cross_sync',
      title: 'Initial Cross-Page Title',
      caption: 'Cross-page stage reconciliation',
      artifact_kind: 'a2ui',
      source_kind: 'chat_document',
      source_conversation_id: null,
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: null,
      created_at: '2026-12-30T10:00:00Z',
      updated_at: '2026-12-30T10:00:00Z',
      payload: makeA2uiSurface('surf_cross_sync', 'Initial Cross-Page Title'),
    },
  ])
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [], papers: {} } }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#chats?artifact=art_cross_sync' })
  await expect(page.locator('.aic-artifact-stage-title')).toHaveText('Initial Cross-Page Title')

  // Rename in Notes → 아티팩트
  await page.click('.sidebar-nav-item[data-page="notes"]')
  await page.locator('.notes-tab-btn[data-subtab="artifacts"]').click()
  const noteCard = page.locator('.notes-artifact-card[data-artifact-id="art_cross_sync"]')
  await expect(noteCard).toBeVisible()
  await noteCard.locator('[data-artifact-action="rename"]').click()
  await page.locator('.custom-confirm-modal .folder-dialog-input').fill('Renamed In Notes')
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(noteCard.locator('.notes-artifact-card-title')).toHaveText('Renamed In Notes')

  // Return to AI Chats -> stage header reflects fresh title
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await expect(page.locator('.aic-artifact-stage-title')).toHaveText('Renamed In Notes')

  // Delete in Notes → 아티팩트
  await page.click('.sidebar-nav-item[data-page="notes"]')
  await page.locator('.notes-tab-btn[data-subtab="artifacts"]').click()
  await page.locator('.notes-artifact-card[data-artifact-id="art_cross_sync"] [data-artifact-action="delete"]').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(page.locator('.notes-artifact-card')).toHaveCount(0)

  // Return to AI Chats -> ghost deleted artifact is cleared
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await expect(page.locator('.aic-artifact-stage-empty')).toBeVisible()
  await expect(page.locator('.aic-artifact-stage-title')).toHaveCount(0)
  expect(pageErrors.filter(m => !m.includes('localStorage'))).toEqual([])
})

test('Deleted source conversation hides source-chat button and local_only SandboxVisual renders fallbackText with PNG disabled', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockBaseRoutes(page, { documents: [docA] })
  await mockArtifactsApi(page, [
    {
      id: 'art_orphan',
      title: 'Survived Chat Deletion',
      caption: 'Source conversation is gone',
      artifact_kind: 'a2ui',
      source_kind: 'chat_document',
      source_conversation_id: 'conv_deleted_99',
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: false,
      pin_order: 0,
      created_at: '2026-12-29T10:00:00Z',
      updated_at: '2026-12-29T10:00:00Z',
      payload: makeA2uiSurface('surf_orphan', 'Survived Chat Deletion'),
    },
    {
      id: 'art_local_sb',
      title: 'Private Clinical Diagram',
      caption: 'Local-only sandbox restricted',
      artifact_kind: 'sandbox_visual',
      source_kind: 'chat_document',
      source_conversation_id: null,
      source_conversation_exists: false,
      document_mode: 'research',
      doc_ids: [docA.id],
      local_only: true,
      pin_order: null,
      created_at: '2026-12-28T10:00:00Z',
      updated_at: '2026-12-28T10:00:00Z',
      payload: makeLocalOnlySandboxSurface(
        'surf_local_sb',
        'Private Clinical Diagram',
        'Local-only preview disabled for safety.',
      ),
    },
  ])
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [], papers: {} } }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#chats?artifact=art_orphan' })
  await expect(page.locator('.aic-artifact-stage-title')).toHaveText('Survived Chat Deletion')
  await expect(page.locator('.aic-artifact-stage-actions [data-stage-action="open-chat"]')).toHaveCount(0)

  const orphanRow = page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'Survived Chat Deletion' })
  await orphanRow.hover()
  await orphanRow.locator('[data-action="menu"]').click()
  await expect(page.locator('.chat-item-menu [data-action="open-chat"]')).toHaveCount(0)
  await page.keyboard.press('Escape')

  // local_only SandboxVisual shows fallbackText, never mounts an iframe, and disables PNG export.
  await page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'Private Clinical Diagram' }).locator('.aic-row-open').click()
  await expect(page.locator('.aic-artifact-stage')).toContainText('로컬 전용')
  await expect(page.locator('.aic-artifact-stage-body')).toContainText('Local-only preview disabled for safety.')
  await expect(page.locator('.aic-artifact-stage-body iframe.a2ui-sandbox-frame')).toHaveCount(0)
  await expect(page.locator('.aic-artifact-stage-actions [data-stage-action="export-png"]')).toBeDisabled()

  const localRow = page.locator('#page-chats .aic-pane-main .aic-row', { hasText: 'Private Clinical Diagram' })
  await localRow.hover()
  await localRow.locator('[data-action="menu"]').click()
  await expect(page.locator('.chat-item-menu [data-action="export-png"]')).toBeDisabled()
  await page.keyboard.press('Escape')

  // Also verify inside Notes → 아티팩트.
  await page.click('.sidebar-nav-item[data-page="notes"]')
  await page.locator('.notes-tab-btn[data-subtab="artifacts"]').click()
  const localCard = page.locator('.notes-artifact-card[data-artifact-id="art_local_sb"]')
  await expect(localCard).toContainText('Local-only preview disabled for safety.')
  await expect(localCard.locator('iframe.a2ui-sandbox-frame')).toHaveCount(0)
  await expect(localCard.locator('[data-artifact-action="export-png"]')).toBeDisabled()
})
