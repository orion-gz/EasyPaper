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
    await page.waitForTimeout(1200)
    const scroll = async steps => {
      for (let step = 0; step < steps; step += 1) {
        await page.mouse.wheel(0, 55)
        await page.waitForTimeout(40)
      }
    }
    // Lift the abstract above the floating toolbar, which would cover its translation.
    await scroll(4)
    await page.waitForTimeout(700)
    // Hover abstract sentences in the translation, then in the PDF: both sides light up together.
    for (const index of [3, 5, 7]) {
      await glideToSentence(page, view.locator(`.trans-sentence[data-page="1"][data-sentence-idx="${index}"]`).first())
      await page.waitForTimeout(1200)
    }
    await move.glide(view.locator('.textLayer span', { hasText: 'Experiments on two machine' }).first(), 30)
    await page.waitForTimeout(1400)
    // Scroll one page down and point at a sentence of the introduction; this frame becomes the poster.
    await scroll(10)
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
    // Lift the abstract, so the memo opens above the toolbar and the window's edge. Over the PDF, since the
    // translation scrolls by itself.
    await page.mouse.move(300, 420)
    await page.mouse.wheel(0, 220)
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
    // The paper grows when the panel opens: scroll the highlight and the memo back into view, from the margin beside the text.
    await page.mouse.move(712, 330, { steps: 24 })
    for (let step = 0; step < 10; step += 1) {
      await page.mouse.wheel(0, 22)
      await page.waitForTimeout(50)
    }
    await page.waitForTimeout(400)
    await page.mouse.move(930, 420, { steps: 24 })
    await page.waitForTimeout(2200)
  },
}

// Figure, table and equation explanation clip. The hover preview asks the server once per target, so the answer is
// held back a moment to show the loading state.
const explanationData = locale => ({ ...readerData(locale), explanations: {
  'Figure 1': pick(locale,
    'Transformer 전체 구조입니다.\n\n- **왼쪽(인코더):** 멀티헤드 어텐션과 피드포워드 층을 N번 쌓습니다.\n- **오른쪽(디코더):** 마스크 어텐션으로 뒤 단어를 가리고, 인코더 출력을 함께 참조합니다.\n- 모든 층에 잔차 연결과 정규화가 붙습니다.',
    'The overall Transformer architecture.\n\n- **Left (encoder):** N stacked layers of multi-head attention and feed-forward.\n- **Right (decoder):** masked attention hides later words and also attends to the encoder output.\n- Every sub-layer has a residual connection and normalization.'),
  'Table 1': pick(locale,
    '층 종류별 계산량 비교입니다.\n\n- **셀프 어텐션:** 순차 연산이 O(1)이라 병렬 처리가 쉽습니다.\n- **순환(RNN):** 단어를 하나씩 처리해 O(n)번 걸립니다.',
    'Cost per layer type.\n\n- **Self-attention:** O(1) sequential steps, so it runs in parallel.\n- **Recurrent:** one word at a time, so O(n) steps.'),
  Equation: pick(locale,
    '스케일드 닷프로덕트 어텐션의 정의입니다.\n\n- **QKᵀ:** 쿼리와 키가 얼마나 관련 있는지 내적으로 구합니다.\n- **√d_k:** 값이 커져 소프트맥스 기울기가 사라지지 않도록 나눕니다.\n- **V:** 구한 가중치로 값을 가중 평균합니다.',
    'The definition of scaled dot-product attention.\n\n- **QKᵀ:** dot products score how relevant each key is to a query.\n- **√d_k:** scaling keeps the softmax out of its small-gradient region.\n- **V:** the resulting weights average the values.'),
} })
async function explanationRoutes(page, data) {
  await readerRoutes(page)
  await page.route('**/api/library/doc_attention/images?**', route => route.fulfill(json({ start: 1, end: 15, images: [
    { page: 3, label: 'Figure 1', left: 30, top: 8, width: 40, height: 45, caption: 'Figure 1: The Transformer - model architecture.' },
    { page: 6, label: 'Table 1', left: 17, top: 8, width: 66, height: 18, caption: 'Table 1: Maximum path lengths, per-layer complexity and minimum number of sequential operations for different layer types.' },
  ] })))
  await page.route('**/api/library/doc_attention/figures/explanation*', async route => {
    if (route.request().method() === 'GET') return route.fulfill(json({ status: 'not_analyzed' }))
    const { label } = route.request().postDataJSON()
    await new Promise(done => setTimeout(done, 1300))
    return route.fulfill(json({ status: 'complete', label, explanation: data.explanations[label] || data.explanations.Equation }))
  })
}
// Text layers render only near the viewport, so bring the page in before waiting for its overlay.
async function showPage(page, number) {
  const frame = await (await readerFrame(page).elementHandle()).contentFrame()
  await frame.locator(`.pdf-page-wrapper[data-page="${number}"]`).evaluate(element => element.scrollIntoView({ block: 'start' }))
  await frame.locator(`.pdf-page-wrapper[data-page="${number}"] .textLayer span`).first().waitFor({ state: 'attached', timeout: 20000 })
}

const referenceMarker = (page, number, label) => reader(page).locator(`.pdf-page-wrapper[data-page="${number}"] .figure-ref-marker-box[aria-label*="${label}"]`).first()
const equationRegion = page => reader(page).locator('.pdf-page-wrapper[data-page="4"] .pdf-equation-region').first()
async function bringIntoView(page, number, target, block) {
  await showPage(page, number)
  await target.waitFor({ state: 'attached', timeout: 20000 })
  await target.evaluate((element, block) => element.scrollIntoView({ block }), block)
}
// Waits for the answer, then keeps the pointer on the preview (it closes otherwise) and scrolls down to the answer.
async function readExplanation(page, move, hold) {
  await reader(page).locator('.figure-preview-ai-body li').first().waitFor({ timeout: 15000 })
  const items = reader(page).locator('.figure-preview-tooltip-items')
  await move.glide(items)
  await page.waitForTimeout(500)
  await items.evaluate(element => element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' }))
  await page.waitForTimeout(hold)
}

const explain = {
  data: explanationData,
  routes: explanationRoutes,
  async prepare(page) {
    await page.evaluate(() => {
      localStorage.setItem('easypaper_figure_auto_explain_research', 'true')
      localStorage.setItem('easypaper_figure_overlay_trigger_research', 'hover')
      // A narrow preview keeps the figure readable without filling the window.
      localStorage.setItem('easypaper_figure_preview_size', JSON.stringify({ w: 340 }))
    })
    await page.reload()
    await page.locator('#page-dashboard.active').waitFor()
    await collapseSidebar(page)
    await openAttention(page)
    await bringIntoView(page, 3, referenceMarker(page, 3, 'Figure 1'), 'end')
    await page.waitForTimeout(1500)
  },
  async play(page, move) {
    const close = () => move.click(reader(page).locator('.figure-preview-close'), { pause: 200, steps: 16 })
    await page.waitForTimeout(500)
    await move.glide(referenceMarker(page, 3, 'Figure 1'))
    await readExplanation(page, move, 2600)
    await close()
    await bringIntoView(page, 6, referenceMarker(page, 6, 'Table 1'), 'center')
    await page.waitForTimeout(900)
    await move.glide(referenceMarker(page, 6, 'Table 1'))
    await readExplanation(page, move, 2400)
    await close()
    const region = equationRegion(page)
    await bringIntoView(page, 4, region, 'center')
    await page.waitForTimeout(900)
    await move.glide(region)
    await page.waitForTimeout(700)
    // The region ignores pointer events; the viewer finds it from the click position.
    await page.mouse.down()
    await page.mouse.up()
    await readExplanation(page, move, 3400)
  },
}

// An AI answer that draws the paper's structure as a clickable diagram and its formula as a live plot (A2UI).
// Surfaces use the same JSON the server compiles; partial ones first, like the live stream.
function widgetsData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const question = k('인코더 구조를 그림으로 보여주고, √d_k의 효과도 알려줘', 'Draw the encoder, and show what √d_k does')
  const at = page_num => ({ doc_id: 'doc_attention', page_num })
  const nodes = [
    { id: 'in', label: k('입력 임베딩', 'Input embedding'), shape: '[L, 512]', kind: 'input', detail: k('토큰을 512차원 벡터로 바꾸고 위치 인코딩을 더합니다.', 'Maps tokens to 512-dimensional vectors and adds positional encoding.'), ...at(5) },
    { id: 'attn', label: k('멀티헤드 어텐션', 'Multi-head attention'), shape: '[L, 512]', kind: 'attention', badge: 'h=8', detail: k('8개 헤드가 문장 안의 단어 관계를 서로 다른 관점에서 동시에 봅니다.', 'Eight heads look at the relations between words from different angles at once.'), ...at(4) },
    { id: 'ffn', label: k('피드포워드', 'Feed-forward'), shape: '[L, 512]', kind: 'module', badge: '2048', detail: k('위치마다 같은 2층 신경망을 적용합니다.', 'Applies the same two-layer network at every position.'), ...at(5) },
    { id: 'out', label: k('인코더 출력', 'Encoder output'), shape: '[L, 512]', kind: 'output', ...at(3) },
  ]
  const edges = [
    { from: 'in', to: 'attn', label: 'Q, K, V' }, { from: 'attn', to: 'ffn' }, { from: 'ffn', to: 'out', label: '×6' },
    { from: 'in', to: 'ffn', label: k('잔차 연결', 'Residual'), style: 'dashed' },
  ]
  const diagram = { id: 'arch', type: 'ArchitectureDiagram', title: k('Transformer 인코더', 'Transformer encoder'), direction: 'TB', nodes, edges }
  const formula = {
    id: 'formula', type: 'FormulaExplorer', title: k('√d_k로 나누는 효과', 'What dividing by √d_k does'),
    latex: '\\mathrm{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V',
    params: [{ name: 'dk', label: 'd_k', min: 1, max: 64, step: 1, defaultValue: 4 }],
    curves: [
      { label: k('나누지 않음', 'Unscaled'), expr: '1 / (1 + exp(-x * sqrt(dk)))', color: 'warning', dashed: true },
      { label: k('√d_k로 나눔', 'Scaled by √d_k'), expr: '1 / (1 + exp(-x))', color: 'accent' },
    ],
    xRange: [-4, 4], xLabel: k('유사도', 'Similarity'), yLabel: k('가중치', 'Weight'), ...at(4),
  }
  const surface = components => ({ version: '1.0', surfaceId: 'msg_demo', catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json', rootId: 'root', dataModel: {},
    components: [{ id: 'root', type: 'Column', gap: 'sm', children: components.map(item => item.id) }, ...components] })
  const answer = k('인코더는 어텐션과 피드포워드 층을 6번 쌓은 구조입니다 [p.3]. 블록을 누르면 역할을 볼 수 있습니다.', 'The encoder stacks attention and feed-forward layers six times [p.3]. Select a block to see what it does.')
  return {
    ...readerData(locale), question,
    streams: { '/api/chat/stream': [
      [300, { id: 'c1', kind: 'document', target: 'doc_attention', target_label: 'Attention Is All You Need', title: question, legacy: 0, created_at: '2026-12-11T00:00:00Z' }, 'conversation'],
      [200, { mode: 'viewer', page_num: 1, a2ui_enabled: true, sandbox_visual_allowed: true }, 'context'],
      ...answer.match(/[\s\S]{1,10}/g).map(delta => [45, { delta }, 'answer']),
      [200, { state: 'building' }, 'a2ui_status'],
      [900, surface([diagram]), 'a2ui_patch'],
      [500, surface([diagram, formula]), 'a2ui'],
      [100, { items: [] }, 'evidence'],
      [100, { status: 'verified_structure', risks: [] }, 'verification'],
      [100, { suggested_questions: [] }, 'done'],
    ] },
  }
}

const a2ui = {
  data: widgetsData,
  routes: readerRoutes,
  async prepare(page) {
    // A wider panel keeps the diagram labels readable at the dialog's size.
    await page.evaluate(() => localStorage.setItem('easypaper_ai_panel_width', '560'))
    await page.reload()
    await page.locator('#page-dashboard.active').waitFor()
    await collapseSidebar(page)
    await openAttention(page)
    await page.locator('#ai-panel-toggle').click()
    await page.locator('#ai-panel-input').waitFor()
    await page.waitForTimeout(1500)
  },
  async play(page, move, data) {
    const input = page.locator('#ai-panel-input')
    await move.click(input, { pause: 300 })
    await input.pressSequentially(data.question, { delay: 45 })
    await page.waitForTimeout(300)
    await input.press('Enter')
    const surface = page.locator('#ai-panel-messages .a2ui-surface').last()
    await surface.locator('.a2ui-formula-slider input').waitFor({ state: 'attached', timeout: 20000 })
    const reveal = (locator, block) => locator.evaluate((element, block) => element.scrollIntoView({ block, behavior: 'smooth' }), block)
    const nodes = surface.locator('.a2ui-arch-node')
    await reveal(nodes.nth(1), 'center')
    await page.waitForTimeout(1200)
    await move.click(nodes.nth(1), { pause: 250 })
    await reveal(surface.locator('.a2ui-arch-detail-body'), 'end')
    await page.waitForTimeout(1900)
    await move.click(nodes.nth(2), { pause: 250 })
    await page.waitForTimeout(1600)
    const slider = surface.locator('.a2ui-formula-slider input')
    await reveal(surface.locator('[data-a2ui-id="formula"]'), 'end')
    await page.waitForTimeout(1200)
    const box = await slider.boundingBox()
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width * 0.05 + 4, y, { steps: 24 })
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.8, y, { steps: 70 })
    await page.mouse.up()
    await page.waitForTimeout(2600)
  },
}

// The Attention paper's bibliography (pp.10-12) and an AI ranking of its ten most related references.
const ATTENTION_REFERENCES = {
  1: 'Jimmy Lei Ba, Jamie Ryan Kiros, and Geoffrey E Hinton. Layer normalization. arXiv preprint arXiv:1607.06450, 2016.',
  2: 'Dzmitry Bahdanau, Kyunghyun Cho, and Yoshua Bengio. Neural machine translation by jointly learning to align and translate. CoRR, abs/1409.0473, 2014.',
  5: 'Kyunghyun Cho, Bart van Merrienboer, Caglar Gulcehre, Fethi Bougares, Holger Schwenk, and Yoshua Bengio. Learning phrase representations using rnn encoder-decoder for statistical machine translation. CoRR, abs/1406.1078, 2014.',
  7: 'Junyoung Chung, Çaglar Gülçehre, Kyunghyun Cho, and Yoshua Bengio. Empirical evaluation of gated recurrent neural networks on sequence modeling. CoRR, abs/1412.3555, 2014.',
  9: 'Jonas Gehring, Michael Auli, David Grangier, Denis Yarats, and Yann N. Dauphin. Convolutional sequence to sequence learning. arXiv preprint arXiv:1705.03122v2, 2017.',
  11: 'Kaiming He, Xiangyu Zhang, Shaoqing Ren, and Jian Sun. Deep residual learning for image recognition. In Proceedings of the IEEE Conference on Computer Vision and Pattern Recognition, pages 770–778, 2016.',
  13: 'Sepp Hochreiter and Jürgen Schmidhuber. Long short-term memory. Neural computation, 9(8):1735–1780, 1997.',
  15: 'Rafal Jozefowicz, Oriol Vinyals, Mike Schuster, Noam Shazeer, and Yonghui Wu. Exploring the limits of language modeling. arXiv preprint arXiv:1602.02410, 2016.',
  16: 'Łukasz Kaiser and Samy Bengio. Can active memory replace attention? In Advances in Neural Information Processing Systems, (NIPS), 2016.',
  18: 'Nal Kalchbrenner, Lasse Espeholt, Karen Simonyan, Aaron van den Oord, Alex Graves, and Koray Kavukcuoglu. Neural machine translation in linear time. arXiv preprint arXiv:1610.10099v2, 2017.',
  19: 'Yoon Kim, Carl Denton, Luong Hoang, and Alexander M. Rush. Structured attention networks. In International Conference on Learning Representations, 2017.',
  21: 'Oleksii Kuchaiev and Boris Ginsburg. Factorization tricks for LSTM networks. arXiv preprint arXiv:1703.10722, 2017.',
  24: 'Minh-Thang Luong, Hieu Pham, and Christopher D Manning. Effective approaches to attention-based neural machine translation. arXiv preprint arXiv:1508.04025, 2015.',
  27: 'Ankur Parikh, Oscar Täckström, Dipanjan Das, and Jakob Uszkoreit. A decomposable attention model. In Empirical Methods in Natural Language Processing, 2016.',
  32: 'Noam Shazeer, Azalia Mirhoseini, Krzysztof Maziarz, Andy Davis, Quoc Le, Geoffrey Hinton, and Jeff Dean. Outrageously large neural networks: The sparsely-gated mixture-of-experts layer. arXiv preprint arXiv:1701.06538, 2017.',
  35: 'Ilya Sutskever, Oriol Vinyals, and Quoc VV Le. Sequence to sequence learning with neural networks. In Advances in Neural Information Processing Systems, pages 3104–3112, 2014.',
  38: 'Yonghui Wu, Mike Schuster, Zhifeng Chen, Quoc V Le, Mohammad Norouzi, et al. Google\'s neural machine translation system: Bridging the gap between human and machine translation. arXiv preprint arXiv:1609.08144, 2016.',
}
function rankingData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const rows = [
    [2, 'extends', [2, 4, 5], k('원문과 번역을 어텐션으로 정렬하는 방법을 처음 제시했습니다. 이 논문은 순환 없이 어텐션만 남겨 확장합니다.', 'Introduced attention to align source and target words; this paper keeps the attention and drops the recurrence.'), ['additive attention', 'encoder-decoder']],
    [9, 'contrasts', [2, 5, 6], k('합성곱으로 병렬화한 번역 모델로, 거리에 따라 연산이 늘어나는 점을 대조합니다.', 'Parallel translation with convolutions; the paper contrasts how its cost grows with distance.'), ['ConvS2S', k('병렬화', 'parallelism')]],
    [18, 'baseline', [2, 7, 8], k('번역 품질과 학습 비용을 비교하는 기준 모델입니다.', 'A baseline for translation quality and training cost.'), ['ByteNet', 'BLEU']],
    [24, 'uses', [2], k('점곱 어텐션을 가져와 √d_k로 나누는 형태로 바꿉니다.', 'Its dot-product attention is reused, scaled by √d_k.'), ['dot-product attention']],
    [16, 'background', [2], k('합성곱으로 병렬 계산하는 이전 연구로 소개합니다.', 'Cited as earlier work that computes in parallel with convolutions.'), ['Extended Neural GPU']],
    [35, 'background', [2], k('인코더-디코더 번역의 출발점이 된 순환 모델입니다.', 'The recurrent model that started encoder-decoder translation.'), ['seq2seq']],
    [13, 'contrasts', [2], k('순차 계산 때문에 병렬화가 어려운 대표 모델로 대조합니다.', 'Contrasted as the sequential model that resists parallel training.'), ['LSTM']],
    [11, 'uses', [3], k('각 층의 잔차 연결을 그대로 씁니다.', 'Every sub-layer uses its residual connection.'), [k('잔차 연결', 'residual connection')]],
    [1, 'uses', [3], k('잔차 연결 뒤의 층 정규화에 씁니다.', 'Applied as the normalization after each residual connection.'), ['layer normalization']],
    [32, 'baseline', [2, 8], k('조건부 계산으로 효율을 높인 비교 모델입니다.', 'A baseline that gains efficiency through conditional computation.'), ['mixture-of-experts']],
  ]
  const items = Object.fromEntries(rows.map(([key, relation, pages, reason, concepts], index) => [key, {
    score: 96 - index * 4, rank: index + 1, relation, reason, concepts, pages, entry_page: key < 5 ? 10 : key < 25 ? 11 : 12,
    text: ATTENTION_REFERENCES[key], target_lang: locale,
  }]))
  return {
    ...readerData(locale),
    ranking: { status: 'complete', target_lang: locale, analyzed_at: '2026-12-20T00:00:00Z', top: rows.map(([key]) => String(key)), items },
  }
}

const related = {
  data: rankingData,
  async routes(page, data) {
    await readerRoutes(page)
    await page.route('**/api/library/doc_attention/references', route => route.fulfill(json({ references: ATTENTION_REFERENCES, style: 'bracket', start_page: 10 })))
    // Ranking is not automatic by default: the paper has none until the tab's button asks for it.
    let ranked = false
    await page.route('**/api/library/doc_attention/reference-ranking*', async route => {
      if (route.request().method() === 'POST') {
        await new Promise(done => setTimeout(done, 1800))
        ranked = true
      }
      return route.fulfill(json(ranked ? data.ranking : { status: 'not_analyzed' }))
    })
  },
  async prepare(page) {
    await page.evaluate(() => localStorage.setItem('easypaper_figure_overlay_trigger_research', 'hover'))
    await page.reload()
    await page.locator('#page-dashboard.active').waitFor()
    await collapseSidebar(page)
    await openAttention(page)
    await showPage(page, 2)
    await reader(page).locator('.pdf-page-wrapper[data-page="2"] .citation-marker-box').first().waitFor({ state: 'attached', timeout: 20000 })
    await page.waitForTimeout(1200)
  },
  async play(page, move) {
    const view = reader(page)
    await page.waitForTimeout(500)
    // The sidebar tab lists the ten references the paper relies on most.
    await move.click(view.locator('#outline-toggle-btn'))
    await move.click(view.locator('[data-navigation="references"]'), { pause: 400 })
    await page.waitForTimeout(700)
    await move.click(view.locator('#related-references-panel .related-references-header-actions button').first(), { pause: 400 })
    const rows = view.locator('#related-references-panel .related-reference')
    await rows.first().waitFor({ timeout: 15000 })
    await page.waitForTimeout(1800)
    await move.glide(rows.first(), 30)
    await page.waitForTimeout(1000)
    await rows.nth(1).evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'smooth' }))
    await page.waitForTimeout(900)
    // A page button scrolls to where the reference is cited and flashes the citation.
    await move.click(rows.nth(1).locator('.related-reference-page').nth(1), { pause: 400 })
    await page.waitForTimeout(1800)
    // Related works are highlighted in the text, and their preview says why each one is cited.
    // Come in from the empty margin on its right: crossing [38] on the way would open that preview instead.
    const box = await view.locator('.pdf-page-wrapper[data-page="5"] .is-top-reference[data-ref-num="9"]').first().boundingBox()
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + 70, y + 40, { steps: 26 })
    await page.mouse.move(box.x + 70, y, { steps: 8 })
    await page.mouse.move(box.x + box.width / 2, y, { steps: 12 })
    await page.waitForTimeout(3800)
  },
}

// Citation clip: the library's papers with their bibliography, copied for Overleaf and exported for Obsidian.
const BIBLIOGRAPHY = {
  doc_attention: { citekey: 'vaswani2017attention', entry_type: 'inproceedings', title: 'Attention Is All You Need', year: 2017, venue: 'NeurIPS',
    authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones', 'Aidan N. Gomez', 'Łukasz Kaiser', 'Illia Polosukhin'],
    doi: '10.48550/arXiv.1706.03762', arxiv_id: '1706.03762', citation_count: 182000 },
  doc_flash: { citekey: 'dao2022flashattention', entry_type: 'inproceedings', title: PAPERS[1][1], year: 2022, venue: 'NeurIPS',
    authors: ['Tri Dao', 'Daniel Y. Fu', 'Stefano Ermon', 'Atri Rudra', 'Christopher Ré'], doi: '10.48550/arXiv.2205.14135', arxiv_id: '2205.14135', citation_count: 3100 },
  doc_mamba: { citekey: 'gu2023mamba', entry_type: 'article', title: PAPERS[2][1], year: 2023, venue: 'arXiv',
    authors: ['Albert Gu', 'Tri Dao'], doi: '10.48550/arXiv.2312.00752', arxiv_id: '2312.00752', citation_count: 2600 },
}
const bibtex = ({ citekey, entry_type, title, authors, year, venue }) =>
  `@${entry_type}{${citekey},\n  title = {{${title}}},\n  author = {${authors.join(' and ')}},\n  year = {${year}},\n  ${entry_type === 'article' ? 'journal' : 'booktitle'} = {${venue}}\n}`

const cite = {
  data: () => ({ documents: documents.map((doc, index) => ({ ...doc, folder_id: null, created_at: `2026-12-${18 + index}T09:00:00Z`, metadata: { ...doc.metadata, bibliography: { ...BIBLIOGRAPHY[doc.id], citekey_locked: false } } })), folders: [] }),
  async routes(page) {
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await page.route(/\/api\/library\/doc_[a-z]+\/bibliography/, route => route.fulfill(json(BIBLIOGRAPHY[route.request().url().split('/').at(-2)])))
    await page.route(/\/api\/library\/doc_[a-z]+\/citation/, route => {
      const bib = BIBLIOGRAPHY[new URL(route.request().url()).pathname.split('/').at(-2)]
      return route.fulfill({ contentType: 'application/x-bibtex; charset=utf-8', headers: { 'Content-Disposition': `attachment; filename="${bib.citekey}.bib"` }, body: bibtex(bib) })
    })
    await page.route('**/api/library/export-citations', route => route.fulfill({ contentType: 'text/plain; charset=utf-8',
      headers: { 'Content-Disposition': 'attachment; filename="selected.bib"' }, body: Object.values(BIBLIOGRAPHY).map(bibtex).join('\n\n') }))
    await page.route('**/api/library/export-obsidian', route => route.fulfill({ contentType: 'application/zip',
      headers: { 'Content-Disposition': 'attachment; filename="easypaper-obsidian-vault.zip"' }, body: Buffer.from(`PK\x05\x06${'\x00'.repeat(18)}`) }))
  },
  async prepare(page) {
    await collapseSidebar(page)
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await page.locator('#page-library.active').waitFor()
    await page.waitForTimeout(600)
  },
  async play(page, move) {
    await page.waitForTimeout(400)
    // The detail panel shows the citation key and venue, and copies \cite{} for Overleaf.
    await move.click(page.locator('.doc-card[data-id="doc_attention"] .doc-card-title'))
    await page.locator('#lib-detail-qi-citekey').filter({ hasText: 'vaswani2017attention' }).waitFor()
    await page.waitForTimeout(1600)
    await move.click(page.locator('#lib-detail-citation-bar .overleaf-copy-cite-btn'), { pause: 400 })
    await page.waitForTimeout(1600)
    await move.click(page.locator('#lib-detail-close-btn'), { pause: 200 })
    await page.waitForTimeout(500)
    // Several papers at once: one \cite{a,b,c} and a vault for Obsidian.
    for (const id of ['doc_attention', 'doc_flash', 'doc_mamba']) {
      await move.click(page.locator(`.doc-card[data-id="${id}"] .doc-card-check-btn`), { pause: 150, steps: 18 })
    }
    await page.waitForTimeout(500)
    await move.click(page.locator('#lib-select-cite-btn'), { pause: 400 })
    await page.waitForTimeout(1600)
    await move.click(page.locator('#lib-select-export-citations-btn'), { pause: 300 })
    await page.waitForTimeout(900)
    await move.click(page.locator('#lib-select-export-menu [data-obsidian-vault="selected"]'), { pause: 400 })
    await page.locator('#obsidian-export-modal').waitFor()
    await page.waitForTimeout(1400)
    await move.click(page.locator('#obsidian-export-submit'), { pause: 500 })
    await page.waitForTimeout(2200)
  },
}

// Zotero clip: Settings → Integrations, a sync, and the two conflicts it found resolved side by side.
function zoteroData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const connection = {
    configured: true, user_id: '8414032', library_type: 'user', group_ids: [], allow_group_folder_push: false, enabled: true,
    auto_sync_interval_min: 15, remote_delete_policy: 'trash', local_delete_policy: 'unlink_only', prefer_local_api: true,
    sync_notes: true, sync_tags: true, sync_auto_tags: false, push_ai_tags: false, sync_collections: true, sync_pdfs: true,
    last_library_version: 412, group_versions: {}, last_synced_at: '2026-12-21T09:30:00Z', last_status: 'ok', last_error: null,
    backoff_until: null, updated_at: '2026-12-21T09:30:00Z', has_api_key: true, credential_storage: { available: true },
    local_api_available: true, delegated_to_remote: false, open_conflicts_count: 0,
  }
  const conflict = (id, kind, fields) => ({ id, entity_type: kind === 'note_edit' ? 'note' : 'item', local_id: 'doc_attention',
    doc_title: 'Attention Is All You Need', zotero_library: 'user:8414032', zotero_key: `ITEM${id}`, conflict_kind: kind,
    status: 'open', resolution: null, created_at: '2026-12-22T09:00:00Z', resolved_at: null, ...fields })
  return {
    ...readerData(locale), connection,
    summary: { pulled: 6, pushed: 3, merged: 2, pending_pdfs: 1, conflicts_opened: 2, excluded_local_only: 1, errors: [] },
    conflicts: [
      conflict('1', 'field_edit', {
        base: { bibliography: { title: 'Attention Is All You Need', venue: 'arXiv', year: 2017 }, user_tags: ['transformer'] },
        local: { bibliography: { title: 'Attention Is All You Need', venue: 'NeurIPS', year: 2017 }, user_tags: ['transformer', k('필독', 'must-read')] },
        remote: { bibliography: { title: 'Attention Is All You Need', venue: 'NIPS 2017', year: 2017 }, user_tags: ['transformer', 'nlp'] },
      }),
      conflict('2', 'note_edit', {
        base: { note_hash: 'h0' },
        local: { html: `<!-- easypaper-note:v1 doc=doc_attention --><p>${k('핵심 주장: 순환과 합성곱 없이 어텐션만 사용', 'Core claim: attention only, no recurrence or convolution')}</p>`, hash: 'h1' },
        remote: { html: `<p>${k('세미나 발표용: 3.2절 수식 정리', 'For the seminar: summarize the equations in section 3.2')}</p>`, markdown: k('세미나 발표용: 3.2절 수식 정리', 'For the seminar: summarize the equations in section 3.2'), hash: 'h2' },
      }),
    ],
  }
}

const zotero = {
  data: zoteroData,
  async routes(page, data) {
    let connection = data.connection, conflicts = []
    await page.route('**/api/zotero/connection*', route => route.fulfill(json(connection)))
    await page.route('**/api/zotero/sync', async route => {
      await new Promise(done => setTimeout(done, 1600))
      conflicts = data.conflicts
      connection = { ...connection, last_synced_at: new Date().toISOString(), open_conflicts_count: conflicts.length }
      return route.fulfill(json(data.summary))
    })
    await page.route('**/api/zotero/conflicts?*', route => route.fulfill(json({ conflicts, count: conflicts.length })))
    await page.route('**/api/zotero/conflicts/*/resolve', route => {
      const id = route.request().url().split('/conflicts/')[1].split('/')[0]
      const found = conflicts.find(item => item.id === id)
      conflicts = conflicts.filter(item => item.id !== id)
      connection = { ...connection, open_conflicts_count: conflicts.length }
      return route.fulfill(json({ ...found, status: 'resolved', resolution: route.request().postDataJSON().resolution, resolved_at: new Date().toISOString() }))
    })
  },
  async prepare(page) {
    await collapseSidebar(page)
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await page.locator('#page-library.active').waitFor()
    await page.waitForTimeout(600)
  },
  async play(page, move) {
    await page.waitForTimeout(400)
    await move.click(page.locator('#sidebar-settings-btn'))
    await move.click(page.locator('#settings-nav-integrations'), { pause: 400 })
    const sync = page.locator('#zotero-sync-now-btn')
    await sync.waitFor()
    await page.waitForTimeout(1400)
    await sync.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'smooth' }))
    await page.waitForTimeout(900)
    await move.click(sync, { pause: 400 })
    await page.locator('#zotero-sync-summary [data-metric="pulled"]').waitFor({ timeout: 15000 })
    await page.waitForTimeout(1800)
    // An edit made on both sides waits for a choice instead of being overwritten.
    await move.click(page.locator('#zotero-open-conflicts-btn'), { pause: 400 })
    const modal = page.locator('#zotero-conflict-modal')
    await modal.locator('.zotero-conflict-card').first().waitFor()
    await page.waitForTimeout(2200)
    await move.click(modal.locator('.zotero-conflict-card[data-conflict-id="1"] [data-resolution="keep_local"]'), { pause: 500 })
    await page.waitForTimeout(1400)
    await move.click(modal.locator('.zotero-conflict-card[data-conflict-id="2"] [data-resolution="keep_both"]'), { pause: 500 })
    await modal.locator('.zotero-conflict-empty').waitFor()
    await page.waitForTimeout(2000)
  },
}

// Briefing clip: the at-a-glance picture, the clickable text below it, and a jump from it to the paper.
function briefData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const cite = page => `<button type="button" class="ep-cite" data-ep-page="${page}">p. ${page}</button>`
  const box = (title, text, page, accent = false) => `<div class="ep-card node${accent ? ' new' : ''}"><strong>${title}</strong><p>${text}</p>${cite(page)}</div>`
  const step = (tone, label, title, text, page) => `<div class="ep-card"><span class="ep-badge ep-badge--${tone}">${label}</span><h3>${title}</h3><p>${text}</p>${cite(page)}</div>`
  const visual = {
    version: '1.0', surfaceId: 'brief-visual', rootId: 'root', dataModel: {},
    components: [{
      id: 'root', type: 'SandboxVisual', title: k('순환 없이 어텐션만으로 번역하기', 'Translation with attention, without recurrence'), height: 400, js: '',
      css: `
        .story { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
        .story h3 { margin: 6px 0 2px; font-size: 13.5px; } .story p, .node p { margin: 0 0 6px; font-size: 12px; }
        .flow { display: grid; grid-template-columns: 1fr 16px 1.25fr 16px 1.25fr 16px 1fr; }
        .flow > i { align-self: center; text-align: center; font-style: normal; color: var(--ep-text-muted); }
        .node { text-align: center; } .node.new { border-color: var(--ep-accent); background: color-mix(in srgb, var(--ep-accent) 9%, transparent); }`,
      html: `<div class="story">
          ${step('warning', k('기존 한계', 'Limit'), k('한 단어씩 계산', 'One word at a time'), k('순환 신경망은 앞 단어를 기다려야 해서 병렬로 학습하기 어렵습니다.', 'Recurrent networks wait for the previous word, so training is hard to parallelize.'), 2)}
          ${step('accent', k('핵심 아이디어', 'Idea'), k('어텐션만 사용', 'Attention only'), k('모든 단어가 서로를 한 번에 바라봅니다.', 'Every word looks at every other word in a single step.'), 2)}
          ${step('success', k('주요 결과', 'Result'), 'BLEU 28.4', k('영어-독일어 번역에서 최고 점수. GPU 8개로 3.5일 학습했습니다.', 'Best English-German score, after 3.5 days on eight GPUs.'), 8)}
        </div>
        <div class="flow">
          ${box(k('입력', 'Input'), k('임베딩 + 위치 정보', 'Embedding + position'), 6)}<i>→</i>
          ${box(k('인코더 ×6', 'Encoder ×6'), k('멀티헤드 어텐션 + 피드포워드', 'Multi-head attention + feed-forward'), 3, true)}<i>→</i>
          ${box(k('디코더 ×6', 'Decoder ×6'), k('뒤 단어를 가린 어텐션', 'Later words masked'), 3, true)}<i>→</i>
          ${box(k('출력', 'Output'), k('다음 단어 확률', 'Next-word odds'), 5)}
        </div>`,
    }],
  }
  const section = (id, title, kind, rest) => ({ id, title, kind, ...rest })
  const data = readerData()
  return {
    documents: data.documents.map(doc => ({ ...doc, metadata: { ...doc.metadata, primer_shown: true } })), folders: [], visual,
    primer: {
      schema_version: 3, target_lang: locale, sampled_pages: Array.from({ length: 10 }, (_, index) => index + 1),
      headline: k('순환과 합성곱을 버리고 어텐션만으로 번역 품질과 학습 속도를 함께 높인 논문입니다.', 'Drops recurrence and convolution: attention alone improves both translation quality and training speed.'),
      sections: [
        section('reading_path', k('읽는 순서', 'Reading path'), 'bullets', { items: [
          { title: 'Figure 1', pages: '3', focus: k('인코더와 디코더가 어떻게 이어지는지 먼저 보세요.', 'See how the encoder and decoder connect first.') },
          { title: k('3.2절 어텐션', 'Section 3.2, Attention'), pages: '3-5', focus: k('√d_k로 나누는 이유와 헤드를 나누는 이유를 확인하세요.', 'Why it divides by √d_k, and why it splits into heads.') },
          { title: 'Table 2', pages: '8', focus: k('번역 점수와 학습 비용을 이전 모델과 비교하세요.', 'Compare the score and training cost with earlier models.') },
        ] }),
        section('research_question', k('연구 문제', 'Research question'), 'prose', { content: k('순환 구조 없이도 멀리 떨어진 단어 사이의 관계를 배울 수 있는가 [p.2].', 'Can a model relate distant words without recurrence [p.2]?') }),
        section('related_papers', k('관련 논문', 'Related papers'), 'citation_graph', { items: [
          { name: 'ConvS2S', cite: '[9]', relation: k('합성곱으로 병렬화한 비교 대상 [p.2]', 'The convolutional model it is compared with [p.2]'), links: [{ key: '9' }] },
        ] }),
        section('review', k('읽은 후 확인', 'Check yourself'), 'quiz', { items: [
          { question: k('왜 √d_k로 나누는가?', 'Why divide by √d_k?'), answer: k('내적이 커지면 소프트맥스의 기울기가 사라지기 때문입니다 [p.4].', 'Large dot products push the softmax to where gradients vanish [p.4].') },
        ] }),
      ],
      suggested_questions: [k('위치 인코딩으로 사인 함수를 쓴 이유는?', 'Why use sine functions for the positional encoding?')],
    },
  }
}

const brief = {
  data: briefData,
  async routes(page, data) {
    await readerRoutes(page)
    await page.route('**/api/library/doc_attention/primer?*', route => route.fulfill(json(data.primer)))
    await page.route('**/api/library/doc_attention/brief-visual**', route => route.fulfill(json({ status: 'ready', visual: data.visual })))
  },
  async prepare(page) {
    // The recorder turns briefings off for every clip; the research key wins over that.
    await page.evaluate(() => localStorage.setItem('easypaper_disable_primer_research', 'false'))
    await page.reload()
    await page.locator('#page-dashboard.active').waitFor()
    await collapseSidebar(page)
    await openAttention(page)
    await page.waitForTimeout(1500)
  },
  async play(page, move) {
    const view = reader(page)
    await page.waitForTimeout(500)
    await move.click(view.locator('#viewer-primer-btn'), { pause: 400 })
    const picture = view.locator('.brief-visual iframe.a2ui-sandbox-frame').contentFrame()
    await picture.locator('.flow').waitFor({ timeout: 15000 })
    await page.waitForTimeout(1800)
    await move.glide(picture.locator('.node.new').first(), 30)
    await page.waitForTimeout(1500)
    // Below the picture: what to read first, and questions to check yourself with afterwards.
    const text = view.locator('#primer-adaptive-sections')
    const reveal = (locator, block) => locator.evaluate((element, block) => element.scrollIntoView({ block, behavior: 'smooth' }), block)
    await reveal(text.locator('.primer-adaptive-section').first(), 'center')
    await page.waitForTimeout(2600)
    await reveal(text.locator('.primer-adaptive-section').last(), 'end')
    await page.waitForTimeout(1300)
    await move.click(text.locator('[data-kind="quiz"] summary').first(), { pause: 400 })
    await page.waitForTimeout(2000)
    // A page number closes the briefing and opens the paper there.
    await reveal(text.locator('.primer-adaptive-section').first(), 'center')
    await page.waitForTimeout(1000)
    await move.click(text.locator('.primer-adaptive-roadmap [data-page-citation="3"]').first(), { pause: 500 })
    await page.waitForTimeout(2800)
  },
}

// Search clip: the command palette finds text inside the papers, then the library itself answers a question.
const FLASH_QUOTE = 'Transformers are slow and memory-hungry on long sequences, since the time and memory complexity of self-attention are quadratic in sequence length.'
const MAMBA_QUOTE = 'Mamba enjoys fast inference (5× higher throughput than Transformers) and linear scaling in sequence length'
function searchData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const passage = (doc_id, page, text) => ({ kind: 'passage', doc_id, title: documents.find(doc => doc.id === doc_id).metadata.title, page, text, quote: text })
  const question = k('긴 시퀀스에서 어텐션 비용을 어떻게 줄였어?', 'How do my papers cut the cost of attention on long sequences?')
  const answer = k(
    '논문 두 편이 서로 다른 방법을 씁니다.\n\n- **FlashAttention**은 어텐션 결과를 그대로 두고 GPU 메모리를 읽고 쓰는 횟수를 줄입니다 [p.1].\n- **Mamba**는 어텐션을 쓰지 않는 상태 공간 모델로, 계산량이 길이에 비례해 늘어납니다 [p.1].',
    'Two papers take different routes.\n\n- **FlashAttention** keeps attention exact and reduces reads and writes to GPU memory [p.1].\n- **Mamba** replaces attention with a state space model whose cost grows linearly with length [p.1].',
  )
  // The page finds a citation by the position of its closing bracket in the answer.
  const ends = [...answer.matchAll(/\[p\.\d+\]/g)].map(match => match.index)
  const evidence = (evidence_id, doc_id, quote) => ({ evidence_id, doc_id, page_num: 1, section: documents.find(doc => doc.id === doc_id).metadata.title, quote, occurrence: 1 })
  return {
    ...readerData(), question,
    results: [
      passage('doc_flash', 1, FLASH_QUOTE),
      passage('doc_mamba', 2, 'its performance improves with longer context up to million-length sequences.'),
      passage('doc_attention', 6, 'it may allow the model to extrapolate to sequence lengths longer than the ones encountered during training.'),
    ],
    streams: { '/api/chat/page/stream': [
      [300, { id: 'lib-1', kind: 'library', target: 'research', title: question }, 'conversation'],
      [900, { delta: '' }, 'answer'],
      ...answer.match(/[\s\S]{1,12}/g).map(delta => [45, { delta }, 'answer']),
      [100, { answer_message_id: 2, items: [
        evidence('lib_flash', 'doc_flash', 'We propose FlashAttention, an IO-aware exact attention algorithm that uses tiling to reduce the number of memory reads/writes'),
        evidence('lib_mamba', 'doc_mamba', MAMBA_QUOTE),
      ] }, 'evidence'],
      [100, { status: 'verified_structure', risks: [], citation_links: { [ends[0]]: 'lib_flash', [ends[1]]: 'lib_mamba' } }, 'verification'],
      [100, { answer_message_id: 2 }, 'done'],
    ] },
  }
}

const search = {
  data: searchData,
  async routes(page, data) {
    await readerRoutes(page)
    await page.route('**/api/library/command-search?*', route => {
      const query = new URL(route.request().url()).searchParams.get('q')
      return route.fulfill(json({ results: query ? data.results : [] }))
    })
  },
  async prepare(page) {
    await collapseSidebar(page)
    // The paper is already open in a tab, so both jumps land on the text instead of a loading screen.
    await page.evaluate(() => { location.hash = '#viewer?id=doc_flash' })
    await reader(page).locator('.pdf-page-wrapper[data-page="1"] .textLayer span').first().waitFor({ state: 'attached', timeout: 20000 })
    await page.waitForTimeout(1200)
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await page.locator('#page-library.active').waitFor()
    await page.waitForTimeout(600)
  },
  async play(page, move, data) {
    await page.waitForTimeout(500)
    // Ctrl/Cmd+K searches the text of every paper, not only the titles.
    await page.keyboard.press('Control+k')
    const input = page.locator('#reader-command-dialog input')
    await input.waitFor()
    await page.waitForTimeout(700)
    await input.pressSequentially('long sequences', { delay: 85 })
    const hit = page.locator('#reader-command-group-passage + [role="option"]')
    await hit.waitFor()
    await page.waitForTimeout(1600)
    await move.click(hit, { pause: 500 })
    await page.frameLocator('iframe[data-document-id="doc_flash"]').locator('.sentence-located-box').first().waitFor({ state: 'attached', timeout: 20000 })
    await page.waitForTimeout(2000)
    // On the library page the AI answers from the text of the papers and cites them.
    await move.click(page.locator('.sidebar-nav-item[data-page="library"]'))
    await page.locator('#page-library.active').waitFor()
    await move.click(page.locator('#ai-panel-toggle'))
    const ask = page.locator('#ai-panel-input')
    await move.click(ask, { pause: 300 })
    await ask.pressSequentially(data.question, { delay: 45 })
    await page.waitForTimeout(300)
    await ask.press('Enter')
    const citations = page.locator('#ai-panel-messages .chat-page-citation')
    await citations.nth(1).waitFor({ timeout: 20000 })
    await page.waitForTimeout(1800)
    await move.click(citations.first(), { pause: 500 })
    await page.locator('iframe[data-document-id="doc_flash"]:not([hidden])').waitFor()
    await page.waitForTimeout(1500)
    await page.mouse.move(1000, 560, { steps: 20 })
    await page.waitForTimeout(2200)
  },
}

// Writing assistant clip: evidence for one sentence of a draft, then a related work draft from three papers.
function writingData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const paper = id => {
    const { title, authors, year, citekey } = BIBLIOGRAPHY[id]
    return { doc_id: id, title, authors, year, citekey }
  }
  const candidate = (id, doc, page, text) => ({ id, ...paper(doc), passages: [{ page, text }] })
  const verdict = (id, value, page, before, quote, after, reason) => ({ id, verdict: value, why: '', page, before, quote, after, reason })
  const faster = 'self-attention layers are faster than recurrent layers when the sequence length n is smaller than the representation dimensionality d'
  const sentence = (paragraph, text, ...evidence) => ({ paragraph, text, evidence: evidence.map(([doc_id, page, text]) => ({ doc_id, page, text })) })
  return {
    documents: documents.map((doc, index) => ({ ...doc, folder_id: null, created_at: `2026-12-${18 + index}T09:00:00Z`, metadata: { ...doc.metadata, bibliography: BIBLIOGRAPHY[doc.id] } })),
    folders: [],
    claim: k('셀프 어텐션은 시퀀스가 길어질수록 느려진다.', 'Self-attention gets slower as sequences grow longer.'),
    focus: k('긴 문서를 위한 효율적인 어텐션', 'Efficient attention for long documents'),
    streams: {
      '/api/writing/evidence': [
        [300, { stage: 'search' }, 'status'],
        [900, { terms: ['self-attention', 'sequence length', 'complexity'], items: [
          candidate('1', 'doc_flash', 1, FLASH_QUOTE),
          candidate('2', 'doc_attention', 6, `In terms of computational complexity, ${faster}`),
        ] }, 'candidates'],
        [200, { stage: 'judge', done: 0, total: 2 }, 'status'],
        [900, { items: [verdict('1', 'supports', 1, '', FLASH_QUOTE, '', k('계산 시간이 길이의 제곱에 비례해 늘어난다고 직접 말합니다.', 'States directly that time grows with the square of the length.'))] }, 'verdicts'],
        [900, { items: [verdict('2', 'partial', 6, 'In terms of computational complexity, ', faster, '', k('짧은 시퀀스에서는 순환 층보다 빠르다고 조건을 답니다.', 'Adds a condition: on short sequences it is faster than recurrent layers.'))] }, 'verdicts'],
        [100, {}, 'done'],
      ],
      '/api/writing/draft': [
        [300, { items: Object.keys(BIBLIOGRAPHY).map(paper) }, 'papers'],
        [200, { stage: 'write' }, 'status'],
        [900, sentence(1, 'The Transformer replaces recurrence with attention, which connects all positions in a constant number of sequential operations.',
          ['doc_attention', 6, 'a self-attention layer connects all positions with a constant number of sequentially executed operations']), 'sentence'],
        [700, sentence(1, 'Its cost, however, grows quadratically with sequence length.', ['doc_flash', 1, FLASH_QUOTE]), 'sentence'],
        [700, sentence(1, 'FlashAttention keeps attention exact and reduces memory reads and writes through tiling.',
          ['doc_flash', 1, 'We propose FlashAttention, an IO-aware exact attention algorithm that uses tiling to reduce the number of memory reads/writes']), 'sentence'],
        [700, sentence(1, 'Mamba avoids attention altogether and scales linearly.',
          ['doc_mamba', 1, `We integrate these selective SSMs into a simplified end-to-end neural network architecture without attention or even MLP blocks (Mamba). ${MAMBA_QUOTE}`]), 'sentence'],
        [200, { cited_doc_ids: Object.keys(BIBLIOGRAPHY), bibtex: Object.values(BIBLIOGRAPHY).map(bibtex).join('\n\n') }, 'done'],
      ],
    },
  }
}

const writing = {
  data: writingData,
  async prepare(page) {
    await collapseSidebar(page)
    await page.locator('.sidebar-nav-item[data-page="library"]').click()
    await page.locator('#page-library.active').waitFor()
    await page.waitForTimeout(600)
  },
  async play(page, move, data) {
    await page.waitForTimeout(400)
    await move.click(page.locator('.sidebar-nav-item[data-page="writing"]'))
    const evidence = page.locator('#wr-panel-evidence')
    await move.click(evidence.locator('textarea'), { pause: 300 })
    await evidence.locator('textarea').pressSequentially(data.claim, { delay: 45 })
    await move.click(evidence.locator('.wr-run'))
    const partial = evidence.locator('.wr-item', { has: page.locator('mark[data-verdict="partial"]') })
    await partial.waitFor({ timeout: 15000 })
    await partial.evaluate(element => element.scrollIntoView({ block: 'end', behavior: 'smooth' }))
    await page.waitForTimeout(3000)
    await page.locator('#wr-tab-draft').evaluate(element => element.scrollIntoView({ block: 'end', behavior: 'smooth' }))
    await page.waitForTimeout(600)
    // Three papers become a related work paragraph whose sentences keep their sources.
    await move.click(page.locator('#wr-tab-draft'), { pause: 300 })
    const draft = page.locator('#wr-panel-draft')
    for (const id of Object.keys(BIBLIOGRAPHY)) await move.click(draft.locator(`.wr-pick:has(input[value="${id}"])`), { pause: 120, steps: 16 })
    await move.click(draft.locator('textarea'), { pause: 200 })
    await draft.locator('textarea').pressSequentially(data.focus, { delay: 35 })
    await move.click(draft.locator('.wr-run'))
    const sentences = draft.locator('.wr-draft-sentence')
    await sentences.nth(3).waitFor({ timeout: 15000 })
    await draft.locator('.wr-draft-layout').evaluate(element => element.scrollIntoView({ block: 'end', behavior: 'smooth' }))
    await page.waitForTimeout(1200)
    await move.click(sentences.nth(2), { pause: 400 })
    await page.waitForTimeout(3000)
  },
}

// The / skill list and an HTML answer: a small attention simulator the reader can click. Its weights are made up.
function sandboxData(locale) {
  const k = (ko, en) => pick(locale, ko, en)
  const question = k('단어를 누르면 어텐션이 보이는 시뮬레이터를 만들어줘', 'Make a simulator that shows the attention of the word I select')
  const visual = {
    id: 'sim', type: 'SandboxVisual', title: k('셀프 어텐션 시뮬레이터', 'Self-attention simulator'), height: 330,
    css: `
      .words { display: flex; justify-content: space-between; } .words button, .words span { width: 13%; padding: 6px 0; text-align: center; font-size: 12.5px; }
      .words button { border: 1px solid var(--ep-border); border-radius: 8px; background: var(--ep-surface); color: var(--ep-text); cursor: pointer; }
      .words button.on { border-color: var(--ep-accent); background: var(--ep-accent); color: var(--ep-on-accent); }
      .words small { display: block; color: var(--ep-text-muted); font-variant-numeric: tabular-nums; }
      svg { display: block; width: 100%; height: 118px; } line { stroke: var(--ep-accent); stroke-linecap: round; transition: stroke-width .3s, opacity .3s; }
      label { display: flex; align-items: center; gap: 10px; margin-top: 10px; font-size: 12.5px; } input { flex: 1; accent-color: var(--ep-accent); }`,
    html: `<div class="words" id="from"></div><svg viewBox="0 0 700 118" preserveAspectRatio="none" id="links"></svg><div class="words" id="to"></div>
      <label>${k('집중도', 'Focus')}<input id="focus" type="range" min="0.2" max="2" step="0.02" value="1"></label>`,
    js: `
      const words = ['The', 'animal', 'slept', 'because', 'it', 'was', 'tired']
      const score = { animal: { animal: 2.4, slept: 1.6, tired: 1.2 }, it: { animal: 3.4, tired: 2, slept: 1, it: 1 }, tired: { animal: 2.6, was: 1.6, it: 1.8, tired: 1.4 }, slept: { animal: 2.6, slept: 1.6, because: 1.2 } }
      const $ = id => document.getElementById(id)
      const x = index => 700 * (0.065 + index * 0.145)
      let chosen = 'animal'
      $('from').innerHTML = words.map(word => '<button type="button">' + word + '</button>').join('')
      $('to').innerHTML = words.map(word => '<span>' + word + '<small></small></span>').join('')
      $('links').innerHTML = words.map((word, index) => '<line y1="4" y2="114" x2="' + x(index) + '"/>').join('')
      function draw() {
        const powers = words.map(word => Math.exp(((score[chosen] || {})[word] || 0) * $('focus').value))
        const total = powers.reduce((sum, value) => sum + value, 0)
        words.forEach((word, index) => {
          const weight = powers[index] / total, line = $('links').children[index]
          line.setAttribute('x1', x(words.indexOf(chosen)))
          line.style.strokeWidth = 1 + weight * 16
          line.style.opacity = 0.15 + weight
          $('to').children[index].lastChild.textContent = Math.round(weight * 100) + '%'
          $('from').children[index].classList.toggle('on', word === chosen)
        })
      }
      $('from').addEventListener('click', event => { if (event.target.tagName === 'BUTTON') { chosen = event.target.textContent; draw() } })
      $('focus').addEventListener('input', draw)
      draw()`,
  }
  const surface = { version: '1.0', surfaceId: 'msg_sim', catalogId: 'https://easypaper.app/catalogs/reader-primitives/v1/catalog.json', rootId: 'root', dataModel: {},
    components: [{ id: 'root', type: 'Column', gap: 'sm', children: ['sim'] }, visual] }
  const answer = k('단어마다 다른 단어를 얼마나 참고하는지 보여 줍니다 [p.13]. 위쪽 단어를 눌러 보세요. 수치는 설명을 위한 예시입니다.', 'It shows how much each word looks at the others [p.13]. Select a word in the top row. The numbers are only an example.')
  return {
    ...readerData(locale), question,
    streams: { '/api/chat/stream': [
      [300, { id: 'c1', kind: 'document', target: 'doc_attention', target_label: 'Attention Is All You Need', title: question, legacy: 0, created_at: '2026-12-26T00:00:00Z' }, 'conversation'],
      [200, { mode: 'viewer', page_num: 1, a2ui_enabled: true, sandbox_visual_allowed: true }, 'context'],
      ...answer.match(/[\s\S]{1,10}/g).map(delta => [45, { delta }, 'answer']),
      [200, { state: 'building' }, 'a2ui_status'],
      [1100, surface, 'a2ui'],
      [100, { items: [] }, 'evidence'],
      [100, { status: 'verified_structure', risks: [] }, 'verification'],
      [100, { suggested_questions: [] }, 'done'],
    ] },
  }
}

const sandbox = {
  data: sandboxData,
  async routes(page) {
    await readerRoutes(page)
    await page.route('**/api/skills', route => route.fulfill(json({ skills: [
      { name: 'a2ui', description: 'Render interactive visual widgets.', mode: 'post_answer', surfaces: ['single', 'compare', 'graph'], user_invocable: true, setting_flag: 'enable_ui' },
    ] })))
  },
  prepare: a2ui.prepare,
  async play(page, move, data) {
    const input = page.locator('#ai-panel-input')
    await move.click(input, { pause: 300 })
    await input.pressSequentially('/')
    const options = page.locator('#ai-panel').getByRole('option')
    await options.nth(1).waitFor()
    await page.waitForTimeout(1100)
    await move.click(options.nth(1), { pause: 600 })
    await page.waitForTimeout(500)
    await input.pressSequentially(data.question, { delay: 45 })
    await page.waitForTimeout(300)
    await input.press('Enter')
    const simulator = page.locator('#ai-panel-messages iframe.a2ui-sandbox-frame').last().contentFrame()
    await simulator.locator('#from button').first().waitFor({ timeout: 20000 })
    await page.waitForTimeout(1300)
    await move.click(simulator.locator('#from button').nth(4), { pause: 300 })
    await page.waitForTimeout(1700)
    await move.click(simulator.locator('#from button').nth(6), { pause: 300 })
    await page.waitForTimeout(1500)
    await move.click(simulator.locator('#from button').nth(4), { pause: 300 })
    const box = await simulator.locator('#focus').boundingBox()
    const y = box.y + box.height / 2
    await page.mouse.move(box.x + box.width * 0.45, y, { steps: 20 })
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.08, y, { steps: 40 })
    await page.mouse.move(box.x + box.width * 0.95, y, { steps: 60 })
    await page.mouse.up()
    await page.waitForTimeout(2400)
  },
}

// Links between papers carry a strength: the relevance the AI gave a citation, or the score of a shared topic.
const STRENGTH_LINKS = [
  ['bert', 'att', 96, 'uses'], ['gpt3', 'att', 91, 'uses'], ['vit', 'att', 88, 'extends'], ['txl', 'att', 93, 'extends'], ['flash', 'att', 84, 'extends'],
  ['long', 'att', 78, 'extends'], ['mamba', 'att', 62, 'baseline'], ['gpt3', 'bert', 74, 'baseline'], ['long', 'txl', 81, 'baseline'], ['mamba', 'flash', 45, 'background'],
]
const strength = {
  data(locale) {
    const data = graph.data(locale)
    const reason = { 'bert att': pick(locale, 'Transformer 인코더를 그대로 쌓아 모델 전체를 구성합니다.', 'Its whole model is a stack of Transformer encoders.') }
    data.graph.edges = STRENGTH_LINKS.map(([source, target, relevance, relation], index) => ({
      source: `paper:${source}`, target: `paper:${target}`, type: 'citation', ref_num: index + 1, match_method: 'title',
      relation, relevance, evaluated: true, reason: reason[`${source} ${target}`] || '', concepts: source === 'bert' ? ['self-attention', 'encoder'] : [],
    }))
    data.graph.nodes = data.graph.nodes.filter(node => node.type === 'paper')
    return data
  },
  routes: graph.routes,
  async prepare(page) {
    await graph.prepare(page)
    // The graph is a canvas: remember where each label was last drawn, to point at a link.
    await page.evaluate(() => {
      window.__labels = {}
      const { fillText } = CanvasRenderingContext2D.prototype
      CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
        const canvas = this.canvas, point = this.getTransform().transformPoint(new DOMPoint(x, y))
        if (canvas.isConnected) {
          const rect = canvas.getBoundingClientRect()
          window.__labels[text] = { x: rect.left + point.x * rect.width / canvas.width, y: rect.top + point.y * rect.height / canvas.height }
        }
        return fillText.call(this, text, x, y, ...rest)
      }
    })
  },
  async play(page, move) {
    await page.waitForTimeout(400)
    await move.click(page.locator('.sidebar-nav-item[data-page="graph"]'))
    await page.locator('.rg-physics-canvas').waitFor()
    await page.waitForTimeout(3000)
    // Picking a paper in the search centres it, so the side panel does not cover its links.
    const search = page.locator('#library-graph-search-input')
    await move.click(search)
    await search.pressSequentially('Attention', { delay: 70 })
    await move.click(page.locator('[data-rg-search-pick="paper:att"]'), { pause: 300 })
    await page.waitForTimeout(2800)
    const { x, y } = await page.evaluate(() => Object.entries(window.__labels).find(([text]) => text.includes('96%'))[1])
    // Around the graph from below, since every link on the way lights up.
    for (const point of [[130, y + 150], [x + 40, y + 150], [x, y]]) await page.mouse.move(...point, { steps: 16 })
    await page.waitForTimeout(500)
    await page.mouse.down()
    await page.mouse.up()
    await page.waitForTimeout(3600)
  },
}

// Reader clips that show the paper alone, without the translation next to it, so that it fills the window.
const paperOnly = () => {
  const data = readerData()
  return { ...data, documents: data.documents.map(doc => ({ ...doc, metadata: { ...doc.metadata, reading_mode: 'source_only' } })) }
}
async function openPaperOnly(page) {
  await collapseSidebar(page)
  await page.evaluate(() => { location.hash = '#viewer?id=doc_attention' })
  await reader(page).locator('.textLayer span').first().waitFor({ state: 'attached', timeout: 20000 })
}
// A touchpad pinch; page.mouse.wheel with Ctrl held is a wheel zoom, which has another speed.
async function pinch(page, { x, y }, scaleFactor) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.synthesizePinchGesture', { x, y, scaleFactor, relativeSpeed: 260, gestureSourceType: 'mouse' })
  await cdp.detach()
}

// A formula printed on several rows reacts as one piece: pointing, selecting and highlighting.
const multiHeadFormula = page => reader(page).locator('.pdf-page-wrapper[data-page="5"] .pdf-equation-region').first()
const formula = {
  data: paperOnly,
  routes: readerRoutes,
  async prepare(page) {
    await openPaperOnly(page)
    await bringIntoView(page, 5, multiHeadFormula(page), 'center')
    const box = await multiHeadFormula(page).boundingBox()
    await pinch(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 2)
    await page.waitForTimeout(1500)
    await multiHeadFormula(page).evaluate(element => element.scrollIntoView({ block: 'center' }))
    await page.waitForTimeout(1000)
  },
  async play(page, move) {
    const box = await multiHeadFormula(page).boundingBox()
    const at = (x, y, steps) => page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps })
    await page.waitForTimeout(700)
    await at(0.62, 0.74, 34)
    await page.waitForTimeout(1300)
    await at(0.35, 0.27, 24)
    await page.waitForTimeout(900)
    await at(0.025, 0.27, 20)
    await page.waitForTimeout(250)
    await page.mouse.down()
    await at(0.975, 0.74, 44)
    await page.mouse.up()
    await page.waitForTimeout(700)
    await move.click(reader(page).locator('#selection-menu .highlight-btn'), { pause: 400 })
    await page.waitForTimeout(500)
    // Rest in the margin: over a sentence its quick actions would open.
    await at(-0.5, 2.2, 26)
    await page.waitForTimeout(2600)
  },
}

// Zooming keeps the point under the fingers in place, and the page turns sharp soon after.
const zoom = {
  data: paperOnly,
  routes: readerRoutes,
  async prepare(page) {
    await openPaperOnly(page)
    await bringIntoView(page, 4, referenceMarker(page, 4, 'Figure 2'), 'center')
    await page.waitForTimeout(1500)
  },
  async play(page, move) {
    const view = reader(page)
    const figure = { x: 700, y: 260 }
    await page.waitForTimeout(500)
    await page.mouse.move(figure.x, figure.y, { steps: 26 })
    await page.waitForTimeout(500)
    await pinch(page, figure, 2.1)
    await page.waitForTimeout(1700)
    await pinch(page, figure, 1 / 2.1)
    await page.waitForTimeout(1000)
    const formula = await equationRegion(page).boundingBox()
    const point = { x: formula.x + formula.width / 2, y: formula.y + formula.height / 2 }
    await page.mouse.move(point.x, point.y, { steps: 26 })
    await page.waitForTimeout(400)
    await pinch(page, point, 2.6)
    await page.waitForTimeout(1500)
    // The buttons ease to the next size as well.
    for (let step = 0; step < 3; step += 1) await move.click(view.locator('#zoom-out-btn'), { pause: 350 })
    await page.waitForTimeout(1800)
  },
}

// SSE responses arrive event by event, like the real server, so the UI animates as it builds.
// A stream entry is [delayMs, payload] or [delayMs, payload, eventName] for named events.
export function installStreams(streams) {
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

export const scenes = { viewer, chat, annotate, whiteboard, graph, paper2code, a2ui, explain, related, cite, zotero, brief, search, writing, sandbox, strength, formula, zoom }
// The in-app tours use these; --site records every scene.
export const ONBOARDING_SCENES = ['viewer', 'annotate', 'brief', 'search', 'writing', 'related', 'cite', 'zotero', 'a2ui', 'explain', 'whiteboard', 'graph', 'paper2code', 'chat', 'sandbox', 'zoom', 'formula', 'strength']
