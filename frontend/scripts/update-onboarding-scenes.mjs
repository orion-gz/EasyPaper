// Sample data and scripted actions for each update onboarding clip (see record-update-onboarding.mjs).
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

export const scenes = { whiteboard, graph, paper2code }
// The in-app update tour uses these; --site records every scene.
export const ONBOARDING_SCENES = ['whiteboard', 'graph', 'paper2code']
