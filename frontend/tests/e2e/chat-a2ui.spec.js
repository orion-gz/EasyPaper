import { test, expect } from '@playwright/test'
import { activeReader, openReaderTools, mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

const docA = {
  id: 'a2ui-doc-a', filename: 'paper-a.pdf', total_pages: 4,
  created_at: '2026-01-01T00:00:00Z', metadata: { title: 'Sparse Attention Paper' },
  translated_pages: [], document_mode: 'research', document_type: 'research_paper',
  source_language: 'en', detected_source_language: 'en', preferred_target_language: 'ko',
  processing_policy: 'inherit', content_revision: 1,
}

const docB = {
  id: 'a2ui-doc-b', filename: 'paper-b.pdf', total_pages: 6,
  created_at: '2026-01-02T00:00:00Z', metadata: { title: 'Dense Transformer Paper' },
  translated_pages: [], document_mode: 'research', document_type: 'research_paper',
  source_language: 'en', detected_source_language: 'en', preferred_target_language: 'ko',
  processing_policy: 'inherit', content_revision: 1,
}

function sse(frames) {
  return frames.map(([name, payload]) =>
    'event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n'
  ).join('')
}

const SAVED_PRIMITIVES_SURFACE = {
  version: '1.0',
  surfaceId: 'msg_saved_1',
  catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
  rootId: 'root',
  dataModel: { temp: 0.5 },
  components: [
    { id: 'root', type: 'Column', children: ['tabs', 'slider', 'temp_text', 'quiz', 'actions'] },
    {
      id: 'tabs',
      type: 'Tabs',
      defaultTabId: 'metrics',
      tabs: [
        { id: 'metrics', label: 'Metrics', childId: 'm_grid' },
        { id: 'bars', label: 'Chart', childId: 'bar_1' },
      ],
    },
    { id: 'm_grid', type: 'Grid', columns: 2, children: ['m1', 'chip1'] },
    { id: 'm1', type: 'Metric', label: 'Accuracy', value: '94.2%', delta: '+2.1%', doc_id: 'a2ui-doc-a', page_num: 2 },
    { id: 'chip1', type: 'CitationChip', doc_id: 'a2ui-doc-a', page_num: 2, label: 'p.2 Source', quote: 'Block-sparse attention achieves 94.2%.' },
    { id: 'bar_1', type: 'BarChart', title: 'Scores', items: [{ label: 'Sparse', value: 94.2 }, { label: 'Dense', value: 91.0 }], unit: '%' },
    { id: 'slider', type: 'Slider', label: 'Temperature', min: 0.1, max: 2.0, step: 0.1, unit: 'T', bindPath: '/temp', defaultValue: 0.5 },
    { id: 'temp_text', type: 'Text', text: 'Selected T = {{ /temp }}' },
    {
      id: 'quiz',
      type: 'ChoiceGroup',
      label: 'Core technique?',
      kind: 'radio',
      bindPath: '/quiz/q1',
      options: [
        { id: 'a', label: 'Block-sparse attention' },
        { id: 'b', label: 'Random dropout' },
      ],
      correctOptionId: 'a',
      explanation: 'See section 3 on page 2.',
    },
    { id: 'actions', type: 'Row', children: ['reveal_btn', 'submit_btn'] },
    { id: 'reveal_btn', type: 'Button', label: 'Check Answer', variant: 'secondary', action: { scope: 'local', name: 'reveal_answers' } },
    {
      id: 'submit_btn',
      type: 'Button',
      label: 'Ask with selection',
      variant: 'primary',
      action: { scope: 'agent', name: 'submit_form', prompt: 'Follow up with settings', includePaths: ['/temp', '/quiz/q1'] },
    },
  ],
}

const SANDBOX_SURFACE = {
  version: '1.0',
  surfaceId: 'msg_sandbox_2',
  catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
  rootId: 'root',
  dataModel: {},
  components: [
    { id: 'root', type: 'Column', children: ['vis'] },
    {
      id: 'vis',
      type: 'SandboxVisual',
      title: 'Attention Heatmap',
      height: 200,
      html: '<div id="box">Sandbox Ready</div><button id="go" type="button">Ask AI</button>',
      css: '#box { font-weight: 700; }',
      js: 'document.getElementById("go").addEventListener("click", () => window.easypaper.emitAction({ scope: "agent", name: "ask_followup", prompt: "Explain peak weight" }));',
    },
  ],
}

test('A2UI primitives, reactive bindings, quiz grading, SandboxVisual bridge, and agent actions work end-to-end', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [docA, docB] })
  await page.route('**/api/settings/system', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ollama_host: 'http://localhost:11434', available_models: [],
      default_ai_provider: 'openai', default_ai_model: 'gpt-4o',
      trans_provider: 'openai', trans_model: 'gpt-4o', chat_provider: 'openai', chat_model: 'gpt-4o',
      analysis_provider: 'openai', analysis_model: 'gpt-4o', library_provider: 'openai', library_model: 'gpt-4o',
      openai_api_key: 'sk-test', gemini_api_key: '', claude_api_key: '', translation_prompt_template: '',
    }),
  }))
  const conversation = { id: 'conv_doc_1', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Summarize with quiz', content_revision: 1, stale: false },
            {
              id: 2,
              role: 'assistant',
              content: 'Here is the summary.',
              content_revision: 1,
              stale: false,
              evidence: [],
              ui: SAVED_PRIMITIVES_SURFACE,
            },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))
  await page.route('**/api/library/*/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))

  const chatRequests = []
  await page.route('**/api/chat/stream', async route => {
    const body = route.request().postDataJSON()
    chatRequests.push(body)
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse([
        ['context', { mode: 'standalone', page_num: null, visual_included: false, a2ui_enabled: true, sandbox_visual_allowed: true }],
        ['answer', { delta: 'Interactive visual generated.' }],
        ['evidence', { items: [] }],
        ['verification', { status: 'not_run', risks: [] }],
        ['a2ui', SANDBOX_SURFACE],
        ['done', { answer_message_id: 42 }],
      ]),
    })
  })

  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await page.click('#page-chats .aic-row')
  await expect(page.locator('#ai-panel-inline')).toBeVisible()

  const surface = page.locator('#ai-panel-inline-messages .a2ui-surface').first()
  await expect(surface).toBeVisible()
  await expect(surface.locator('.a2ui-metric-value')).toHaveText('94.2%')

  // Tabs switching
  await surface.locator('.a2ui-tab-btn', { hasText: 'Chart' }).click()
  await expect(surface.locator('.a2ui-barchart')).toBeVisible()

  // Reactive Slider -> Text interpolation
  await expect(surface.locator('[data-a2ui-id="temp_text"]')).toContainText('Selected T = 0.5')
  await surface.locator('[data-a2ui-id="slider"] input[type="range"]').fill('1.3')
  await surface.locator('[data-a2ui-id="slider"] input[type="range"]').dispatchEvent('input')
  await expect(surface.locator('[data-a2ui-id="temp_text"]')).toContainText('Selected T = 1.3')

  // Quiz instant grading via reveal_answers
  await surface.locator('.a2ui-choice-option', { hasText: 'Block-sparse attention' }).click()
  await surface.locator('.a2ui-btn', { hasText: 'Check Answer' }).click()
  await expect(surface.locator('.a2ui-choice-feedback')).toContainText('See section 3 on page 2.')

  // Submit form -> sends structured ui_action to /api/chat/stream & mounts SandboxVisual
  await surface.locator('.a2ui-btn', { hasText: 'Ask with selection' }).click()
  await expect.poll(() => chatRequests.length).toBe(1)
  expect(chatRequests[0].enable_ui).toBe(true)
  expect(chatRequests[0].enable_sandbox_visual).toBe(true)
  expect(chatRequests[0].ui_action.action_name).toBe('submit_form')
  expect(chatRequests[0].ui_action.context['/temp']).toBe(1.3)
  expect(chatRequests[0].ui_action.context['/quiz/q1']).toBe('a')

  // Verify SandboxVisual iframe isolation attributes, tight height (no 640px grey band), & postMessage action bridge
  const frameEl = page.locator('#ai-panel-inline-messages iframe.a2ui-sandbox-frame').last()
  await expect(frameEl).toBeVisible()
  expect(await frameEl.getAttribute('sandbox')).toBe('allow-scripts')
  await page.waitForTimeout(200)
  const frameBox = await frameEl.boundingBox()
  expect(frameBox.height).toBeLessThan(360)

  const frame = page.frameLocator('#ai-panel-inline-messages iframe.a2ui-sandbox-frame').last()
  await expect(frame.locator('#box')).toHaveText('Sandbox Ready')
  await frame.locator('#go').click()
  await expect.poll(() => chatRequests.length).toBe(2)
  expect(chatRequests[1].ui_action.action_name).toBe('ask_followup')
  expect(chatRequests[1].messages.at(-1).content).toContain('Explain peak weight')
})

test('Compare chat streams A2UI Table patches and supports sorting/filtering', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [docA, docB] })
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { messages: [] } })
    : route.fulfill({ json: { conversations: [] } }))
  const tableSurface = {
    version: '1.0',
    surfaceId: 'cmp_9',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'tbl',
    dataModel: {},
    components: [{
      id: 'tbl',
      type: 'Table',
      title: 'Paper Comparison',
      sortable: true,
      searchable: true,
      columns: [
        { key: 'paper', label: 'Paper' },
        { key: 'score', label: 'Score' },
      ],
      rows: [
        { paper: 'Dense Transformer', score: '91.0', _doc_id: docB.id, _page_num: 3 },
        { paper: 'Sparse Attention', score: '94.2', _doc_id: docA.id, _page_num: 2 },
      ],
    }],
  }
  const compareRequests = []
  await page.route('**/api/chat/compare/stream', route => {
    compareRequests.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse([
        ['conversation', { id: 'conv_cmp_1', kind: 'compare', target: `${docA.id},${docB.id}`, title: 'Compare' }],
        ['answer', { delta: 'Comparison ready.' }],
        ['a2ui_status', { state: 'building' }],
        ['a2ui_patch', tableSurface],
        ['a2ui', tableSurface],
        ['done', { answer_message_id: 9 }],
      ]),
    })
  })

  await gotoApp(page)
  await page.evaluate((hash) => { location.hash = hash }, `#compare?ids=${docA.id},${docB.id}`)
  await expect(page.locator('#ai-panel')).toBeVisible()
  await page.fill('#ai-panel-input', 'Compare scores')
  await page.click('#ai-panel-send')

  const table = page.locator('#ai-panel-messages .a2ui-table-card')
  await expect(table).toBeVisible()
  await expect(table.locator('tbody tr')).toHaveCount(2)
  expect(compareRequests[0].enable_ui).toBe(true)
  expect(compareRequests[0].enable_sandbox_visual).toBe(true)

  // Search filter
  await table.locator('.a2ui-table-search').fill('Sparse')
  await expect(table.locator('tbody tr')).toHaveCount(1)
  await expect(table.locator('tbody tr').first()).toContainText('94.2')
})

test('Settings allows toggling SandboxVisual on Ollama/vLLM while showing an advisory warning notice', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [docA] })
  await gotoApp(page)
  await page.click('#sidebar-settings-btn')
  await page.click('#settings-nav-automation')
  await expect(page.locator('#setting-disable-a2ui-widgets')).toBeChecked()
  await expect(page.locator('#setting-disable-a2ui-sandbox')).toBeEnabled()
  await expect(page.locator('#setting-disable-a2ui-sandbox')).toBeChecked()
  await expect(page.locator('#setting-a2ui-sandbox-ollama-note')).toBeVisible()
  // User can turn Sandbox off manually by clicking the visible toggle switch label
  await page.locator('label.toggle-switch:has(#setting-disable-a2ui-sandbox)').click()
  await expect(page.locator('#setting-disable-a2ui-sandbox')).not.toBeChecked()
})

test('ArchitectureDiagram inspector and FormulaExplorer live curve plotter work inside Viewer AI Assistant', async ({ page }) => {
  const vizSurface = {
    version: '1.0',
    surfaceId: 'viewer_viz_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'root',
    dataModel: {},
    components: [
      { id: 'root', type: 'Column', gap: 'sm', children: ['arch', 'eq'] },
      {
        id: 'arch',
        type: 'ArchitectureDiagram',
        title: 'Encoder Block',
        direction: 'TB',
        nodes: [
          { id: 'inp', label: 'Embedding', shape: '[B, L, d]', kind: 'input', page_num: 1, doc_id: docA.id },
          { id: 'attn', label: 'Multi-Head Attention', shape: '[B, L, d]', kind: 'attention', badge: 'h=8', detail: 'Computes scaled dot-product attention across 8 heads.', page_num: 2, doc_id: docA.id },
          { id: 'out', label: 'Layer Output', shape: '[B, L, d]', kind: 'output' },
        ],
        edges: [
          { from: 'inp', to: 'attn', label: 'Q, K, V' },
          { from: 'attn', to: 'out' },
          { from: 'inp', to: 'out', label: '+ Residual', style: 'dashed' },
        ],
      },
      {
        id: 'eq',
        type: 'FormulaExplorer',
        title: 'Softmax Scaling',
        latex: '\\sigma(x / \\tau) = \\frac{1}{1 + e^{-x/\\tau}}',
        terms: [
          { symbol: '\\tau', name: 'Temperature', role: 'Controls sharpness of weights', color: 'accent', doc_id: docA.id, page_num: 2 },
        ],
        params: [
          { name: 'tau', label: 'Temperature τ', min: 0.2, max: 3.0, step: 0.1, defaultValue: 1.0 },
        ],
        curves: [
          { label: 'Sigmoid(x / τ)', expr: '1 / (1 + exp(-x / tau))', color: 'accent' },
        ],
        xRange: [-6, 6],
        xLabel: 'Logit x',
        yLabel: 'Weight',
        doc_id: docA.id,
        page_num: 2,
      },
    ],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/*/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  const conversation = { id: 'conv_viz_1', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Show architecture and formula', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Here are the block diagram and interactive equation.', content_revision: 1, stale: false, evidence: [], ui: vizSurface },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, docA.id)
  await expect(page.locator('.workspace-document-frame:not([hidden])').contentFrame().locator('#document-find')).toBeVisible({ timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel')).toBeVisible()
  const viewerSurface = page.locator('#ai-panel-messages .a2ui-surface').first()
  await expect(viewerSurface).toBeVisible({ timeout: 10000 })

  // Click ArchitectureDiagram node -> opens inspector with detail & shape
  await viewerSurface.locator('.a2ui-arch-node', { hasText: 'Multi-Head Attention' }).click()
  await expect(viewerSurface.locator('.a2ui-arch-detail-name')).toHaveText('Multi-Head Attention')
  await expect(viewerSurface.locator('.a2ui-arch-detail-shape')).toHaveText('[B, L, d]')
  await expect(viewerSurface.locator('.a2ui-arch-detail-body')).toContainText('scaled dot-product attention')

  // Verify FormulaExplorer renders KaTeX math and live-updates SVG curve path without eval
  await expect(viewerSurface.locator('.a2ui-formula-stage .katex').first()).toBeVisible()
  const curvePath = viewerSurface.locator('.a2ui-plot-curve').first()
  await expect(curvePath).toBeVisible()
  const pathBefore = await curvePath.getAttribute('d')
  const formulaSlider = viewerSurface.locator('.a2ui-formula-slider input[type="range"]').first()
  await formulaSlider.fill('0.3')
  await formulaSlider.dispatchEvent('input')
  const pathAfter = await curvePath.getAttribute('d')
  expect(pathAfter).not.toBe(pathBefore)
})

test('Research Graph chat streams SandboxVisual without ReferenceError or iframe kill-switch reload', async ({ page }) => {
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))
  await mockBaseRoutes(page, { documents: [docA, docB] })
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { messages: [] } })
    : route.fulfill({ json: { conversations: [] } }))
  await page.route('**/api/library/graph', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      nodes: [
        { id: `paper:${docA.id}`, doc_id: docA.id, type: 'paper', label: docA.metadata.title, total_pages: 4 },
        { id: `paper:${docB.id}`, doc_id: docB.id, type: 'paper', label: docB.metadata.title, total_pages: 6 },
      ],
      edges: [
        { source: `paper:${docA.id}`, target: `paper:${docB.id}`, type: 'cites', label: 'cites' },
      ],
    }),
  }))
  await page.route('**/api/chat/graph/stream', route => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: sse([
      ['conversation', { id: 'conv_rg_1', kind: 'graph', target: 'graph', title: 'Graph' }],
      ['answer', { delta: 'Graph synthesis complete.' }],
      ['a2ui_status', { state: 'building' }],
      ['a2ui', SANDBOX_SURFACE],
      ['done', { answer_message_id: 1 }],
    ]),
  }))

  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="graph"]')
  await expect(page.locator('#page-graph.active')).toBeVisible()
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel')).toBeVisible()
  await page.fill('#ai-panel-input', 'Visualize graph relation')
  await page.click('#ai-panel-send')

  // Verify iframe renders cleanly and does NOT trip self-navigation error banner
  const frameEl = page.locator('#ai-panel-messages iframe.a2ui-sandbox-frame').first()
  await expect(frameEl).toBeVisible()
  await page.waitForTimeout(300)
  await expect(page.locator('#ai-panel-messages .a2ui-sandbox-error')).toHaveClass(/hidden/)
  const frame = page.frameLocator('#ai-panel-messages iframe.a2ui-sandbox-frame').first()
  await expect(frame.locator('#box')).toHaveText('Sandbox Ready')
  await expect(page.locator('#ai-panel-input')).toBeEnabled()
  expect(pageErrors.filter(m => !m.includes('localStorage'))).toEqual([])
})

test('5 new declarative widgets (AlgorithmStepper, LineScatterChart, MatrixHeatmap, Timeline, CompareDiff) render and interact cleanly', async ({ page }) => {
  const new5Surface = {
    version: '1.0',
    surfaceId: 'new5_surface_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'root',
    dataModel: {},
    components: [
      { id: 'root', type: 'Column', gap: 'sm', children: ['algo', 'plot', 'hm', 'tl', 'diff'] },
      {
        id: 'algo',
        type: 'AlgorithmStepper',
        title: 'Block-Sparse Forward Pass',
        steps: [
          {
            title: 'Score Block Descriptors',
            code: 'S = (Q_blk @ K_blk^T) / sqrt(d)',
            detail: 'Compute coarse routing logits with cost $O((L/B)^2)$.',
            state: [{ name: 'S', value: '[B, h, 64, 64]' }],
            doc_id: docA.id,
            page_num: 2,
          },
          {
            title: 'Select Top-k Key Blocks',
            code: 'Idx = topk(S, k=8)',
            detail: 'Keep the top-$k$ key blocks per query block.',
            state: [{ name: 'Idx', value: '[B, h, 64, 8]' }, { name: 'density', value: '12.5%' }],
            doc_id: docA.id,
            page_num: 3,
          },
        ],
      },
      {
        id: 'plot',
        type: 'LineScatterChart',
        title: 'Compute Scaling Law',
        mode: 'both',
        xScale: 'log',
        xLabel: 'Compute (FLOPs)',
        yLabel: 'Val Loss',
        series: [
          {
            label: 'Block-Sparse',
            color: 'accent',
            points: [
              { x: 10, y: 2.8, label: '100M', doc_id: docA.id, page_num: 3 },
              { x: 100, y: 2.1, label: '1B', highlight: true, doc_id: docA.id, page_num: 4 },
              { x: 1000, y: 1.65, label: '7B', doc_id: docA.id, page_num: 4 },
            ],
          },
          {
            label: 'Dense',
            color: 'neutral',
            dashed: true,
            points: [
              { x: 10, y: 2.9 },
              { x: 100, y: 2.35 },
              { x: 1000, y: 1.92 },
            ],
          },
        ],
      },
      {
        id: 'hm',
        type: 'MatrixHeatmap',
        title: 'Block Routing Weights',
        rows: ['Q0', 'Q1'],
        cols: ['K0', 'K1'],
        values: [[0.84, 0.16], [0.22, 0.78]],
        tone: 'accent',
        showValues: true,
        doc_id: docA.id,
        page_num: 4,
      },
      {
        id: 'tl',
        type: 'Timeline',
        title: 'Sparse Attention Lineage',
        events: [
          { date: '2020', title: 'Longformer', summary: 'Local window + global tokens.', doc_id: docB.id },
          { date: '2025', title: 'Dynamic Block-Sparse', summary: 'Learnable router over block summaries.', badge: 'This paper', highlight: true, doc_id: docA.id, page_num: 1 },
        ],
      },
      {
        id: 'diff',
        type: 'CompareDiff',
        title: 'Dense vs Block-Sparse',
        leftTitle: 'Dense Baseline',
        rightTitle: 'Proposed Method',
        leftTone: 'neutral',
        rightTone: 'accent',
        items: [
          {
            aspect: 'Complexity',
            left: 'Quadratic $O(L^2)$ attention matrix.',
            right: 'Sub-quadratic $O(L \\cdot kB)$ routed blocks.',
            left_doc_id: docB.id,
            left_page_num: 2,
            right_doc_id: docA.id,
            right_page_num: 2,
          },
        ],
      },
    ],
  }

  await mockBaseRoutes(page, { documents: [docA, docB] })
  const conversation = { id: 'conv_new5', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Show all 5 new widgets', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Here are the 5 declarative widgets.', content_revision: 1, stale: false, evidence: [], ui: new5Surface },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await page.click('#page-chats .aic-row')
  await expect(page.locator('#ai-panel-inline')).toBeVisible()
  const surface = page.locator('#ai-panel-inline-messages .a2ui-surface').first()
  await expect(surface).toBeVisible()

  // 1. AlgorithmStepper: initial step 1 -> click Next -> step 2 & state chips + dynamic KaTeX
  await expect(surface.locator('.a2ui-algo-counter')).toHaveText('1 / 2')
  await expect(surface.locator('.a2ui-algo-detail .katex').first()).toBeVisible()
  await surface.locator('.a2ui-algo-nav-btn[data-dir="next"]').click()
  await expect(surface.locator('.a2ui-algo-counter')).toHaveText('2 / 2')
  await expect(surface.locator('.a2ui-algo-detail .katex').first()).toBeVisible()
  await expect(surface.locator('.a2ui-algo-state')).toContainText('density')
  await expect(surface.locator('.a2ui-algo-state')).toContainText('12.5%')

  // 2. LineScatterChart: click highlighted point -> updates aria-pressed, readout bar & p.4
  const highlightPt = surface.locator('.a2ui-plot-point.is-highlight').first()
  await highlightPt.click()
  await expect(highlightPt).toHaveAttribute('aria-pressed', 'true')
  await expect(surface.locator('.a2ui-chart-readout')).toContainText('Block-Sparse')
  await expect(surface.locator('.a2ui-chart-readout')).toContainText('1B')
  await expect(surface.locator('.a2ui-chart-readout')).toContainText('(100, 2.1)')
  await expect(surface.locator('.a2ui-chart-readout .a2ui-page-pill')).toContainText('p.4')

  // 3. MatrixHeatmap: click cell (0, 0) -> updates readout bar & pins selection
  await surface.locator('.a2ui-heatmap-cell[data-row-index="0"][data-col-index="0"]').click()
  await expect(surface.locator('.a2ui-heatmap-readout')).toContainText('Q0 × K0')
  await expect(surface.locator('.a2ui-heatmap-readout')).toContainText('0.84')

  // 4. Timeline: highlight item & document link button
  await expect(surface.locator('.a2ui-timeline-item.is-highlight')).toContainText('Dynamic Block-Sparse')
  await expect(surface.locator('.a2ui-timeline-item').first().locator('.a2ui-page-pill')).toBeVisible()

  // 5. CompareDiff: both columns & KaTeX math render cleanly
  await expect(surface.locator('.a2ui-diff-cols')).toContainText('Dense Baseline')
  await expect(surface.locator('.a2ui-diff-cols')).toContainText('Proposed Method')
  await expect(surface.locator('.a2ui-diff-text .katex').first()).toBeVisible()
})

test('ArchitectureDiagram renders 2.5D stacked cards, parallel ghost arrows, brace label, and BT flow', async ({ page }) => {
  const mhaSurface = {
    version: '1.0',
    surfaceId: 'mha_25d_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'arch',
    dataModel: {},
    components: [
      {
        id: 'arch',
        type: 'ArchitectureDiagram',
        title: 'Multi-Head Attention',
        direction: 'BT',
        nodes: [
          { id: 'v', label: 'V', kind: 'input' },
          { id: 'k', label: 'K', kind: 'input' },
          { id: 'q', label: 'Q', kind: 'input' },
          { id: 'lv', label: 'Linear', kind: 'module', stack: true },
          { id: 'lk', label: 'Linear', kind: 'module', stack: true },
          { id: 'lq', label: 'Linear', kind: 'module', stack: true },
          {
            id: 'attn',
            label: 'Scaled Dot-Product Attention',
            shape: '[B, h, L, d_k]',
            kind: 'attention',
            stack: true,
            stackLabel: 'h',
            detail: 'Parallel scaled dot-product attention across h heads.',
            page_num: 4,
            doc_id: docA.id,
          },
          { id: 'concat', label: 'Concat', kind: 'data' },
          { id: 'out', label: 'Linear', kind: 'output' },
        ],
        edges: [
          { from: 'v', to: 'lv' },
          { from: 'k', to: 'lk' },
          { from: 'q', to: 'lq' },
          { from: 'lv', to: 'attn' },
          { from: 'lk', to: 'attn' },
          { from: 'lq', to: 'attn' },
          { from: 'attn', to: 'concat' },
          { from: 'concat', to: 'out' },
        ],
      },
    ],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  const conversation = { id: 'conv_mha', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Multi-Head Attention 구조도 그려줘', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Multi-Head Attention의 2.5D 입체 구조도입니다.', content_revision: 1, stale: false, evidence: [], ui: mhaSurface },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await page.click('#page-chats .aic-row')
  const surface = page.locator('#ai-panel-inline-messages .a2ui-surface').first()
  await expect(surface).toBeVisible()

  // 4 stacked nodes (3 Linear + Scaled Dot-Product Attention) => 8 back stack rects (2 per stacked node)
  await expect(surface.locator('.a2ui-arch-node.is-stacked')).toHaveCount(4)
  await expect(surface.locator('.a2ui-arch-node-stack')).toHaveCount(8)
  // Brace + "h" label on Scaled Dot-Product Attention
  await expect(surface.locator('.a2ui-arch-stack-brace')).toHaveCount(1)
  await expect(surface.locator('.a2ui-arch-stack-label')).toHaveText('h')
  // Ghost parallel edges for the 7 edges touching stacked nodes (2 each = 14)
  await expect(surface.locator('.a2ui-arch-edge--stack')).toHaveCount(14)

  // Click stacked Attention node -> opens inspector with full label, shape, and stack chip
  await surface.locator('.a2ui-arch-node', { hasText: 'Scaled Dot-Product Attention' }).click()
  await expect(surface.locator('.a2ui-arch-detail-name')).toHaveText('Scaled Dot-Product Attention')
  await expect(surface.locator('.a2ui-arch-detail-shape')).toHaveText('[B, h, L, d_k]')
  await expect(surface.locator('.a2ui-arch-detail-stack')).toHaveText('h')
})

test('AI Panel composer supports the visual toggle, /a2ui and /sandbox chips, one-shot requested_skills dispatch, and live Settings toggles', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [docA, docB] })
  await page.route('**/api/skills', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      skills: [{
        name: 'a2ui',
        description: 'Render interactive visual widgets.',
        mode: 'post_answer',
        surfaces: ['single', 'compare', 'graph'],
        user_invocable: true,
        setting_flag: 'enable_ui',
      }],
    }),
  }))
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { messages: [] } })
    : route.fulfill({ json: { conversations: [] } }))

  const compareRequests = []
  await page.route('**/api/chat/compare/stream', route => {
    compareRequests.push(route.request().postDataJSON())
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse([
        ['conversation', { id: 'conv_skill_1', kind: 'compare', target: `${docA.id},${docB.id}`, title: 'Compare' }],
        ['answer', { delta: `Answer #${compareRequests.length}.` }],
        ['done', { answer_message_id: compareRequests.length }],
      ]),
    })
  })

  await gotoApp(page)
  await page.evaluate((hash) => { location.hash = hash }, `#compare?ids=${docA.id},${docB.id}`)
  await expect(page.locator('#ai-panel')).toBeVisible()

  const toggleBtn = page.locator('#ai-panel-skill-a2ui')
  const skillChip = page.locator('#ai-panel-chips .ai-panel-skill[data-skill="a2ui"]')
  const input = page.locator('#ai-panel-input')

  // (a) The toggle activates a chip that leaves the format open, dispatches requested_skills: ['a2ui'], and resets one-shot after send
  await expect(toggleBtn).toBeVisible()
  await expect(toggleBtn).toHaveText('시각화')
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(skillChip).toHaveCount(0)

  await toggleBtn.click()
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(skillChip).toHaveText('시각화')

  await input.fill('Compare encoder layers')
  await page.click('#ai-panel-send')
  await expect.poll(() => compareRequests.length).toBe(1)
  expect(compareRequests[0].requested_skills).toEqual(['a2ui'])
  expect(compareRequests[0].visual_format).toBeUndefined()
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'false')
  await expect(skillChip).toHaveCount(0)

  // Follow-up send without re-enabling does not carry stale requested_skills
  await input.fill('Follow up without widget')
  await page.click('#ai-panel-send')
  await expect.poll(() => compareRequests.length).toBe(2)
  expect(compareRequests[1].requested_skills).toBeUndefined()

  // (b) Typing `/a2ui ` converts into active chip; pressing Enter on bare `/a2ui` activates chip without sending
  await input.fill('/a2ui ')
  await expect(skillChip).toHaveText('A2UI')
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(input).toHaveValue('')
  expect(compareRequests.length).toBe(2)

  await skillChip.locator('.ai-panel-chip-remove').click()
  await expect(skillChip).toHaveCount(0)
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'false')

  await input.fill('/a2ui')
  await input.press('Enter')
  await expect(skillChip).toBeVisible()
  await expect(toggleBtn).toHaveAttribute('aria-pressed', 'true')
  await expect(input).toHaveValue('')
  await page.waitForTimeout(150)
  expect(compareRequests.length).toBe(2)

  // (c) A slash command fixes the format of one question, and a retry of that question keeps it
  await input.fill('/sandbox Draw the encoder')
  await expect(skillChip).toHaveText('SANDBOX')
  await expect(input).toHaveValue('Draw the encoder')
  await page.click('#ai-panel-send')
  await expect.poll(() => compareRequests.length).toBe(3)
  expect(compareRequests[2]).toMatchObject({ requested_skills: ['a2ui'], visual_format: 'sandbox' })
  await expect(skillChip).toHaveCount(0)
  await page.locator('#ai-panel-messages .chat-message.assistant').last().getByRole('button', { name: '다시 생성' }).click()
  await expect.poll(() => compareRequests.length).toBe(4)
  expect(compareRequests[3]).toMatchObject({ requested_skills: ['a2ui'], visual_format: 'sandbox' })

  // After /sandbox the toggle leaves the format open again
  await input.fill('/sandbox ')
  await expect(skillChip).toHaveText('SANDBOX')
  await toggleBtn.click()
  await toggleBtn.click()
  await expect(skillChip).toHaveText('시각화')
  await toggleBtn.click()

  // (d) Toggling the Sandbox or the widgets in Settings immediately updates the already-open AI Panel
  await input.fill('/sandbox ')
  await page.click('#sidebar-settings-btn')
  await page.click('#settings-nav-automation')
  await expect(skillChip).toHaveText('SANDBOX')
  await page.locator('label.toggle-switch:has(#setting-disable-a2ui-sandbox)').click()
  await expect(skillChip).toHaveText('A2UI')
  await input.fill('/')
  await expect(page.locator('#ai-panel').getByRole('option')).toHaveText([/^\/a2ui/])
  await input.fill('')
  const widgetsCheckbox = page.locator('#setting-disable-a2ui-widgets')
  const widgetsToggle = page.locator('label.toggle-switch:has(#setting-disable-a2ui-widgets)')
  await expect(widgetsCheckbox).toBeChecked()

  await widgetsToggle.click()
  await expect(widgetsCheckbox).not.toBeChecked()
  await expect(toggleBtn).toBeHidden()
  await expect(skillChip).toHaveCount(0)

  await widgetsToggle.click()
  await expect(widgetsCheckbox).toBeChecked()
  await page.click('#close-settings-btn')
  await expect(toggleBtn).toBeVisible()
})

test('typing / in the AI Panel lists the skills with a short description', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [docA, docB] })
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [] } }))
  await page.route('**/api/skills', route => route.fulfill({ json: { skills: [
    { name: 'a2ui', description: 'Render interactive visual widgets.', surfaces: ['compare'], user_invocable: true, setting_flag: 'enable_ui' },
    { name: 'outline', description: 'Write an outline.', surfaces: ['compare'], user_invocable: true },
  ] } }))
  let questions = 0
  await page.route('**/api/chat/compare/stream', route => { questions += 1; return route.fulfill({ contentType: 'text/event-stream', body: sse([['done', {}]]) }) })
  await gotoApp(page)
  await page.evaluate(hash => { location.hash = hash }, `#compare?ids=${docA.id},${docB.id}`)
  const input = page.locator('#ai-panel-input')
  const list = page.locator('#ai-panel').getByRole('listbox', { name: '스킬' })
  const options = list.getByRole('option')
  const skillChip = page.locator('#ai-panel-chips .ai-panel-skill')

  // `/` lists every skill, more letters narrow the list, and it closes when nothing fits
  await input.fill('/')
  await expect(options).toHaveText([/^\/a2ui.*구조도/, /^\/sandbox.*시뮬레이터/, '/outlineWrite an outline.'])
  // The panel still slides in and the list still grows, so compare them until both rest
  await expect(async () => {
    const chatBox = await page.locator('#ai-panel .chat-input-box').boundingBox()
    expect(await list.boundingBox()).toMatchObject({ x: chatBox.x, width: chatBox.width })
  }).toPass({ timeout: 5000 })
  await input.fill('/s')
  await expect(options).toHaveText([/^\/sandbox/])
  await input.fill('/sx')
  await expect(list).toBeHidden()
  await input.fill('encoder / decoder')
  await expect(list).toBeHidden()

  // The arrow keys move the mark, and Enter or Tab takes the marked skill without sending anything
  await input.fill('/')
  await expect(options.nth(0)).toHaveAttribute('aria-selected', 'true')
  await input.press('ArrowDown')
  await expect(options.nth(0)).toHaveAttribute('aria-selected', 'false')
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(input).toHaveAttribute('aria-activedescendant', await options.nth(1).getAttribute('id'))
  await input.press('Enter')
  await expect(skillChip).toHaveText('SANDBOX')
  await expect(input).toHaveValue('')
  await expect(list).toBeHidden()
  await expect(input).not.toHaveAttribute('aria-activedescendant')
  await input.fill('/')
  await input.press('ArrowUp')  // wraps around
  await input.press('Tab')
  await expect(skillChip).toHaveText(['SANDBOX', 'OUTLINE'])
  await expect(input).toBeFocused()

  // An Enter that ends IME composition takes nothing
  await input.fill('/a')
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229, bubbles: true })
  await expect(input).toHaveValue('/a')

  // A click takes a skill and leaves the cursor in the input
  await options.first().click()
  await expect(skillChip).toHaveText(['A2UI', 'OUTLINE'])
  await expect(input).toBeFocused()

  // Escape and leaving the input close the list; the text stays
  await input.fill('/')
  await input.press('Escape')
  await expect(list).toBeHidden()
  await expect(input).toHaveValue('/')
  await input.blur()
  await input.focus()
  await expect(options).toHaveCount(3)
  await input.blur()
  await expect(list).toBeHidden()
  expect(questions).toBe(0)
})

test('AI Panel clears a2ui_status building indicator on idle before done while preserving streamed Markdown', async ({ page }) => {
  await page.addInitScript(() => {
    const origFetch = window.fetch.bind(window)
    window.__a2uiStream = null
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || ''
      if (url.includes('/api/chat/compare/stream')) {
        const encoder = new TextEncoder()
        const stream = new ReadableStream({
          start(controller) {
            window.__a2uiStream = {
              push(frames) {
                const payload = frames.map(([name, data]) => (
                  'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n'
                )).join('')
                controller.enqueue(encoder.encode(payload))
              },
              close() {
                controller.close()
              },
            }
          },
        })
        return Promise.resolve(new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }))
      }
      return origFetch(input, init)
    }
  })

  await mockBaseRoutes(page, { documents: [docA, docB] })
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { messages: [] } })
    : route.fulfill({ json: { conversations: [] } }))

  await gotoApp(page)
  await page.evaluate((hash) => { location.hash = hash }, `#compare?ids=${docA.id},${docB.id}`)
  await expect(page.locator('#ai-panel')).toBeVisible()

  await page.fill('#ai-panel-input', 'Compare attention complexity')
  await page.click('#ai-panel-send')
  await page.waitForFunction(() => Boolean(window.__a2uiStream))

  // Stage 1: streamed Markdown answer + a2ui_status: building shows indicator
  await page.evaluate(({ idA, idB }) => {
    window.__a2uiStream.push([
      ['conversation', { id: 'conv_idle_1', kind: 'compare', target: `${idA},${idB}`, title: 'Compare' }],
      ['answer', { delta: 'Sparse attention reduces cost to **O(L log L)**.' }],
      ['a2ui_status', { state: 'building' }],
    ])
  }, { idA: docA.id, idB: docB.id })

  const pendingBubble = page.locator('#ai-panel-messages [data-pending] .message-bubble')
  await expect(pendingBubble.locator('.a2ui-building-indicator')).toBeVisible()
  await expect(pendingBubble).toContainText('Sparse attention reduces cost to O(L log L).')

  // Stage 2: a2ui_status: idle BEFORE done clears indicator while keeping streamed Markdown visible
  await page.evaluate(() => {
    window.__a2uiStream.push([
      ['a2ui_status', { state: 'idle' }],
    ])
  })
  await expect(page.locator('#ai-panel-messages .a2ui-building-indicator')).toHaveCount(0)
  await expect(pendingBubble).toContainText('Sparse attention reduces cost to O(L log L).')

  // Stage 3: done finalizes message cleanly without indicator or error
  await page.evaluate(() => {
    window.__a2uiStream.push([
      ['done', { answer_message_id: 77 }],
    ])
    window.__a2uiStream.close()
  })
  await expect(page.locator('#ai-panel-messages [data-pending]')).toHaveCount(0)
  await expect(page.locator('#ai-panel-messages .a2ui-building-indicator')).toHaveCount(0)
  await expect(page.locator('#ai-panel-messages .chat-error-text')).toHaveCount(0)
  const finalBubble = page.locator('#ai-panel-messages .chat-message.assistant .message-bubble').last()
  await expect(finalBubble).toContainText('Sparse attention reduces cost to O(L log L).')
  await expect(finalBubble.locator('strong')).toHaveText('O(L log L)')
})

test('Static HTML-first SandboxVisual omits Reset/redundant tag and supports declarative [data-ep-page] jumps', async ({ page }) => {
  const staticHtmlSurface = {
    version: '1.0',
    surfaceId: 'html_first_static_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'root',
    dataModel: {},
    components: [{
      id: 'root',
      type: 'SandboxVisual',
      title: 'Sparse Routing Overview',
      caption: 'Zero-JS SVG diagram with declarative page jump',
      height: 240,
      html: '<div class="ep-stack"><div class="ep-card">$$\\sigma(x / \\tau) = \\frac{1}{1 + e^{-x/\\tau}}$$</div><div class="ep-card"><svg viewBox="0 0 320 90" style="width:100%;height:auto;display:block"><rect x="10" y="15" width="120" height="50" rx="8" fill="var(--ep-well)" stroke="var(--ep-accent)"/></svg></div><div class="ep-row"><span class="ep-badge ep-badge--accent">O(L log L)</span><button id="cite-p2" type="button" class="ep-cite" data-ep-page="2">p. 2 Method</button></div></div>',
      css: '',
      js: '',
    }],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/*/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  const conversation = { id: 'conv_html_static', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Explain sparse routing visually', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Here is the visual overview.', content_revision: 1, stale: false, evidence: [], ui: staticHtmlSurface },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, docA.id)
  await expect(page.locator('.workspace-document-frame:not([hidden])').contentFrame().locator('#document-find')).toBeVisible({ timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel')).toBeVisible()

  const wrap = page.locator('#ai-panel-messages .a2ui-sandbox-wrap').first()
  await expect(wrap).toBeVisible()
  await expect(wrap.locator('.a2ui-sandbox-title')).toHaveText('Sparse Routing Overview')
  await expect(wrap.locator('.a2ui-sandbox-tag')).toHaveCount(0)
  // Static zero-JS visual should only render Expand button (no Reset button)
  await expect(wrap.locator('.a2ui-sandbox-btn')).toHaveCount(1)

  const frame = page.frameLocator('#ai-panel-messages iframe.a2ui-sandbox-frame').first()
  // Offline bundled KaTeX renders crisp display equation inside strict srcdoc iframe
  await expect(frame.locator('.katex-display .katex')).toBeVisible()
  const citeBtn = frame.locator('#cite-p2')
  await expect(citeBtn).toBeVisible()
  await citeBtn.click()
  // No error banner triggered and viewer frame remains responsive
  await expect(wrap.locator('.a2ui-sandbox-error')).toHaveClass(/hidden/)
})

test('SandboxVisual Expand button opens a true viewport lightbox modal wider than the narrow chat panel', async ({ page }) => {
  const tallSurface = {
    version: '1.0',
    surfaceId: 'expand_modal_test_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'root',
    dataModel: {},
    components: [{
      id: 'root',
      type: 'SandboxVisual',
      title: 'EEGNet Architecture: Very Long Title That Truncates Inside Narrow Sidebar',
      caption: 'Full-width interactive canvas',
      height: 560,
      html: '<div class="ep-stack"><div id="mode-badge" class="ep-badge">inline</div><div style="height:520px;border:1px dashed var(--ep-border);display:grid;place-items:center">Diagram Stage</div><button id="cite-modal" type="button" class="ep-cite" data-ep-page="2">p. 2</button></div>',
      css: '',
      js: 'document.getElementById("mode-badge").textContent = window.easypaper.expanded ? "expanded" : "inline";',
    }],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/*/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  const conversation = { id: 'conv_expand_modal', kind: 'document', target: docA.id, target_label: docA.metadata.title, title: docA.metadata.title, legacy: 0, created_at: docA.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({
        json: {
          conversation,
          messages: [
            { id: 1, role: 'user', content: 'Show EEGNet', content_revision: 1, stale: false },
            { id: 2, role: 'assistant', content: 'Here is EEGNet.', content_revision: 1, stale: false, evidence: [], ui: tallSurface },
          ],
        },
      })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, docA.id)
  await expect(page.locator('.workspace-document-frame:not([hidden])').contentFrame().locator('#document-find')).toBeVisible({ timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel')).toBeVisible()

  const wrap = page.locator('#ai-panel-messages .a2ui-sandbox-wrap').first()
  const inlineFrameEl = wrap.locator('iframe.a2ui-sandbox-frame')
  await expect(inlineFrameEl).toBeVisible()
  const inlineBox = await inlineFrameEl.boundingBox()
  const inlineFrame = page.frameLocator('#ai-panel-messages iframe.a2ui-sandbox-frame').first()
  await expect(inlineFrame.locator('#mode-badge')).toHaveText('inline')

  // Click "크게 보기" -> opens viewport-level lightbox modal
  const expandBtn = wrap.locator('.a2ui-sandbox-btn[aria-expanded]')
  await expect(expandBtn).toHaveText('크게 보기')
  await expandBtn.click()
  await expect(expandBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(expandBtn).toHaveText('작게 보기')

  const overlay = page.locator('.a2ui-expand-overlay')
  await expect(overlay).toBeVisible()
  await expect(overlay.locator('.a2ui-expand-title')).toHaveText('EEGNet Architecture: Very Long Title That Truncates Inside Narrow Sidebar')

  const modalFrameEl = overlay.locator('iframe.a2ui-sandbox-frame--expanded')
  await expect(modalFrameEl).toBeVisible()
  const modalBox = await modalFrameEl.boundingBox()
  expect(modalBox.width).toBeGreaterThan(inlineBox.width * 1.4)

  const modalFrame = page.frameLocator('.a2ui-expand-overlay iframe.a2ui-sandbox-frame--expanded')
  await expect(modalFrame.locator('#mode-badge')).toHaveText('expanded')

  // Escape closes modal cleanly
  await page.keyboard.press('Escape')
  await expect(overlay).toHaveCount(0)
  await expect(expandBtn).toHaveAttribute('aria-expanded', 'false')

  // Re-open and click [data-ep-page] inside modal -> closes modal after jumping page
  await expandBtn.click()
  await expect(overlay).toBeVisible()
  await modalFrame.locator('#cite-modal').click()
  await expect(overlay).toHaveCount(0)
})

test('SandboxVisual with KaTeX math and canvas renders immediately after live SSE stream without spurious kill-switch wipes', async ({ page }) => {
  await page.addInitScript(() => {
    if (window === window.top) {
      window.__sandboxSrcdocWrites = []
      const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc')
      Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
        get() { return desc.get.call(this) },
        set(val) {
          if (this.classList?.contains('a2ui-sandbox-frame')) {
            window.__sandboxSrcdocWrites.push({
              len: String(val || '').length,
              connected: this.isConnected,
              loading: this.getAttribute('loading'),
              expanded: this.classList.contains('a2ui-sandbox-frame--expanded'),
            })
          }
          return desc.set.call(this, val)
        },
      })
    }
  })

  const mathCanvasSurface = {
    version: '1.0',
    surfaceId: 'live_eeg_stream_1',
    catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json',
    rootId: 'root',
    dataModel: {},
    components: [{
      id: 'root',
      type: 'SandboxVisual',
      title: 'EEGNet 핵심 요약 대시보드',
      caption: '패러다임·모델 변형·구조 토글을 바꿔가며 탐색하세요.',
      height: 520,
      html: [
        '<div class="ep-stack">',
        '  <div class="ep-card">$$\\text{Params} = F_1 K + F_1 D C$$</div>',
        '  <div class="ep-stage"><canvas id="eeg-cv" style="width:100%;height:180px"></canvas></div>',
        '  <div id="eeg-ready" class="ep-badge ep-badge--success">EEGNet Ready</div>',
        '</div>',
      ].join('\n'),
      css: '',
      js: [
        'const cv = window.easypaper.viz.setupCanvas(document.getElementById("eeg-cv"));',
        'cv.startLoop((ctx, { width, height, theme }) => {',
        '  ctx.clearRect(0, 0, width, height);',
        '  ctx.fillStyle = theme.accent;',
        '  ctx.fillRect(12, 12, width - 24, height - 24);',
        '});',
      ].join('\n'),
    }],
  }

  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/*/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { messages: [] } })
    : route.fulfill({ json: { conversations: [] } }))
  await page.route('**/api/chat/stream', route => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: sse([
      ['conversation', { id: 'conv_live_eeg', kind: 'document', target: docA.id, title: 'EEGNet' }],
      ['context', { mode: 'standalone', a2ui_enabled: true, sandbox_visual_allowed: true }],
      ['answer', { delta: '아래에 논문의 핵심 흐름을 정리한 인터랙티브 시각화가 표시됩니다.' }],
      ['a2ui_status', { state: 'building' }],
      ['a2ui', mathCanvasSurface],
      ['verification', { unverified_count: 4, items: [] }],
      ['done', { answer_message_id: 99 }],
    ]),
  }))

  await gotoApp(page)
  await page.evaluate(id => { location.hash = `#viewer?id=${id}` }, docA.id)
  await expect(page.locator('.workspace-document-frame:not([hidden])').contentFrame().locator('#document-find')).toBeVisible({ timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel-input')).toBeVisible()
  await page.fill('#ai-panel-input', 'EEGNet 핵심 요약 대시보드 그려줘')
  await page.click('#ai-panel-send')

  const wrap = page.locator('#ai-panel-messages .a2ui-sandbox-wrap').last()
  const iframeEl = wrap.locator('iframe.a2ui-sandbox-frame')
  await expect(iframeEl).toBeVisible()
  await expect(iframeEl).toHaveAttribute('loading', 'eager')

  const frame = page.frameLocator('#ai-panel-messages iframe.a2ui-sandbox-frame').last()
  await expect(frame.locator('#eeg-ready')).toHaveText('EEGNet Ready')
  await expect(frame.locator('.katex-display .katex')).toBeVisible()
  await expect(wrap.locator('.a2ui-sandbox-error')).toHaveClass(/hidden/)

  const paintedPixels = await frame.locator('#eeg-cv').evaluate((el) => {
    const d = el.getContext('2d').getImageData(0, 0, el.width, el.height).data
    let n = 0
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++
    return n
  })
  expect(paintedPixels).toBeGreaterThan(1000)

  const writes = await page.evaluate(() => window.__sandboxSrcdocWrites)
  expect(writes.length).toBeGreaterThan(0)
  expect(writes.filter(w => w.len === 0), 'No spurious kill-switch srcdoc="" wipes allowed').toEqual([])
  expect(writes.filter(w => !w.connected), 'No detached srcdoc assignments allowed').toEqual([])
  expect(writes.every(w => w.loading === 'eager')).toBe(true)
})


