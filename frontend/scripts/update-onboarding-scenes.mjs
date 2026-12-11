// Sample data and scripted actions for each update onboarding clip (see record-update-onboarding.mjs).
import { ATTENTION_PAGES, attentionTranslation } from './demo-attention-ko.mjs'

const pick = (locale, ko, en) => (locale === 'ko' ? ko : en)

const PAPERS = [
  ['doc_attention', 'Attention Is All You Need', 2017, 15],
  ['doc_flash', 'FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness', 2022, 34],
  ['doc_mamba', 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces', 2023, 36],
]
const documents = PAPERS.map(([id, title, year, pages]) => ({
  id, filename: `${id.slice(4)}.pdf`, total_pages: pages, content_kind: 'pdf', folder_id: 'f1',
  document_mode: 'research', document_type: 'research_paper', translated_pages: [],
  metadata: { title, year: String(year), categories: ['ML'] },
}))
const folders = locale => [{ id: 'f1', name: pick(locale, '시퀀스 모델링', 'Sequence modeling'), color: '#3b82f6' }]
const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
// Clips use the collapsed (icon) sidebar so the feature gets the whole window.
async function collapseSidebar(page) {
  if (!(await page.locator('#app-sidebar.collapsed').count())) await page.locator('#sidebar-toggle-btn').click()
}

const emptyBoardState = { schemaVersion: 1, gridStyle: 'dots', groups: {}, items: {}, frames: {}, connectors: {}, strokes: [], savedViews: [] }

function whiteboardEvents(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const command = command => ({ type: 'command', command })
  return [
    [200, { type: 'stage', stage: 'collecting', paper_count: 3, signal_count: 2, message: k('논문 3편을 수집했습니다.', 'Collected 3 papers.') }],
    [500, { type: 'stage', stage: 'analyzing', paper_count: 3, signal_count: 2, message: k('AI가 화이트보드를 구성하는 중...', 'AI is laying out the whiteboard...') }],
    [700, command({ op: 'set_title', title: k('효율적 시퀀스 모델링 지도', 'Efficient sequence modeling map') })],
    [400, command({ op: 'create_zone', zone_id: 'z1', title: k('1. 기준 모델', '1. Baseline'), color: 'blue', description: k('Transformer의 O(N²) 어텐션 병목', "The Transformer's O(N²) attention bottleneck") })],
    [400, command({ op: 'add_paper', zone_id: 'z1', doc_id: 'doc_attention' })],
    [400, command({ op: 'add_paper_note', doc_id: 'doc_attention', title: k('Transformer 핵심', 'Transformer in brief'), content: k('### 핵심\n멀티헤드 셀프 어텐션으로 순환 구조를 대체합니다.', '### Key idea\nMulti-head self-attention replaces recurrence.'), tags: ['Baseline'] })],
    [500, command({ op: 'create_zone', zone_id: 'z2', title: k('2. 효율화와 선형 대안', '2. Efficiency and linear alternatives'), color: 'violet', description: k('IO-Aware 커널과 선택적 SSM', 'IO-aware kernels and selective SSMs') })],
    [400, command({ op: 'add_paper', zone_id: 'z2', doc_id: 'doc_flash' })],
    [350, command({ op: 'add_paper_note', doc_id: 'doc_flash', title: k('FlashAttention 핵심', 'FlashAttention in brief'), content: k('### 핵심\nSRAM 타일링으로 HBM 접근을 줄여 정확한 어텐션을 가속합니다.', '### Key idea\nSRAM tiling cuts HBM traffic for exact attention.'), tags: ['IO-Aware'] })],
    [400, command({ op: 'add_paper', zone_id: 'z2', doc_id: 'doc_mamba' })],
    [350, command({ op: 'add_paper_note', doc_id: 'doc_mamba', title: k('Mamba 핵심', 'Mamba in brief'), content: k('### 핵심\n입력에 따라 달라지는 선택적 SSM으로 선형 시간에 처리합니다.', '### Key idea\nInput-dependent selective SSMs run in linear time.'), tags: ['SSM'] })],
    [500, command({ op: 'connect_papers', from_doc_id: 'doc_attention', to_doc_id: 'doc_flash', relation_type: 'extends', label: k('HBM I/O 병목 해결', 'Fixes the HBM I/O bottleneck'), explanation: k('N×N 어텐션 행렬을 HBM에 쓰지 않고 SRAM 타일 안에서 계산합니다.', 'Computes attention inside SRAM tiles instead of writing the N×N matrix to HBM.') })],
    [400, command({ op: 'connect_papers', from_doc_id: 'doc_attention', to_doc_id: 'doc_mamba', relation_type: 'compares', label: k('선형 시간 대안', 'Linear-time alternative'), explanation: k('어텐션 없이 선택적 상태 공간으로 긴 시퀀스를 처리합니다.', 'Handles long sequences with selective state spaces instead of attention.') })],
    [500, command({ op: 'add_matrix', title: k('핵심 기법 비교', 'Method comparison'), columns: k(['논문', '방법', '복잡도'], ['Paper', 'Method', 'Complexity']), rows: [['Transformer', 'Self-Attention', 'O(N²)'], ['FlashAttention', 'SRAM tiling', 'O(N) HBM'], ['Mamba', 'Selective SSM', 'O(N)']] })],
    [500, command({ op: 'add_synthesis', title: k('종합 인사이트', 'Synthesis'), content: k('### 종합\n- 정확한 IO-Aware 어텐션과 선형 SSM을 섞는 하이브리드가 다음 단계입니다.', '### Takeaway\n- Hybrids of exact IO-aware attention and linear SSMs are the next step.') })],
    [300, { type: 'done', summary: { zones: 2, papers: 3, notes: 3, connectors: 2, has_matrix: true, has_synthesis: true, used_fallback: false } }],
  ]
}

const whiteboard = {
  data: locale => ({
    documents, folders: folders(locale),
    streams: { '/api/whiteboards/ai-auto-build': whiteboardEvents(locale) },
    board: { id: 'wb_1', title: pick(locale, '연구 보드 1', 'Research board 1'), version: 1, viewport: { x: 80, y: 60, zoom: 1 },
      state: emptyBoardState, created_at: '2026-12-07T00:00:00Z', updated_at: '2026-12-07T00:00:00Z' },
    group: pick(locale, '어텐션과 선형 시퀀스 모델', 'Attention and linear sequence models'),
  }),
  async routes(page, data) {
    const boards = new Map([[data.board.id, structuredClone(data.board)]])
    await page.route('**/api/library/*/cover', route => route.fulfill({ status: 404, body: '' }))
    await page.route('**/api/whiteboards/ai-auto-build/candidates', route => route.fulfill(json({
      total_papers: 3, max_papers_limit: 10, default_max_papers: 8, papers: [],
      recommended_groups: [{ id: 'rec_1', label: data.group, doc_ids: PAPERS.map(([id]) => id), relation_count: 2, reason: '' }],
      board_related_doc_ids: PAPERS.map(([id]) => id), seed_related: null,
    })))
    await page.route('**/api/whiteboards', route => route.fulfill(json({ whiteboards: [...boards.values()].map(board => ({
      id: board.id, title: board.title, version: board.version, paper_count: 0, item_count: 0, created_at: board.created_at, updated_at: board.updated_at,
    })) })))
    await page.route(/\/api\/whiteboards\/wb_[^/]+$/, route => {
      const board = boards.get(new URL(route.request().url()).pathname.split('/').pop())
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON() || {}
        Object.assign(board, Object.fromEntries(['title', 'viewport', 'state'].filter(key => patch[key] !== undefined).map(key => [key, patch[key]])))
        board.version += 1
      }
      return route.fulfill(json(board))
    })
  },
  async prepare(page) {
    await page.locator('[data-page="whiteboard"]').click()
    await page.locator('#page-whiteboard .wb-home-card[data-board-id]').first().click()
    await page.locator('.wb-empty-ai-build-btn').waitFor()
    // Give the board the whole window: app sidebar, paper drawer and minimap collapsed.
    await collapseSidebar(page)
    await page.locator('.wb-drawer-close-btn').click()
    await page.locator('.wb-minimap-toggle-btn').click()
    await page.waitForTimeout(600)
  },
  async play(page, move, data) {
    await page.waitForTimeout(500)
    await move.click(page.locator('.wb-empty-ai-build-btn'))
    const modal = page.locator('.wb-ai-build-modal')
    await move.click(modal.locator('.wb-ai-rec-chip', { hasText: data.group }), { pause: 400 })
    await move.click(modal.locator('.wb-ab-run-btn'), { pause: 350 })
    await page.locator('.wb-item-matrix').waitFor({ timeout: 15000 })
    await page.waitForTimeout(1400)
    // Zoom toward the first paper and its note so the details become readable.
    await move.glide(page.locator('.wb-item-stack').first(), 30)
    await page.keyboard.down('Control')
    for (let step = 0; step < 6; step += 1) {
      await page.mouse.wheel(0, -36)
      await page.waitForTimeout(90)
    }
    await page.keyboard.up('Control')
    await page.waitForTimeout(2200)
  },
}

const GRAPH_PAPERS = [
  ['att', 'Attention Is All You Need', 'f1', 10], ['bert', 'BERT', 'f1', 8], ['gpt3', 'GPT-3', 'f1', 8], ['vit', 'Vision Transformer', 'f1', 7],
  ['txl', 'Transformer-XL', 'f1', 5], ['flash', 'FlashAttention', 'f2', 7], ['long', 'Longformer', 'f2', 5], ['mamba', 'Mamba', 'f2', 7],
]
const GRAPH_CONCEPTS = [['sa', 'Self-Attention'], ['pre', 'Pre-training'], ['vis', 'Image patches'], ['lin', 'Linear-time modeling']]
const GRAPH_LINKS = [
  ['bert', 'att'], ['gpt3', 'att'], ['vit', 'att'], ['txl', 'att'], ['flash', 'att'], ['long', 'att'], ['mamba', 'att'],
  ['gpt3', 'bert'], ['long', 'txl'], ['mamba', 'flash'],
]
const GRAPH_CONCEPT_LINKS = [['att', 'sa'], ['bert', 'sa'], ['bert', 'pre'], ['gpt3', 'pre'], ['vit', 'vis'], ['vit', 'sa'], ['flash', 'sa'], ['long', 'lin'], ['mamba', 'lin']]

const graph = {
  data: locale => {
    const graphFolders = [
      { id: 'f1', name: pick(locale, '트랜스포머', 'Transformers'), color: '#3b82f6' },
      { id: 'f2', name: pick(locale, '효율화', 'Efficiency'), color: '#10b981' },
    ]
    const color = Object.fromEntries(graphFolders.map(folder => [folder.id, folder]))
    return {
      documents: GRAPH_PAPERS.map(([id, title, folder]) => ({ id, filename: `${id}.pdf`, total_pages: 12, folder_id: folder, metadata: { title }, translated_pages: [] })),
      folders: graphFolders,
      graph: {
        folders: graphFolders,
        nodes: [
          ...GRAPH_PAPERS.map(([id, label, folder, importance]) => ({
            id: `paper:${id}`, type: 'paper', doc_id: id, label, read: importance > 6, importance,
            folder_id: folder, folder_name: color[folder].name, folder_color: color[folder].color,
          })),
          ...GRAPH_CONCEPTS.map(([id, label]) => ({ id: `concept:${id}`, type: 'concept', label, kind: 'method' })),
        ],
        edges: [
          ...GRAPH_LINKS.map(([source, target], index) => ({ source: `paper:${source}`, target: `paper:${target}`, type: 'citation', ref_num: index + 1 })),
          ...GRAPH_CONCEPT_LINKS.map(([source, target]) => ({ source: `paper:${source}`, target: `concept:${target}`, type: 'has_concept' })),
        ],
        pending_docs: [], pending_tag_docs: [],
      },
    }
  },
  async routes(page, data) {
    await page.route('**/api/library/graph/search**', route => route.fulfill(json({ paper: ['paper:att'], concept: [], tag: [], note: [], figure: [] })))
    await page.route(/\/api\/library\/graph(\?.*)?$/, route => route.fulfill(json(data.graph)))
    await page.route('**/api/library/recommendations/cached', route => route.fulfill(json({ recommendations: [] })))
  },
  async prepare(page) {
    await collapseSidebar(page)
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await page.locator('#page-library.active').waitFor()
    await page.waitForTimeout(600)
  },
  async play(page, move) {
    await page.waitForTimeout(400)
    await move.click(page.locator('.sidebar-nav-item[data-page="graph"]'))
    await page.locator('.rg-physics-canvas').waitFor()
    await page.waitForTimeout(2600)
    const search = page.locator('#library-graph-search-input')
    await move.click(search)
    await search.pressSequentially('Attention', { delay: 70 })
    await move.click(page.locator('[data-rg-search-pick="paper:att"]'), { pause: 300 })
    await page.waitForTimeout(3000)
  },
}

const ATTENTION_CODE = `import math
import torch
import torch.nn.functional as F


def scaled_dot_product_attention(q, k, v, mask=None):
    """Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V  (Eq. 1)"""
    d_k = q.size(-1)
    scores = q @ k.transpose(-2, -1) / math.sqrt(d_k)
    if mask is not None:
        scores = scores.masked_fill(mask == 0, float('-inf'))
    weights = F.softmax(scores, dim=-1)
    return weights @ v, weights
`
const MULTI_HEAD_CODE = `import torch.nn as nn


class MultiHeadAttention(nn.Module):
    """MultiHead(Q, K, V) = Concat(head_1, ..., head_h) W^O"""

    def __init__(self, d_model=512, h=8):
        super().__init__()
        self.h, self.d_k = h, d_model // h
        self.w_q = nn.Linear(d_model, d_model)
        self.w_k = nn.Linear(d_model, d_model)
        self.w_v = nn.Linear(d_model, d_model)
        self.w_o = nn.Linear(d_model, d_model)

    def forward(self, q, k, v, mask=None):
        b = q.size(0)
        split = lambda x: x.view(b, -1, self.h, self.d_k).transpose(1, 2)
        q, k, v = split(self.w_q(q)), split(self.w_k(k)), split(self.w_v(v))
        out, _ = scaled_dot_product_attention(q, k, v, mask)
        return self.w_o(out.transpose(1, 2).reshape(b, -1, self.h * self.d_k))
`
const POSITIONAL_CODE = `import math
import torch


def positional_encoding(max_len, d_model):
    """PE(pos, 2i) = sin(pos / 10000^(2i/d_model)), PE(pos, 2i+1) = cos(...)"""
    position = torch.arange(max_len).unsqueeze(1)
    div = torch.exp(torch.arange(0, d_model, 2) * (-math.log(10000.0) / d_model))
    pe = torch.zeros(max_len, d_model)
    pe[:, 0::2] = torch.sin(position * div)
    pe[:, 1::2] = torch.cos(position * div)
    return pe
`
const FFN_CODE = `import torch.nn as nn


class PositionwiseFeedForward(nn.Module):
    """FFN(x) = max(0, xW_1 + b_1) W_2 + b_2  (Eq. 2)"""

    def __init__(self, d_model=512, d_ff=2048, dropout=0.1):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(d_model, d_ff), nn.ReLU(), nn.Dropout(dropout), nn.Linear(d_ff, d_model),
        )

    def forward(self, x):
        return self.net(x)
`

function paper2codeData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const summary = ([id, title, , pages]) => ({ id, title, filename: `${id.slice(4)}.pdf`, total_pages: pages, document_mode: 'research',
    document_type: 'research_paper', content_revision: 1, preferred_target_language: null, processing_policy: 'inherit' })
  const eligibility = id => ({ doc_id: id, content_revision: 1, status: 'ready', eligible: true, domain_category: 'cs',
    reason: k('알고리즘과 수식이 구체적인 컴퓨터 과학 논문입니다.', 'A computer science paper with concrete algorithms and equations.'),
    suggested_language: 'python', suggested_framework: 'PyTorch', prose_language: locale, detected_repos: [], error: null, updated_at: '2026-12-11T00:00:00Z' })
  const paperRow = (paper, done) => ({ ...summary(paper), doc_id: paper[0], created_at: '2026-12-01T00:00:00Z',
    has_project: done, project_status: done ? 'ready' : null, active_task_id: null, source_type: done ? 'ai_generated' : null, repo_url: null,
    language: 'python', framework: 'PyTorch', suggested_language: 'python', suggested_framework: 'PyTorch', eligibility_status: 'ready', eligible: true,
    domain_category: 'cs', detected_repos: [], concept_count: done ? 4 : 0, is_stale: false })
  const concept = (id, position, title, summaryText, section, page, equations, code, keyLines) => ({
    id, doc_id: 'doc_attention', position, title, summary: summaryText, paper_section: section, paper_page_num: page, paper_equations: equations,
    source_file_path: null, source_line_start: null, source_line_end: null, github_permalink: null, key_lines: keyLines,
    original_code: code, user_code: null, verification_status: 'verified', verification_notes: [], updated_at: '2026-12-11T00:00:00Z' })
  const project = {
    doc_id: 'doc_attention', content_revision: 1, status: 'ready', active_task_id: null, source_type: 'ai_generated', repo_url: null, repo_branch: null,
    repo_verified: false, repo_files: [], language: 'python', framework: 'PyTorch', prose_language: locale, provider: '', model: '', effort: null,
    overview_summary: k('Transformer의 핵심 구성 요소를 논문 수식과 1:1로 대응시켜 구현했습니다.', "Implements the Transformer's core building blocks, each mapped to the paper's equations."),
    verification_summary: {}, full_example_code: null, full_example_user_code: null, full_example_verification: null, full_example_language: null,
    error: null, created_at: '2026-12-11T00:00:00Z', updated_at: '2026-12-11T00:00:00Z',
  }
  const concepts = [
    concept('c1', 0, 'Scaled Dot-Product Attention', k('쿼리와 키의 내적을 √d_k로 나눠 소프트맥스 가중치를 만듭니다.', 'Scales query-key dot products by √d_k before the softmax.'), '3.2.1', 4, ['Eq. 1'], ATTENTION_CODE, [9, 12]),
    concept('c2', 1, 'Multi-Head Attention', k('h개의 헤드로 나눠 서로 다른 표현 공간에서 어텐션합니다.', 'Runs attention in h heads over different representation subspaces.'), '3.2.2', 5, [], MULTI_HEAD_CODE, [18, 19]),
    concept('c3', 2, 'Positional Encoding', k('사인·코사인 함수로 토큰 위치를 임베딩에 더합니다.', 'Adds sine and cosine position signals to the embeddings.'), '3.5', 6, [], POSITIONAL_CODE, [10, 11]),
    concept('c4', 3, 'Position-wise Feed-Forward', k('위치마다 같은 2층 MLP를 적용합니다.', 'Applies the same two-layer MLP at every position.'), '3.3', 5, ['Eq. 2'], FFN_CODE, [11]),
  ]
  const state = (done) => ({ doc_id: 'doc_attention', document: summary(PAPERS[0]), eligibility: eligibility('doc_attention'),
    project: done ? project : null, concepts: done ? concepts : [], comments: [], active_task: null, progress: null, is_stale: false })
  const stage = (stageName, step) => ({ type: 'stage', kind: 'paper2code_generate', stage: stageName, step, total_steps: 4, source_type: 'ai_generated' })
  return {
    documents, folders: folders(locale),
    papers: done => PAPERS.map(paper => paperRow(paper, done && paper[0] === 'doc_attention')),
    eligibility, state,
    streams: { '/api/paper2code/doc_attention/generate': [
      [150, stage('queued', 0)], [700, stage('discovering_repo', 1)], [1100, stage('extracting_concepts', 2)],
      [1300, stage('verifying', 3)], [1100, { type: 'complete', kind: 'paper2code_generate' }],
    ] },
  }
}

const paper2code = {
  data: paper2codeData,
  async routes(page, data) {
    let done = false
    await page.route('**/api/paper2code/papers', route => route.fulfill(json({ papers: data.papers(done) })))
    await page.route(/\/api\/paper2code\/[^/]+\/eligibility/, route => route.fulfill(json({ ...data.eligibility(route.request().url().split('/').at(-2)), has_project: done })))
    await page.route(/\/api\/paper2code\/doc_[a-z]+$/, route => route.fulfill(json(data.state(done))))
    // The generate stream is served in the page; its last event flips the server state to "ready".
    await page.exposeFunction('__demoStreamDone', () => { done = true })
  },
  async prepare(page) {
    await page.locator('[data-page="paper2code"]').click()
    await page.locator('.p2c-empty-paper-card').first().waitFor()
    await collapseSidebar(page)
    await page.waitForTimeout(600)
  },
  async play(page, move) {
    await page.waitForTimeout(500)
    await move.click(page.locator('.p2c-empty-paper-card').filter({ hasText: 'Attention Is All You Need' }))
    await move.click(page.locator('#p2c-pregen-start-btn'), { pause: 600 })
    await page.locator('.p2c-nav-item').nth(1).waitFor({ timeout: 15000 })
    await page.waitForTimeout(2200)
    await move.click(page.locator('.p2c-nav-item').nth(1))
    await page.waitForTimeout(2400)
  },
}

// Reader clips: the Attention paper with its first pages already translated into Korean. The source stays
// English in both locales, since an English translation of an English paper would show nothing.
// The papers sit at the library root so the clip can open one straight from its card.
const readerData = () => ({
  documents: documents.map(doc => ({ ...doc, folder_id: null, ...(doc.id === 'doc_attention' && { translated_pages: ATTENTION_PAGES }) })),
  folders: [],
})
async function readerRoutes(page) {
  await page.route(/\/api\/library\/doc_attention\/translation\/\d+/, route => {
    const pageNum = Number(new URL(route.request().url()).pathname.split('/').pop())
    return route.fulfill(json(attentionTranslation(pageNum)))
  })
  await page.route('**/api/conversations**', route => route.fulfill(json({ conversations: [] })))
  // Annotation sync accepts every change, so the reader never reports a sync delay.
  const stores = Object.fromEntries(['annotations', 'memos'].map(kind => [kind, { data: {}, updated_at: null, revision: 0, item_versions: {}, tombstones: {} }]))
  await page.route(/\/api\/library\/[^/]+\/(annotations|memos)$/, route => {
    const store = stores[new URL(route.request().url()).pathname.split('/').pop()]
    if (route.request().method() === 'GET') return route.fulfill(json(store))
    const results = (route.request().postDataJSON()?.mutations || []).map(mutation => {
      store.revision += 1
      for (const items of Object.values(store.data)) {
        const index = items.findIndex(item => item.id === mutation.item_id)
        if (index >= 0) items.splice(index, 1)
      }
      if (mutation.operation !== 'delete') (store.data[mutation.page_key] ||= []).push(mutation.item)
      store.item_versions[mutation.item_id] = store.revision
      return { mutation_id: mutation.mutation_id, item_id: mutation.item_id, applied: true, already_applied: false, conflict_copy: false, delete_conflict_preserved: false }
    })
    store.updated_at = new Date().toISOString()
    return route.fulfill(json({ ...store, results }))
  })
}
const readerFrame = page => page.locator('.workspace-document-frame:not([hidden])')
const reader = page => page.frameLocator('.workspace-document-frame:not([hidden])')
async function openAttention(page) {
  await page.evaluate(() => { location.hash = '#viewer?id=doc_attention' })
  await reader(page).locator('.trans-sentence[data-page="1"]').first().waitFor({ timeout: 20000 })
}

// Page coordinates of where `from` starts and `to` ends in the reader's PDF text layer, for a drag selection.
async function textSpan(page, from, to) {
  const frame = await (await readerFrame(page).elementHandle()).contentFrame()
  const box = await readerFrame(page).boundingBox()
  const points = await frame.evaluate(([from, to]) => {
    const nodes = []
    for (const layer of document.querySelectorAll('.textLayer')) {
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) nodes.push(walker.currentNode)
    }
    const rect = (needle, atEnd) => {
      const node = nodes.find(text => text.data.includes(needle))
      const index = node.data.indexOf(needle) + (atEnd ? needle.length - 1 : 0)
      const range = document.createRange()
      range.setStart(node, index)
      range.setEnd(node, index + 1)
      const { left, right, top, bottom } = range.getBoundingClientRect()
      return { x: atEnd ? right - 1 : left + 1, y: (top + bottom) / 2 }
    }
    return { start: rect(from, false), end: rect(to, true), width: innerWidth }
  }, [from, to])
  const scale = box.width / points.width
  const at = point => ({ x: box.x + point.x * scale, y: box.y + point.y * scale })
  return { start: at(points.start), end: at(points.end) }
}
// A wrapped sentence's bounding-box centre can fall between its lines; aim at the start of its last line.
async function glideToSentence(page, target) {
  const box = await target.boundingBox()
  await page.mouse.move(box.x + Math.min(24, box.width / 2), box.y + box.height - 10, { steps: 26 })
}
async function dragSelect(page, from, to) {
  const { start, end } = await textSpan(page, from, to)
  await page.mouse.move(start.x, start.y, { steps: 24 })
  await page.waitForTimeout(250)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps: 36 })
  await page.mouse.up()
  await page.waitForTimeout(500)
}

const viewer = {
  data: readerData,
  routes: readerRoutes,
  async prepare(page) {
    await collapseSidebar(page)
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await page.locator('#page-library.active').waitFor()
    await page.waitForTimeout(600)
  },
  async play(page, move) {
    await page.waitForTimeout(400)
    await move.click(page.locator('.doc-card[data-id="doc_attention"] .doc-open-btn'))
    const view = reader(page)
    await view.locator('.trans-sentence[data-page="1"]').first().waitFor({ timeout: 20000 })
    await page.waitForTimeout(1800)
    // Hover abstract sentences in the translation, then in the PDF: both sides light up together.
    for (const index of [3, 5, 7]) {
      await glideToSentence(page, view.locator(`.trans-sentence[data-page="1"][data-sentence-idx="${index}"]`).first())
      await page.waitForTimeout(1200)
    }
    await move.glide(view.locator('.textLayer span', { hasText: 'Experiments on two machine' }).first(), 30)
    await page.waitForTimeout(1400)
    // Scroll one page down and point at a sentence of the introduction; this frame becomes the poster.
    for (let step = 0; step < 7; step += 1) {
      await page.mouse.wheel(0, 110)
      await page.waitForTimeout(70)
    }
    await page.waitForTimeout(900)
    await glideToSentence(page, view.locator('.trans-sentence[data-page="2"][data-sentence-idx="3"]').first())
    await page.waitForTimeout(2200)
  },
}

function chatData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const question = k('스케일드 닷프로덕트 어텐션에서 왜 √d_k로 나누나요?', 'Why does scaled dot-product attention divide by √d_k?')
  const quote = 'We suspect that for large values of dk, the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients.'
  const answer = k(
    `쿼리와 키의 내적을 √d_k로 나눠 소프트맥스에 들어가는 값의 크기를 줄이기 위해서입니다 [p.4].\n\n- d_k가 크면 내적의 분산이 d_k만큼 커져 소프트맥스가 한 키에 거의 모든 가중치를 몰아줍니다.\n- 그 구간에서는 기울기가 매우 작아져 학습이 느려집니다.\n- √d_k로 나누면 분산이 1로 돌아와 기울기가 유지됩니다.\n\n> ${quote}`,
    `To keep the values that reach the softmax small: the dot products of queries and keys are divided by √d_k [p.4].\n\n- With large d_k the variance of a dot product grows to d_k, so the softmax puts almost all weight on one key.\n- In that regime the gradients become extremely small and training slows down.\n- Dividing by √d_k brings the variance back to 1 and keeps the gradients usable.\n\n> ${quote}`,
  )
  const deltas = answer.match(/[\s\S]{1,14}/g).map(delta => [45, { delta }, 'answer'])
  return {
    ...readerData(locale), question,
    streams: { '/api/chat/stream': [
      [300, { id: 'c1', kind: 'document', target: 'doc_attention', target_label: 'Attention Is All You Need', title: question, legacy: 0, created_at: '2026-12-11T00:00:00Z' }, 'conversation'],
      [200, { mode: 'viewer', page_num: 1 }, 'context'],
      [500, { delta: '' }, 'answer'],
      ...deltas,
      [100, { items: [{ evidence_id: 'ev_1', page_num: 4, quote, occurrence: 1 }] }, 'evidence'],
      [100, { status: 'verified_structure', risks: [] }, 'verification'],
      [100, { suggested_questions: [] }, 'done'],
    ] },
  }
}

const chat = {
  data: chatData,
  routes: readerRoutes,
  async prepare(page) {
    await collapseSidebar(page)
    await openAttention(page)
    await page.waitForTimeout(1500)
  },
  async play(page, move, data) {
    await page.waitForTimeout(400)
    await move.click(page.locator('#ai-panel-toggle'))
    const input = page.locator('#ai-panel-input')
    await move.click(input, { pause: 400 })
    await input.pressSequentially(data.question, { delay: 55 })
    await page.waitForTimeout(400)
    await input.press('Enter')
    await page.locator('#ai-panel-messages .chat-message.assistant:not(.temp-typing) blockquote').waitFor({ timeout: 20000 })
    await page.waitForTimeout(1600)
    // The citation jumps the paper to the passage the answer relies on.
    await move.click(page.locator('#ai-panel-messages .chat-page-citation').first(), { pause: 400 })
    const located = reader(page).locator('.sentence-located-box').first()
    await located.waitFor({ state: 'attached', timeout: 15000 })
    // Rest the pointer in the panel: over the citation its tooltip covers the question, over the
    // paper the sentence quick actions cover the text.
    await page.waitForTimeout(1200)
    await page.mouse.move(1000, 548, { steps: 24 })
    await page.waitForTimeout(2200)
  },
}

const annotate = {
  data: locale => ({ ...readerData(locale), memo: pick(locale, '핵심 주장: 순환과 합성곱 없이 어텐션만 사용', 'Core claim: attention only, no recurrence or convolution') }),
  routes: readerRoutes,
  async prepare(page) {
    await collapseSidebar(page)
    await openAttention(page)
    await page.waitForTimeout(1500)
  },
  async play(page, move, data) {
    const view = reader(page)
    await page.waitForTimeout(400)
    await dragSelect(page, 'We propose a new simple', 'entirely.')
    await move.click(view.locator('#selection-menu .highlight-btn'), { pause: 400 })
    await page.waitForTimeout(1000)
    // The memo goes on a sentence well below the highlight, so the pointer never crosses the highlight on its way.
    await dragSelect(page, 'We show that the Transformer', 'limited training data.')
    await move.click(view.locator('#selection-menu .memo-btn'), { pause: 400 })
    const editor = view.locator('.floating-memo textarea').last()
    await editor.waitFor()
    await editor.pressSequentially(data.memo, { delay: 50 })
    await page.waitForTimeout(400)
    await editor.press('Control+Enter')
    await page.waitForTimeout(900)
    // Fold the memo to its chip so the notes panel does not cover it.
    await move.click(view.locator('.floating-memo .collapse-btn').last(), { pause: 300 })
    await page.waitForTimeout(700)
    await move.click(view.locator('#chat-toggle-btn'))
    await move.click(view.locator('#document-tool-notes'), { pause: 400 })
    await page.waitForTimeout(800)
    await page.mouse.move(930, 420, { steps: 24 })
    await page.waitForTimeout(2200)
  },
}

export const scenes = { viewer, chat, annotate, whiteboard, graph, paper2code }
// The in-app update tour uses these; --site records every scene.
export const ONBOARDING_SCENES = ['whiteboard', 'graph', 'paper2code', 'chat']
