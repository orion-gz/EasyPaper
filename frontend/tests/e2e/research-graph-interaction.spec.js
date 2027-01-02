import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

const SINGLE_NODE_GRAPH = {
  folders: [{ id: 'f1', name: 'Agents', color: '#22c55e' }],
  nodes: [
    {
      id: 'paper:p1',
      type: 'paper',
      doc_id: 'p1',
      label: 'Attention Is All You Need',
      read: true,
      folder_id: 'f1',
      folder_name: 'Agents',
      folder_color: '#22c55e',
      importance: 8,
    },
  ],
  edges: [],
  pending_docs: [],
  pending_tag_docs: [],
}

for (const uiScale of [0.8, 1, 1.25]) {
  test(`research graph search bar sizing and pointer coordinates align at ${uiScale * 100}% UI scale`, async ({ page }) => {
    await mockBaseRoutes(page, { documents: [] })
    await page.route('**/api/library/graph**', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(SINGLE_NODE_GRAPH),
      }),
    )
    await page.route('**/api/library/recommendations/cached', route =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ recommendations: [] }),
      }),
    )
    await page.addInitScript(scale => {
      localStorage.setItem('easypaper_ui_scale', String(scale))
    }, uiScale)

    await gotoApp(page)
    await page.locator('[data-page="graph"]').click()
    const canvas = page.locator('.rg-physics-canvas')
    await expect(canvas).toBeVisible()
    // Let initial layout settle
    await page.waitForTimeout(300)

    // 1. Search bar stays compact (34px logical height, never stretched by column flex-basis)
    const searchBox = await page.locator('.rg-hud-search').boundingBox()
    expect(searchBox).not.toBeNull()
    expect(searchBox.height).toBeGreaterThanOrEqual(24 * uiScale)
    expect(searchBox.height).toBeLessThanOrEqual(44 * uiScale)
    expect(searchBox.width).toBeGreaterThanOrEqual(160 * uiScale)
    expect(searchBox.width).toBeLessThanOrEqual(300 * uiScale)

    // 2. Hovering & clicking the visual center hits the centered node directly
    const canvasBox = await canvas.boundingBox()
    expect(canvasBox).not.toBeNull()
    const cx = canvasBox.x + canvasBox.width * 0.5
    const cy = canvasBox.y + canvasBox.height * 0.5

    await page.mouse.move(cx, cy)
    const hoverPreview = page.locator('#rg-hover-preview')
    await expect(hoverPreview).toBeVisible()
    await expect(hoverPreview).toContainText('Attention Is All You Need')

    // Click node to open inspector and pin it so we can drag to an off-center location
    await page.mouse.click(cx, cy)
    await expect(page.locator('#library-graph-detail-panel')).toContainText('Attention Is All You Need')
    await page.locator('#rg-pin-node-btn').click()
    await expect(page.locator('#rg-pin-node-btn')).toHaveAttribute('aria-pressed', 'true')
    await page.locator('#rg-inspector-toggle-btn').click()
    await expect(page.locator('#library-graph-row')).toHaveClass(/rg-inspector-collapsed/)

    // Drag the pinned node from visual center to off-center (72%, 68%).
    // The clicks above can scroll the page, so measure the canvas again.
    const dragBox = await canvas.boundingBox()
    const tx = dragBox.x + dragBox.width * 0.72
    const ty = dragBox.y + dragBox.height * 0.68
    await page.mouse.move(dragBox.x + dragBox.width * 0.5, dragBox.y + dragBox.height * 0.5)
    await page.mouse.down()
    await page.mouse.move(tx, ty, { steps: 10 })
    await page.mouse.up()

    // Move away so hover clears, then move directly to the exact drop position (tx, ty)
    await page.mouse.move(dragBox.x + dragBox.width * 0.15, dragBox.y + dragBox.height * 0.85)
    await expect(hoverPreview).toBeHidden()

    await page.mouse.move(tx, ty)
    await expect(hoverPreview).toBeVisible()
    await expect(hoverPreview).toContainText('Attention Is All You Need')
  })
}

const MULTI_PAPER_GRAPH = {
  folders: [{ id: 'f1', name: 'Transformers', color: '#3b82f6' }],
  nodes: [
    {
      id: 'paper:p1',
      type: 'paper',
      doc_id: 'p1',
      label: 'Sparse Attention Transformer',
      read: true,
      folder_id: 'f1',
      folder_name: 'Transformers',
      folder_color: '#3b82f6',
      importance: 9,
      memo_count: 1,
      recent_memos: [{ id: 'note:p1:m1', content: 'Block sparsity lowers memory cost', page: 2 }],
    },
    {
      id: 'paper:p2',
      type: 'paper',
      doc_id: 'p2',
      label: 'Attention Is All You Need',
      read: true,
      folder_id: 'f1',
      folder_name: 'Transformers',
      folder_color: '#3b82f6',
      importance: 8,
    },
    {
      id: 'concept:c1',
      type: 'concept',
      label: 'Self-Attention',
      kind: 'method',
    },
    {
      id: 'note:p1:m1',
      type: 'note',
      doc_id: 'p1',
      label: 'Block sparsity lowers memory cost',
      content: 'Block sparsity lowers memory cost',
      page: 2,
    },
  ],
  edges: [
    { source: 'paper:p1', target: 'paper:p2', type: 'citation', ref_num: 3 },
    { source: 'paper:p1', target: 'paper:p2', type: 'user_link', relation: 'extends', note: 'Reduces quadratic cost' },
    { source: 'paper:p1', target: 'concept:c1', type: 'has_concept' },
    { source: 'paper:p2', target: 'concept:c1', type: 'has_concept' },
    { source: 'note:p1:m1', target: 'paper:p1', type: 'notes_on' },
  ],
  pending_docs: [],
  pending_tag_docs: [],
}

test('research graph banner radius, AI panel with node context, and whiteboard entry', async ({ page }) => {
  const docs = [
    { id: 'p1', filename: 'sparse.pdf', total_pages: 6, metadata: { title: 'Sparse Attention Transformer' }, translated_pages: [] },
    { id: 'p2', filename: 'attention.pdf', total_pages: 8, metadata: { title: 'Attention Is All You Need' }, translated_pages: [] },
  ]
  await mockBaseRoutes(page, { documents: docs })
  await page.route('**/api/library/graph**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(MULTI_PAPER_GRAPH),
    }),
  )
  await page.route('**/api/library/recommendations/cached', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ recommendations: [] }) }),
  )
  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [] } }))

  let graphChatPayload = null
  await page.route('**/api/chat/graph/stream', route => {
    graphChatPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: `event: answer\ndata: ${JSON.stringify({ delta: '**Sparse Attention Transformer** extends **Attention Is All You Need** with block sparsity.' })}\n\nevent: done\ndata: {}\n\n`,
    })
  })

  await gotoApp(page)
  await page.locator('[data-page="graph"]').click()
  await expect(page.locator('.rg-physics-canvas')).toBeVisible()
  await page.waitForTimeout(300)

  // 1. Connect mode top-left banner uses restrained border-radius (not excessive 999px pill)
  await page.locator('#rg-connect-mode-btn').click()
  const banner = page.locator('#rg-canvas-banner')
  await expect(banner).toBeVisible()
  const connectRadius = await banner.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius))
  expect(connectRadius).toBeLessThanOrEqual(14)
  await page.locator('#rg-banner-cancel-connect').click()
  await expect(banner).toBeHidden()

  // Focus p1 via search so selection is deterministic regardless of physics settle positions
  await page.route('**/api/library/graph/search**', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ paper: ['paper:p1'], concept: [], tag: [], note: [], figure: [] }),
    }),
  )
  await page.fill('#library-graph-search-input', 'Sparse')
  const pickResult = page.locator('[data-rg-search-pick="paper:p1"]')
  await expect(pickResult).toBeVisible()
  await pickResult.click()

  // Local graph banner also uses restrained border-radius
  await page.locator('#rg-local-graph-btn').click()
  await expect(banner).toBeVisible()
  const localRadius = await banner.evaluate(el => parseFloat(getComputedStyle(el).borderTopLeftRadius))
  expect(localRadius).toBeLessThanOrEqual(14)
  await page.locator('#rg-banner-exit-local').click()

  // 2. The global AI panel asks about the selected paper and its connected paper
  await expect(page.locator('#rg-ask-ai-btn, #rg-inspector-tab-chat, #rg-chat-input')).toHaveCount(0)
  await page.locator('#rg-chat-paper-btn').click()
  const panel = page.locator('#ai-panel')
  await expect(panel).toBeVisible()
  await expect(panel.locator('.ai-panel-scope')).toContainText('Sparse Attention Transformer')
  await panel.locator('#ai-panel-input').fill('이 논문과 연결된 논문의 차이는?')
  await panel.locator('#ai-panel-input').press('Enter')
  await expect(panel.locator('.chat-message.assistant')).toContainText('Sparse Attention Transformer extends Attention Is All You Need')
  expect(graphChatPayload).toMatchObject({ kind: 'graph', primary_doc_id: 'p1', new_conversation: true })
  expect(graphChatPayload.related_doc_ids).toContain('p2')

  // 3. Paper inspector offers the whiteboard entry; compare-with-linked-papers was removed
  await expect(page.locator('#rg-paper-whiteboard-btn')).toBeVisible()
  await expect(page.locator('#rg-paper-compare-btn')).toHaveCount(0)
})

test('research graph v5: sync status, AI suggested links accept, perspective subgraph, and paper resync', async ({ page }) => {
  const graphV5 = {
    ...MULTI_PAPER_GRAPH,
    nodes: [
      ...MULTI_PAPER_GRAPH.nodes,
      {
        id: 'paper:p3',
        type: 'paper',
        doc_id: 'p3',
        label: 'FlashAttention IO-Aware Kernel',
        read: false,
        folder_id: 'f1',
        folder_name: 'Transformers',
        folder_color: '#3b82f6',
        importance: 7,
        is_synced: true,
      },
    ],
    edges: [
      { source: 'paper:p1', target: 'paper:p2', type: 'citation', ref_num: 3, relation: 'extends', context: 'We extend [3] with block sparsity.' },
      { source: 'paper:p1', target: 'paper:p3', type: 'suggested_link', score: 0.76, shared_concepts: ['Self-Attention'], shared_terms: ['attention', 'memory'], reason: 'Self-Attention' },
      { source: 'paper:p1', target: 'concept:c1', type: 'has_concept' },
      { source: 'paper:p2', target: 'concept:c1', type: 'has_concept' },
      { source: 'note:p1:m1', target: 'paper:p1', type: 'notes_on' },
    ],
    sync_status: {
      total_papers: 3,
      synced_papers: 3,
      pending_papers: 0,
      pending_tags: 0,
      citation_edges: 1,
      suggested_edges: 1,
      is_syncing: false,
    },
  }

  await mockBaseRoutes(page, { documents: [] })
  await page.route('**/api/library/graph**', route => {
    const url = route.request().url()
    if (url.includes('/search')) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ paper: ['paper:p1'], concept: ['concept:c1'], tag: [], note: [], figure: [] }),
      })
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(graphV5),
    })
  })
  await page.route('**/api/library/recommendations/cached', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ recommendations: [] }) }),
  )

  let respondPayload = null
  await page.route('**/api/library/graph/suggestions/respond', route => {
    respondPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        action: 'accepted',
        edge: {
          source: `paper:${respondPayload.source_doc_id}`,
          target: `paper:${respondPayload.target_doc_id}`,
          type: 'user_link',
          relation: respondPayload.relation || 'related',
          note: respondPayload.note || '',
        },
      }),
    })
  })

  let resyncPayload = null
  await page.route('**/api/library/graph/resync', route => {
    resyncPayload = route.request().postDataJSON()
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ synced: [resyncPayload.doc_id], queued: [] }),
    })
  })

  await gotoApp(page)
  await page.locator('[data-page="graph"]').click()
  await expect(page.locator('.rg-physics-canvas')).toBeVisible()
  await page.waitForTimeout(300)

  // 1. Overview shows sync status card and AI suggested link with 1-click accept
  await page.locator('#rg-inspector-toggle-btn').click()
  await expect(page.locator('.rg-sync-status-card')).toContainText('3/3')
  await expect(page.locator('.rg-suggestion-card')).toContainText('76%')
  await page.locator('[data-rg-accept-suggestion="p1"]').first().click()
  await expect.poll(() => respondPayload?.action).toBe('accept')
  expect(respondPayload.target_doc_id).toBe('p3')

  // 2. Search Perspective Subgraph button isolates search matches with top-left banner
  await page.fill('#library-graph-search-input', 'Self-Attention')
  await expect(page.locator('#rg-search-subgraph-btn')).toBeEnabled()
  await page.locator('#rg-search-subgraph-btn').click()
  await expect(page.locator('#rg-canvas-banner')).toBeVisible()
  await expect(page.locator('#rg-canvas-banner')).toContainText('Self-Attention')
  await page.locator('#rg-banner-exit-perspective').click()
  await expect(page.locator('#rg-canvas-banner')).toBeHidden()

  // 3. Single paper re-analyze button calls POST /api/library/graph/resync
  await page.locator('#library-graph-search-input').focus()
  await page.locator('[data-rg-search-pick="paper:p1"]').click()
  await expect(page.locator('#rg-resync-paper-btn')).toBeVisible()
  await page.locator('#rg-resync-paper-btn').click()
  await expect.poll(() => resyncPayload?.doc_id).toBe('p1')
})

test('AI panel on the graph page uses the chat model dropdown and effort slider', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [] })

  let systemSettings = {
    ollama_host: 'http://localhost:11434',
    available_models: [],
    default_ai_provider: 'claude_code',
    default_ai_model: 'sonnet|medium',
    trans_provider: 'claude_code',
    trans_model: 'sonnet|medium',
    chat_provider: 'claude_code',
    chat_model: 'sonnet|medium',
    analysis_provider: 'claude_code',
    analysis_model: 'sonnet|medium',
    library_provider: 'claude_code',
    library_model: 'sonnet|medium',
    openai_api_key: '',
    gemini_api_key: '',
    claude_api_key: '',
    translation_prompt_template: '',
  }
  const savedPayloads = []

  await page.route('**/api/availability', route =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ antigravity: false, claude_code: true, codex: true }),
    }),
  )
  await page.route('**/api/settings/system', route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON()
      savedPayloads.push(body)
      systemSettings = { ...systemSettings, ...body }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(systemSettings) })
  })
  await page.route('**/api/library/graph**', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MULTI_PAPER_GRAPH) }),
  )
  await page.route('**/api/library/recommendations/cached', route =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ recommendations: [] }) }),
  )

  await gotoApp(page)
  await page.locator('[data-page="graph"]').click()
  await expect(page.locator('.rg-physics-canvas')).toBeVisible()

  await page.route('**/api/conversations**', route => route.fulfill({ json: { conversations: [] } }))
  await page.locator('#ai-panel-toggle').click()
  const picker = page.locator('#ai-panel #ai-panel-provider')
  await expect(picker).toBeVisible()
  await expect(picker.locator('.picker-label')).toContainText('Sonnet 5.6')

  // Reasoning effort details + slider are shown for effort-capable models
  const effort = picker.locator('.picker-effort')
  await expect(effort).toBeVisible()
  await expect(effort.locator('summary')).toContainText('Medium')
  await effort.locator('summary').click()
  const slider = effort.locator('input[type="range"]')
  await expect(slider).toBeVisible()
  await slider.evaluate(el => {
    el.value = '2'
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(effort.locator('summary')).toContainText('High')
  await expect.poll(() => savedPayloads.at(-1)?.chat_model).toBe('sonnet|high')
  // The slider is a popover over the picker: close it to reach the model button.
  await effort.locator('summary').click()
  await expect(slider).toBeHidden()

  // Changing model via dropdown saves the chat model, which every panel conversation uses
  await picker.locator('.provider-picker-btn').click()
  await expect(picker.locator('.provider-picker-panel')).toBeVisible()
  await picker.locator('.picker-model-item', { hasText: 'Opus 5.6' }).click()
  await expect(picker.locator('.picker-label')).toContainText('Opus 5.6')
  await expect.poll(() => savedPayloads.at(-1)?.chat_model).toBe('opus|medium')
})

const EVALUATED_GRAPH = {
  ...SINGLE_NODE_GRAPH,
  nodes: ['p1', 'p2'].map(id => ({
    ...SINGLE_NODE_GRAPH.nodes[0], id: `paper:${id}`, doc_id: id, label: id === 'p1' ? 'Sparse Attention' : 'Attention Is All You Need', has_reference_ranking: id === 'p1',
  })),
  edges: [{
    source: 'paper:p1', target: 'paper:p2', type: 'citation', ref_num: 3, match_method: 'title',
    relation: 'uses', relevance: 92, evaluated: true, reason: '트랜스포머 구조를 <b>그대로</b> 사용한다.', concepts: ['self-attention', '<img src=x>'],
  }],
}

async function openGraph(page, graph) {
  await mockBaseRoutes(page, { documents: [] })
  await page.route('**/api/library/graph**', route => route.fulfill({
    json: route.request().url().includes('/search') ? { paper: ['paper:p1'], concept: [], tag: [], note: [], figure: [] } : graph,
  }))
  await page.route('**/api/library/recommendations/cached', route => route.fulfill({ json: { recommendations: [] } }))
  await page.addInitScript(() => localStorage.setItem('easypaper_ui_locale', 'ko'))
  await gotoApp(page)
  await page.locator('[data-page="graph"]').click()
  await expect(page.locator('.rg-physics-canvas')).toBeVisible()
  await page.waitForTimeout(300)
}

test('a citation link explains why one paper cites another', async ({ page }) => {
  await openGraph(page, EVALUATED_GRAPH)
  // Two papers are laid out around the centre, so their link crosses it.
  await page.locator('.rg-physics-canvas').click()
  const panel = page.locator('#library-graph-detail-panel')
  await expect(panel.locator('.rg-citation-pills')).toContainText('방법·데이터 사용')
  await expect(panel.locator('.rg-citation-pills')).toContainText('AI 평가 · 관련도 92%')
  await expect(panel).toContainText('트랜스포머 구조를 <b>그대로</b> 사용한다.')
  await expect(panel.locator('.rg-chat-data-pill')).toHaveText(['self-attention', '<img src=x>'])
})

test('a link between papers shows its strength when it or one of its papers is clicked', async ({ page }) => {
  await page.addInitScript(() => {
    window.canvasTexts = new Set()
    const { fillText } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
      window.canvasTexts.add(text)
      return fillText.call(this, text, ...rest)
    }
  })
  await openGraph(page, {
    ...EVALUATED_GRAPH,
    edges: [{ source: 'paper:p1', target: 'paper:p2', type: 'same_domain', verified: true, score: 0.93, shared_domain: 'Vision', reason: '' }],
  })
  const drawn = () => page.evaluate(() => [...window.canvasTexts].filter(text => text.includes('%')))
  expect(await drawn()).toEqual([])

  await page.locator('.rg-physics-canvas').click()
  const panel = page.locator('#library-graph-detail-panel')
  await expect(panel.locator('.rg-citation-method-pill')).toHaveText(['AI 검증됨', '관련도 93%'])
  await expect.poll(drawn).toEqual(['Vision · 93%'])

  await page.mouse.move(5, 5)
  await panel.locator('[data-rg-focus-node="paper:p1"]').click()
  await expect.poll(drawn).toEqual(['Vision · 93%', '93%'])
})

const ref = (rank, score, title, extra = {}) => ({
  rank, score, text: `[${rank}] A. Author, "${title}," 2020.`, relation: 'baseline', reason: `${title}과 성능을 비교한다.`,
  concepts: ['sparse attention'], pages: [2], ...extra,
})
const RANKING = {
  status: 'complete', target_lang: 'ko', top: ['1', '2', '3'],
  items: {
    1: ref(1, 95, 'Attention Is All You Need', { library_doc_id: 'p2' }),
    2: ref(2, 88, 'Longformer <b>Long</b> Documents'),
    3: ref(3, 70, 'Reformer Efficient Transformer'),
  },
}
const CITED_IN_LIBRARY = /Attention Is All You Need/

async function openRelatedWork(page, { ranking = RANKING, ranked = true, graph = EVALUATED_GRAPH, node: fields } = {}) {
  const requests = []
  await page.addInitScript(() => {
    if (window.top === window) sessionStorage.setItem('easypaper_graph_focus_node', 'paper:p1')
  })
  await openGraph(page, { ...graph, nodes: graph.nodes.map(node => node.id === 'paper:p1' ? { ...node, has_reference_ranking: ranked, ...fields } : node) })
  await page.route('**/api/library/*/reference-ranking**', async route => {
    const method = route.request().method()
    requests.push(`${method} ${new URL(route.request().url()).pathname.split('/')[3]}`)
    const answer = method === 'GET' && !ranked ? { status: 'not_analyzed' } : await (typeof ranking === 'function' ? ranking() : ranking)
    await route.fulfill(answer.httpStatus ? { status: answer.httpStatus, json: answer } : { json: answer })
  })
  const panel = page.locator('#library-graph-detail-panel')
  await expect(panel.locator('#rg-related-work-btn')).toBeVisible()
  return { panel, button: panel.locator('#rg-related-work-btn'), list: panel.locator('#rg-related-work .rg-related-item-btn'), requests }
}

test('related work outside the library shows up only while its paper is selected', async ({ page }) => {
  const { panel, button, list, requests } = await openRelatedWork(page)
  const stats = page.locator('#rg-canvas-stats')
  const before = await stats.textContent()
  await expect(button).toHaveText('관련 연구 보기')
  expect(requests).toEqual([])
  await button.click()
  await expect(list).toHaveText([/Longformer <b>Long<\/b> Documents\s*관련도 88%/, /Reformer Efficient Transformer\s*관련도 70%/])
  await expect(button).toHaveText('관련 연구 숨기기')
  await expect(stats).toHaveText(before)

  // Selecting a temporary node keeps all of them, and leads back to the paper.
  await list.first().click()
  await expect(panel.locator('.rg-detail-type-badge')).toHaveText('관련 연구 2위')
  await expect(panel).toContainText('Longformer <b>Long</b> Documents과 성능을 비교한다.')
  await expect(panel.locator('.rg-citation-pills')).toContainText('비교 기준')
  await expect(panel.locator('.rg-citation-pills')).toContainText('관련도 88%')
  await expect(panel.locator('.rg-chat-data-pill')).toHaveText(['sparse attention'])
  await panel.locator('[data-rg-focus-node="paper:p1"]').click()
  await expect(list).toHaveCount(2)
  // The papers this one cites are still listed from the library alone.
  await expect(panel.locator('.rg-detail-section', { hasText: '이 논문이 인용한 논문' }).locator('.rg-related-item-btn')).toHaveText([CITED_IN_LIBRARY])

  // Another library paper takes them away.
  await panel.locator('[data-rg-focus-node="paper:p2"]').first().click()
  await expect(panel.locator('.rg-detail-title')).toHaveText(CITED_IN_LIBRARY)
  await panel.locator('[data-rg-focus-node="paper:p1"]').first().click()
  await expect(button).toHaveText('관련 연구 보기')

  // So does the button itself, and clearing the selection.
  await button.click()
  await expect(list).toHaveCount(2)
  await button.click()
  await expect(list).toHaveCount(0)
  await button.click()
  await expect(list).toHaveCount(2)
  const box = await page.locator('.rg-physics-canvas').boundingBox()
  await page.mouse.click(box.x + 12, box.y + box.height - 12)
  await expect(page.locator('#library-graph-row')).toHaveClass(/rg-inspector-collapsed/)
  await page.locator('#library-graph-search-input').fill('Sparse')
  await page.locator('[data-rg-search-pick="paper:p1"]').click()
  await expect(button).toHaveText('관련 연구 보기')
  expect(requests.every(request => request === 'GET p1')).toBe(true)
})

test('an unranked paper is evaluated only on request and never shows on another paper', async ({ page }) => {
  let answer
  const ranking = () => new Promise(resolve => { answer = () => resolve(RANKING) })
  const { panel, button, list, requests } = await openRelatedWork(page, { ranked: false, ranking })
  await expect(button).toHaveText('관련 연구 평가')
  expect(requests).toEqual([])
  await button.click()
  await expect(panel.locator('#rg-related-work [role=status]')).toHaveText('참고문헌 평가 중…')
  await button.click({ force: true })
  await expect.poll(() => requests).toEqual(['POST p1'])

  await panel.locator('[data-rg-focus-node="paper:p2"]').first().click()
  await expect(panel.locator('.rg-detail-title')).toHaveText(CITED_IN_LIBRARY)
  const answered = page.waitForResponse('**/reference-ranking**')
  answer()
  await answered
  await page.waitForTimeout(200)
  await expect(list).toHaveCount(0)
  await expect(panel.locator('#rg-related-work')).not.toContainText('Longformer')
  // The finished evaluation is there when the user returns.
  await panel.locator('[data-rg-focus-node="paper:p1"]').first().click()
  await expect(button).toHaveText('관련 연구 보기')
})

test('related work says why nothing can be shown', async ({ page }) => {
  const owned = { ...RANKING, top: ['1'] }
  let ranking = owned
  const { panel, button } = await openRelatedWork(page, { ranking: () => ranking })
  const status = panel.locator('#rg-related-work [role=status]')
  await button.click()
  await expect(status).toHaveText('관련이 깊은 연구 1편이 모두 라이브러리에 있습니다.')
  ranking = { httpStatus: 409, code: 'external_processing_blocked' }
  await button.click()
  await expect(status).toContainText('로컬 전용')
  ranking = { status: 'no_references' }
  await button.click()
  await expect(status).toHaveText('참고문헌을 찾지 못했습니다.')
})

test('a ranking in another language is not repeated without asking', async ({ page }) => {
  const { button, list, requests } = await openRelatedWork(page, { ranking: () => requests.at(-1).startsWith('GET') ? { status: 'not_analyzed' } : RANKING })
  await button.click()
  await expect(button).toHaveText('관련 연구 평가')
  expect(requests).toEqual(['GET p1'])
  await button.click()
  await expect(list).toHaveCount(2)
  expect(requests).toEqual(['GET p1', 'POST p1'])
})

test('related work is read in the language of its paper', async ({ page }) => {
  const { button, list } = await openRelatedWork(page, { node: { target_lang: 'en' } })
  const request = page.waitForRequest('**/reference-ranking**')
  await button.click()
  expect(new URL((await request).url()).searchParams.get('target_lang')).toBe('en')
  await expect(list).toHaveCount(2)
})

test('a temporary node can be looked up and added to the library', async ({ page }) => {
  const { panel, button, list } = await openRelatedWork(page)
  await page.route('**/api/library/p1/references/*', route => route.fulfill(
    route.request().url().endsWith('/2') ? { json: { url: 'https://arxiv.org/abs/2004.05150', title: 'Longformer' } } : { status: 404, json: {} }))
  await button.click()
  await list.nth(1).click()
  await expect(panel.locator('#rg-rec-import-btn')).toHaveCount(0)
  await panel.getByRole('button', { name: '원문 찾기' }).click()
  await expect(panel).toContainText('원문 링크를 찾지 못했습니다.')
  await expect(panel.getByRole('link', { name: 'Scholar' })).toHaveAttribute('href', /Reformer/)

  await panel.locator('[data-rg-focus-node="paper:p1"]').click()
  await list.first().click()
  await panel.getByRole('button', { name: '원문 찾기' }).click()
  await expect(panel.locator('#rg-rec-import-btn')).toBeVisible()
  // The link keeps the height of the button above it instead of shrinking to its text
  expect((await panel.locator('a.rg-detail-open-btn').boundingBox()).height).toBeGreaterThanOrEqual(34)
  await expect(panel.locator('a[href="https://arxiv.org/abs/2004.05150"]')).toBeVisible()
  // The address is kept while the node is on the canvas.
  await panel.locator('[data-rg-focus-node="paper:p1"]').click()
  await list.first().click()
  await expect(panel.locator('#rg-rec-import-btn')).toBeVisible()
})

test('related work and AI recommendations are switched separately', async ({ page }) => {
  const { panel, button, list } = await openRelatedWork(page)
  await page.route('**/api/library/graph/recommendations', route => route.fulfill({ json: { recommendations: [{ title: 'Mamba', reason: '선형 시간', url: 'https://arxiv.org/abs/2312.00752' }] } }))
  await button.click()
  await expect(list).toHaveCount(2)
  const openDisplaySettings = async () => {
    await page.locator('#rg-settings-toggle-btn').click()
    await page.locator('.rg-pop-section', { has: page.locator('.rg-pop-tools-grid') }).locator('summary').click()
  }
  await openDisplaySettings()
  await page.locator('#rg-fetch-recs-btn').click()
  await expect(page.locator('#rg-ghost-recs-btn')).toHaveAttribute('aria-pressed', 'true')
  await expect(list).toHaveCount(2)
  await page.keyboard.press('Escape')

  // A temporary node of this paper stays selected while the recommendations are switched off.
  await list.first().click()
  await openDisplaySettings()
  await page.locator('#rg-ghost-recs-btn').click()
  await expect(page.locator('#rg-ghost-recs-btn')).toHaveAttribute('aria-pressed', 'false')
  await expect(panel.locator('.rg-detail-type-badge')).toHaveText('관련 연구 2위')
  await expect(page.locator('#library-graph-row')).not.toHaveClass(/rg-inspector-collapsed/)
})
