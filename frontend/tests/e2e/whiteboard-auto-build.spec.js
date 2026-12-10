import { test, expect } from '@playwright/test'
import { SAMPLE_PDF_A, SAMPLE_PDF_B, gotoApp, mockBaseRoutes } from './helpers.js'

const MOCK_DOCS = [
  {
    id: 'doc_1',
    filename: 'attention.pdf',
    total_pages: 15,
    content_kind: 'pdf',
    folder_id: 'f1',
    metadata: { title: 'Attention Is All You Need', year: '2017', categories: ['NLP'] },
  },
  {
    id: 'doc_2',
    filename: 'flashattention.pdf',
    total_pages: 18,
    content_kind: 'pdf',
    folder_id: 'f1',
    metadata: { title: 'FlashAttention: IO-Aware Exact Attention', year: '2022', categories: ['NLP'] },
  },
  {
    id: 'doc_3',
    filename: 'mamba.pdf',
    total_pages: 14,
    content_kind: 'pdf',
    folder_id: 'f2',
    metadata: { title: 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces', year: '2023', categories: ['SSM'] },
  },
  {
    id: 'doc_web',
    filename: 'article.json',
    total_pages: 1,
    content_kind: 'html_article',
    folder_id: 'f1',
    metadata: { title: 'Web Blog Post (Not PDF)' },
  },
]

const MOCK_FOLDERS = [
  { id: 'f_empty', name: 'Empty Folder', color: '#94a3b8' },
  { id: 'f1', name: 'Attention Papers', color: '#3b82f6' },
  { id: 'f2', name: 'SSM Papers', color: '#10b981' },
]

function buildSseBody(events) {
  return events.map(evt => `data: ${JSON.stringify(evt)}\n\n`).join('')
}

async function setupWhiteboardMocks(page, { initialBoards = null, sseEvents = null } = {}) {
  const boards = new Map()
  const seed = initialBoards || [
    {
      id: 'wb_1',
      title: '연구 보드 1',
      version: 1,
      viewport: { x: 80, y: 60, zoom: 1 },
      state: {
        schemaVersion: 1,
        gridStyle: 'dots',
        groups: {},
        items: {},
        frames: {},
        connectors: {},
        strokes: [],
        savedViews: [],
      },
      created_at: '2026-12-07T00:00:00Z',
      updated_at: '2026-12-07T00:00:00Z',
    },
  ]
  for (const b of seed) boards.set(b.id, structuredClone(b))
  let boardSeq = boards.size
  let autoBuildRequests = []

  await mockBaseRoutes(page, { documents: MOCK_DOCS, folders: MOCK_FOLDERS })

  await page.route('**/api/library/*/pdf', route => {
    const body = route.request().url().includes('doc_2') ? SAMPLE_PDF_B : SAMPLE_PDF_A
    return route.fulfill({ status: 200, contentType: 'application/pdf', body })
  })
  await page.route('**/api/library/*/cover', route =>
    route.fulfill({ status: 404, body: '' }),
  )

  await page.route('**/api/whiteboards/ai-auto-build/candidates', route => {
    const reqBody = route.request().postDataJSON() || {}
    const seedId = reqBody.seed_doc_id || null
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        total_papers: 3,
        max_papers_limit: 10,
        default_max_papers: 8,
        papers: [],
        recommended_groups: [
          {
            id: 'rec_1',
            label: 'Attention & Linear SSM',
            doc_ids: ['doc_1', 'doc_2', 'doc_3'],
            relation_count: 2,
            reason: '인용 1건 · 공유 개념 2건',
          },
        ],
        board_related_doc_ids: ['doc_1', 'doc_2', 'doc_3'],
        seed_related: seedId ? {
          seed_doc_id: seedId,
          related_papers: [
            {
              doc_id: 'doc_2',
              title: 'FlashAttention: IO-Aware Exact Attention',
              score: 0.96,
              relation_type: 'extends',
              direction: 'to_seed',
              source: 'cited_by',
              label: '기준 논문 인용',
              reason: '기준 논문을 인용 · 공유 개념: Self-Attention',
            },
            {
              doc_id: 'doc_3',
              title: 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces',
              score: 0.72,
              relation_type: 'compares',
              direction: 'undirected',
              source: 'semantic_tfidf',
              label: '선형 시퀀스 비교',
              reason: '유사도 72% (attention, sequence)',
            },
          ].filter(item => item.doc_id !== seedId),
        } : null,
      }),
    })
  })

  const defaultEvents = sseEvents || [
    { type: 'stage', stage: 'collecting', paper_count: 3, signal_count: 2, message: '논문 3편을 수집했습니다.' },
    { type: 'stage', stage: 'analyzing', paper_count: 3, signal_count: 2, message: 'AI가 화이트보드를 구성하는 중...' },
    { type: 'command', command: { op: 'set_title', title: '효율적 시퀀스 모델링 지도' } },
    { type: 'command', command: { op: 'create_zone', zone_id: 'z1', title: '1. 기준 모델', color: 'blue', description: '표준 Transformer의 O(N²) 병목 정의' } },
    { type: 'command', command: { op: 'add_paper', zone_id: 'z1', doc_id: 'doc_1' } },
    { type: 'command', command: { op: 'add_paper_note', doc_id: 'doc_1', title: 'Transformer 핵심 노트', content: '> 📄 [[doc_1#p1|Attention Is All You Need]]\n\n### 핵심\nMulti-Head Self-Attention 도입.', tags: ['Baseline'] } },
    { type: 'command', command: { op: 'create_zone', zone_id: 'z2', title: '2. 효율화 & 선형 대안', color: 'violet', description: 'IO-Aware 커널과 Selective SSM 비교' } },
    { type: 'command', command: { op: 'add_paper', zone_id: 'z2', doc_id: 'doc_2' } },
    { type: 'command', command: { op: 'add_paper_note', doc_id: 'doc_2', title: 'FlashAttention 핵심 노트', content: '> 📄 [[doc_2#p1|FlashAttention]]\n\n### 핵심\nSRAM Tiling으로 O(N) HBM 달성.', tags: ['IO-Aware'] } },
    { type: 'command', command: { op: 'add_paper', zone_id: 'z2', doc_id: 'doc_3' } },
    { type: 'command', command: { op: 'add_paper_note', doc_id: 'doc_3', title: 'Mamba 핵심 노트', content: '> 📄 [[doc_3#p1|Mamba]]\n\n### 핵심\n입력 의존적 Selective SSM.', tags: ['SSM'] } },
    {
      type: 'command',
      command: {
        op: 'connect_papers',
        from_doc_id: 'doc_1',
        to_doc_id: 'doc_2',
        relation_type: 'extends',
        label: 'HBM I/O 병목 해결',
        explanation: '표준 Self-Attention의 N×N 행렬 HBM 저장 비용을 SRAM 타일링으로 해결합니다.',
      },
    },
    {
      type: 'command',
      command: {
        op: 'add_matrix',
        title: '핵심 기법 비교표',
        columns: ['논문', '방법론', '복잡도'],
        rows: [
          ['Transformer', 'Self-Attention', 'O(N²)'],
          ['FlashAttention', 'SRAM Tiling', 'O(N) HBM'],
          ['Mamba', 'Selective SSM', 'O(N)'],
        ],
      },
    },
    {
      type: 'command',
      command: {
        op: 'add_synthesis',
        title: '종합 인사이트',
        content: '### 종합\n- IO-Aware 정확 어텐션과 선형 SSM 하이브리드 탐색.',
      },
    },
    { type: 'done', summary: { zones: 2, papers: 3, notes: 3, connectors: 1, has_matrix: true, has_synthesis: true, used_fallback: false } },
  ]

  await page.route('**/api/whiteboards/ai-auto-build', async route => {
    const body = route.request().postDataJSON()
    autoBuildRequests.push(body)
    let events = defaultEvents
    if (body?.include_external_recommendations) {
      const externalEvents = [
        {
          type: 'command',
          command: {
            op: 'create_zone',
            zone_id: 'z_external_rec',
            title: '추천 외부 논문 (미보유)',
            color: 'amber',
            description: '라이브러리에 아직 없지만 함께 읽으면 좋은 연관 논문',
          },
        },
        {
          type: 'command',
          command: {
            op: 'add_external_paper',
            ext_id: 'ext_1',
            zone_id: 'z_external_rec',
            title: 'FlashAttention-2: Faster Attention with Better Parallelism',
            url: 'https://arxiv.org/abs/2307.08691',
            scholar_url: 'https://scholar.google.com/scholar?q=FlashAttention-2',
            url_verified: true,
            content: '> 🌐 **라이브러리 외 추천 논문** · 🔗 [arXiv 원문 보기](https://arxiv.org/abs/2307.08691) · [Google Scholar](https://scholar.google.com/scholar?q=FlashAttention-2)\n\n**Tri Dao · 2023**\n\n### 추천 이유\nFlashAttention의 GPU 점유율과 시퀀스 차원 병렬화를 대폭 개선한 직접 후속 논문입니다.',
            tags: ['arXiv', 'external-rec'],
          },
        },
        {
          type: 'command',
          command: {
            op: 'connect_papers',
            from_doc_id: 'doc_2',
            to_doc_id: 'ext_1',
            relation_type: 'extends',
            label: '병렬화 개선',
            explanation: '시퀀스 차원 워크 파티셔닝을 도입한 직접 후속 연구입니다.',
          },
        },
      ]
      events = [
        ...defaultEvents.slice(0, -1),
        ...externalEvents,
        {
          type: 'done',
          summary: { zones: 3, papers: 3, external_papers: 1, notes: 3, connectors: 2, has_matrix: true, has_synthesis: true, used_fallback: false },
        },
      ]
    }
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: buildSseBody(events),
    })
  })

  await page.route('**/api/whiteboards', async route => {
    const method = route.request().method()
    if (method === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          whiteboards: [...boards.values()].map(b => ({
            id: b.id,
            title: b.title,
            version: b.version,
            paper_count: Object.keys(b.state?.groups || {}).length,
            item_count: Object.keys(b.state?.items || {}).length,
            created_at: b.created_at,
            updated_at: b.updated_at,
          })),
        }),
      })
    }
    if (method === 'POST') {
      boardSeq += 1
      const payload = route.request().postDataJSON() || {}
      const id = `wb_${boardSeq}`
      const created = {
        id,
        title: payload.title || `연구 보드 ${boardSeq}`,
        version: 1,
        viewport: payload.viewport || { x: 80, y: 60, zoom: 1 },
        state: payload.state || {
          schemaVersion: 1,
          gridStyle: 'dots',
          groups: {},
          items: {},
          frames: {},
          connectors: {},
          strokes: [],
          savedViews: [],
        },
        created_at: '2026-12-07T01:00:00Z',
        updated_at: '2026-12-07T01:00:00Z',
      }
      boards.set(id, created)
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(created) })
    }
    return route.continue()
  })

  await page.route(/\/api\/whiteboards\/wb_[^/]+$/, async route => {
    const id = new URL(route.request().url()).pathname.split('/').pop()
    const board = boards.get(id)
    if (!board) return route.fulfill({ status: 404, json: { detail: 'Not found' } })
    const method = route.request().method()
    if (method === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(board) })
    }
    if (method === 'PATCH') {
      const patch = route.request().postDataJSON() || {}
      if (patch.title !== undefined) board.title = patch.title
      if (patch.viewport !== undefined) board.viewport = patch.viewport
      if (patch.state !== undefined) board.state = patch.state
      board.version += 1
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(board) })
    }
    return route.continue()
  })

  return { boards, getAutoBuildRequests: () => autoBuildRequests }
}

test('empty whiteboard AI CTA builds zones, non-overlapping headers/cards, connector description, and supports 1-step Ctrl+Z undo', async ({ page }) => {
  await setupWhiteboardMocks(page)
  await gotoApp(page)

  // Open Whiteboard workspace page
  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('#page-whiteboard .wb-home-card[data-board-id]').first().click()
  const emptyAiBtn = page.locator('.wb-empty-ai-build-btn')
  await expect(emptyAiBtn).toBeVisible()

  // Open AI Auto-Build modal from Empty Canvas CTA
  await emptyAiBtn.click()
  const modal = page.locator('.wb-ai-build-modal')
  await expect(modal).toBeVisible()

  // Recommended group chip from Research Graph renders, and html_article is excluded (3 PDFs total)
  await expect(modal.locator('#wb-ab-total-pill')).toContainText('3')
  await expect(modal.locator('.wb-ai-rec-chip', { hasText: 'Attention & Linear SSM' })).toBeVisible()

  // Switch to Folder tab -> auto-selects non-empty folder (not Empty Folder)
  await modal.locator('[data-ab-scope="folder"]').click()
  await expect(modal.locator('#wb-ab-folder-select')).toHaveValue('f1')

  // Switch to Manual tab -> typing keeps search input DOM node intact (Korean IME safety)
  await modal.locator('[data-ab-scope="manual"]').click()
  const searchInput = modal.locator('#wb-ab-manual-search')
  await searchInput.fill('Flash')
  await expect(searchInput).toBeFocused()
  await expect(modal.locator('.wb-ai-manual-row')).toHaveCount(1)

  // Switch back to AI Auto-Select and run with recommended group
  await modal.locator('[data-ab-scope="auto"]').click()
  await modal.locator('.wb-ai-rec-chip', { hasText: 'Attention & Linear SSM' }).click()
  await modal.locator('.wb-ab-run-btn').click()

  // Modal closes and board populates with zones, zone descriptions, paper headers, markdown notes, matrix, connector
  await expect(modal).toHaveCount(0)
  await expect(page.locator('.wb-frame')).toHaveCount(2)
  await expect(page.locator('.wb-frame-desc')).toHaveCount(2)
  await expect(page.locator('.wb-group-header')).toHaveCount(3)
  await expect(page.locator('.wb-item-stack')).toHaveCount(3)
  await expect(page.locator('.wb-item-markdown')).toHaveCount(4) // 3 paper notes + 1 synthesis
  await expect(page.locator('.wb-item-matrix')).toHaveCount(1)
  await expect(page.locator('.wb-connector-label.has-description')).toHaveCount(1)

  // Default board title was auto-renamed to AI's suggested title
  await expect(page.locator('#wb-board-select-label')).toHaveText('효율적 시퀀스 모델링 지도')

  // Verify real DOM bounding boxes: ZERO overlap among .wb-group-header elements and each stays inside a .wb-frame
  const overlapAudit = await page.evaluate(() => {
    const overlap = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
    const headers = [...document.querySelectorAll('.wb-group-header')].map(el => el.getBoundingClientRect())
    const frames = [...document.querySelectorAll('.wb-frame')].map(el => el.getBoundingClientRect())
    let headerCollisions = 0
    for (let i = 0; i < headers.length; i++) {
      for (let j = i + 1; j < headers.length; j++) {
        if (overlap(headers[i], headers[j])) headerCollisions += 1
      }
    }
    let headerOverflows = 0
    for (const h of headers) {
      const insideAny = frames.some(f => h.left >= f.left - 2 && h.right <= f.right + 2 && h.top >= f.top - 2 && h.bottom <= f.bottom + 2)
      if (!insideAny) headerOverflows += 1
    }
    return { headerCollisions, headerOverflows, headers: headers.length, frames: frames.length }
  })
  expect(overlapAudit.headerCollisions).toBe(0)
  expect(overlapAudit.headerOverflows).toBe(0)

  // Click connector label -> selection bar displays editable relationship description
  await page.locator('.wb-connector-label.has-description').click()
  const descInput = page.locator('#wb-conn-desc-input')
  await expect(descInput).toBeVisible()
  await expect(descInput).toHaveValue(/SRAM 타일링/)

  // 1-step Ctrl+Z undo reverts the entire AI build cleanly back to empty state
  await page.locator('.wb-stage').focus()
  await page.keyboard.press('Control+z')
  await expect(page.locator('.wb-frame')).toHaveCount(0)
  await expect(page.locator('.wb-group-header')).toHaveCount(0)
  await expect(emptyAiBtn).toBeVisible()
})

test('top bar AI button on non-empty board succeeds in "Create new whiteboard" mode without self-aborting', async ({ page }) => {
  const prePopulatedBoard = {
    id: 'wb_existing',
    title: '기존 연구 보드',
    version: 3,
    viewport: { x: 80, y: 60, zoom: 1 },
    state: {
      schemaVersion: 1,
      gridStyle: 'dots',
      groups: {
        g1: { id: 'g1', docId: 'doc_1', title: 'Attention Is All You Need', totalPages: 15, layoutMode: 'stack', collapsed: true, x: 0, y: 0, color: 'blue' },
      },
      items: {
        stk1: { id: 'stk1', type: 'stack', docId: 'doc_1', groupId: 'g1', pages: [1, 2, 3], activeIndex: 0, x: 0, y: 58, w: 340, h: 465, zIndex: 10 },
      },
      frames: {},
      connectors: {},
      strokes: [],
      savedViews: [],
    },
    created_at: '2026-12-07T00:00:00Z',
    updated_at: '2026-12-07T00:00:00Z',
  }

  const { boards, getAutoBuildRequests } = await setupWhiteboardMocks(page, {
    initialBoards: [prePopulatedBoard],
  })
  await gotoApp(page)
  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('#page-whiteboard .wb-home-card[data-board-id]').first().click()
  await expect(page.locator('#wb-ai-build-btn')).toBeVisible()

  // Click Top Bar AI button
  await page.locator('#wb-ai-build-btn').click()
  const modal = page.locator('.wb-ai-build-modal')
  await expect(modal).toBeVisible()

  // Both destination options ("새 화이트보드에 생성" & "현재 보드 빈 영역에 추가") AND board scope tab are visible
  await expect(modal.locator('[data-ab-scope="board"]')).toBeVisible()
  await expect(modal.locator('[data-ab-target="new-board"]')).toHaveClass(/active/)
  await expect(modal.locator('[data-ab-target="append"]')).toBeVisible()

  // Execute in "Create new whiteboard" mode (regression test for P0 self-abort bug)
  await modal.locator('.wb-ab-run-btn').click()
  await expect(modal).toHaveCount(0)

  // New board created, NOT aborted, populated with 2 zones & 3 papers, and auto-renamed
  await expect(page.locator('.wb-frame')).toHaveCount(2)
  await expect(page.locator('.wb-group-header')).toHaveCount(3)
  await expect(page.locator('#wb-board-select-label')).toHaveText('효율적 시퀀스 모델링 지도')
  expect(boards.size).toBe(2)
  expect(getAutoBuildRequests().length).toBe(1)
  expect(getAutoBuildRequests()[0].scope).toBe('board')
})

test('group header AI button opens anchor-paper seed mode, previews related papers, and links them onto the board', async ({ page }) => {
  const prePopulatedBoard = {
    id: 'wb_seed_board',
    title: '기준 논문 테스트 보드',
    version: 1,
    viewport: { x: 80, y: 60, zoom: 1 },
    state: {
      schemaVersion: 1,
      gridStyle: 'dots',
      groups: {
        g_seed: { id: 'g_seed', docId: 'doc_1', title: 'Attention Is All You Need', totalPages: 15, layoutMode: 'stack', collapsed: true, x: 0, y: 0, color: 'blue' },
      },
      items: {
        stk_seed: { id: 'stk_seed', type: 'stack', docId: 'doc_1', groupId: 'g_seed', pages: [1, 2, 3], activeIndex: 0, x: 0, y: 58, w: 340, h: 465, zIndex: 10 },
      },
      frames: {},
      connectors: {},
      strokes: [],
      savedViews: [],
    },
    created_at: '2026-12-07T00:00:00Z',
    updated_at: '2026-12-07T00:00:00Z',
  }

  const { getAutoBuildRequests } = await setupWhiteboardMocks(page, {
    initialBoards: [prePopulatedBoard],
  })
  await gotoApp(page)
  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('#page-whiteboard .wb-home-card[data-board-id]').first().click()

  // Click the AI sparkles button directly on the anchor paper's group header
  const aiExpandBtn = page.locator('.wb-group-header [data-group-action="ai-expand"]')
  await expect(aiExpandBtn).toBeVisible()
  await aiExpandBtn.click()

  const modal = page.locator('.wb-ai-build-modal')
  await expect(modal).toBeVisible()
  await expect(modal.locator('[data-ab-scope="seed"]')).toHaveClass(/active/)
  await expect(modal.locator('#wb-ab-seed-select')).toHaveValue('doc_1')
  // Triggered from an on-board paper defaults to appending onto the current board
  await expect(modal.locator('[data-ab-target="append"]')).toHaveClass(/active/)

  // Related paper preview rows with connection reasons load automatically
  await expect(modal.locator('.wb-ai-seed-row')).toHaveCount(2)
  await expect(modal.locator('.wb-ai-seed-reason').first()).toContainText('기준 논문을 인용')

  // Run AI expansion
  await modal.locator('.wb-ab-run-btn').click()
  await expect(modal).toHaveCount(0)

  // Existing anchor paper reused (total 3 paper groups, NOT 4), connector links anchor -> related paper
  await expect(page.locator('.wb-group-header')).toHaveCount(3)
  await expect(page.locator('.wb-connector-label.has-description')).toHaveCount(1)

  const reqs = getAutoBuildRequests()
  expect(reqs.length).toBe(1)
  expect(reqs[0].scope).toBe('seed')
  expect(reqs[0].seed_doc_id).toBe('doc_1')
  expect(reqs[0].doc_ids).toEqual(['doc_1', 'doc_2', 'doc_3'])
})

test('opt-in external paper recommendations render arXiv Markdown cards with clickable links and dashed connectors', async ({ page }) => {
  const { getAutoBuildRequests } = await setupWhiteboardMocks(page)
  await gotoApp(page)

  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('#page-whiteboard .wb-home-card[data-board-id]').first().click()
  await page.locator('.wb-empty-ai-build-btn').click()

  const modal = page.locator('.wb-ai-build-modal')
  await expect(modal).toBeVisible()

  // External recommendation option is opt-in (unchecked by default)
  const extCheckbox = modal.locator('#wb-ab-opt-external')
  await expect(extCheckbox).toBeVisible()
  await expect(extCheckbox).not.toBeChecked()
  await extCheckbox.check()
  await expect(extCheckbox).toBeChecked()

  await modal.locator('.wb-ab-run-btn').click()
  await expect(modal).toHaveCount(0)

  // Verify request flag forwarded cleanly
  const reqs = getAutoBuildRequests()
  expect(reqs.length).toBe(1)
  expect(reqs[0].include_external_recommendations).toBe(true)

  // External Markdown card renders with arXiv badge, open-external action button, and safe target="_blank" link
  const extCard = page.locator('.wb-item-markdown.is-external-rec')
  await expect(extCard).toHaveCount(1)
  await expect(extCard.locator('.wb-md-ext-badge.is-verified')).toHaveText('arXiv')
  await expect(extCard.locator('[data-md-action="open-external"]')).toBeVisible()

  const arxivLink = extCard.locator('.wb-md-card-rendered a[href="https://arxiv.org/abs/2307.08691"]')
  await expect(arxivLink).toBeVisible()
  await expect(arxivLink).toHaveAttribute('target', '_blank')
  await expect(arxivLink).toHaveAttribute('rel', /noopener/)

  // Dashed connector links library paper to external recommendation card
  await expect(page.locator('path.wb-connector-path[stroke-dasharray="7 5"]')).toHaveCount(1)

  // Audit zero frame / header collisions with the extra external recommendation zone included
  const audit = await page.evaluate(() => {
    const overlap = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
    const frames = [...document.querySelectorAll('.wb-frame')].map(el => el.getBoundingClientRect())
    const headers = [...document.querySelectorAll('.wb-group-header')].map(el => el.getBoundingClientRect())
    let frameCollisions = 0
    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        if (overlap(frames[i], frames[j])) frameCollisions += 1
      }
    }
    let headerCollisions = 0
    for (let i = 0; i < headers.length; i++) {
      for (let j = i + 1; j < headers.length; j++) {
        if (overlap(headers[i], headers[j])) headerCollisions += 1
      }
    }
    return { frameCollisions, headerCollisions, frames: frames.length }
  })
  expect(audit.frames).toBe(3)
  expect(audit.frameCollisions).toBe(0)
  expect(audit.headerCollisions).toBe(0)
})

test('the whiteboard home AI button builds onto a new board and opens it', async ({ page }) => {
  await setupWhiteboardMocks(page)
  await gotoApp(page)
  await page.locator('[data-page="whiteboard"]').click()
  await page.locator('#wb-home-ai-build-btn').click()
  const modal = page.locator('.wb-ai-build-modal')
  await expect(modal).toBeVisible()
  await modal.locator('.wb-ai-rec-chip', { hasText: 'Attention & Linear SSM' }).click()
  await modal.locator('.wb-ab-run-btn').click()
  await expect(modal).toHaveCount(0)
  await expect(page.locator('.wb-frame')).toHaveCount(2)
  await expect(page).toHaveURL(/#whiteboard\?board=wb_2$/)
  await expect(page.locator('#page-whiteboard .wb-home')).toBeHidden()

  // The existing board stays untouched; back returns to a home listing both.
  await page.locator('[data-history-nav="back"]').click()
  await expect(page.locator('#page-whiteboard .wb-home-card[data-board-id]')).toHaveCount(2)
})

test('Research Graph seed route builds a link skeleton without AI, then "Fill with AI" writes onto it in place', async ({ page }) => {
  await setupWhiteboardMocks(page)
  const sent = []
  const skeletonEvents = [
    { type: 'command', command: { op: 'set_title', title: 'Attention — 연관 연구 맵' } },
    { type: 'command', command: { op: 'create_zone', zone_id: 'z1', title: '1. 기준 논문', color: 'blue' } },
    { type: 'command', command: { op: 'add_paper', zone_id: 'z1', doc_id: 'doc_1' } },
    { type: 'command', command: { op: 'create_zone', zone_id: 'z2', title: '2. 직접 인용', color: 'violet' } },
    { type: 'command', command: { op: 'add_paper', zone_id: 'z2', doc_id: 'doc_2' } },
    { type: 'command', command: { op: 'connect_papers', from_doc_id: 'doc_2', to_doc_id: 'doc_1', relation_type: 'cites', label: '인용' } },
    { type: 'done', summary: { zones: 2, papers: 2, connectors: 1, skeleton: true } },
  ]
  const fillEvents = [
    { type: 'command', command: { op: 'create_zone', zone_id: 'z1', title: 'ignored' } },
    { type: 'command', command: { op: 'add_paper', zone_id: 'z1', doc_id: 'doc_1' } },
    { type: 'command', command: { op: 'add_paper_note', doc_id: 'doc_1', title: 'Transformer', content: '### 핵심\n- Self-attention' } },
    { type: 'command', command: { op: 'connect_papers', from_doc_id: 'doc_2', to_doc_id: 'doc_1', relation_type: 'extends', label: 'IO-Aware 확장', explanation: 'SRAM 타일링으로 어텐션을 가속합니다.' } },
    { type: 'done', summary: { notes: 1, connectors: 1 } },
  ]
  await page.route('**/api/whiteboards/ai-auto-build', async route => {
    const body = route.request().postDataJSON()
    sent.push(body)
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream; charset=utf-8',
      body: buildSseBody(body?.skeleton ? skeletonEvents : fillEvents),
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#whiteboard?seed=doc_1' })

  const modal = page.locator('.wb-ai-build-modal')
  await expect(modal).toBeVisible()
  await expect(modal.locator('[data-ab-scope="seed"]')).toHaveClass(/active/)
  await modal.locator('[data-ab-write="skeleton"]').click()
  await expect(modal.locator('#wb-ab-ai-options')).toBeHidden()
  await modal.locator('.wb-ab-run-btn').click()

  await expect(page.locator('.wb-frame')).toHaveCount(2)
  await expect(page.locator('.wb-group-header')).toHaveCount(2)
  await expect(page.locator('.wb-item-markdown')).toHaveCount(0)
  await expect(page.locator('.wb-connector-label.has-description')).toHaveCount(0)

  const fillBtn = page.locator('#wb-ai-fill-btn')
  await expect(fillBtn).toBeVisible()
  await fillBtn.click()

  await expect(page.locator('.wb-item-markdown')).toHaveCount(1)
  await expect(page.locator('.wb-connector-label.has-description')).toHaveCount(1)
  await expect(page.locator('.wb-connector-label')).toHaveCount(1)
  await expect(page.locator('.wb-frame')).toHaveCount(2)

  expect(sent[0]).toMatchObject({ scope: 'seed', seed_doc_id: 'doc_1', skeleton: true })
  expect(sent[1]).toMatchObject({ scope: 'board', skeleton: false, expand_board_related: false })
  expect(sent[1].existing_doc_ids.sort()).toEqual(['doc_1', 'doc_2'])
  expect(sent[1].board_links).toEqual([{ from_doc_id: 'doc_2', to_doc_id: 'doc_1', label: '인용' }])
})
