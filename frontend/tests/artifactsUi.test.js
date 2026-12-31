import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  createArtifactAPI,
  deleteArtifactAPI,
  getArtifactAPI,
  listArtifactsAPI,
  setArtifactPinOrderAPI,
  updateArtifactAPI,
} from '../src/api.js'
import {
  artifactSourceToChatKind,
  canExportArtifactPng,
  filterArtifacts,
  groupArtifactsByPaper,
  resolveArtifactAgentTarget,
  sortArtifactsPinnedFirst,
} from '../src/artifactsModel.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const readFrontend = (relPath) => readFileSync(resolve(__dirname, '..', relPath), 'utf8')

function withFetch(handler, run) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init })
    return handler(url, init)
  }
  return run(calls).finally(() => {
    globalThis.fetch = original
  })
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

test('listArtifactsAPI encodes query params and sends no-store cache mode', () =>
  withFetch(
    () => json({ artifacts: [{ id: 'a1' }], papers: { d1: { id: 'd1', title: 'EEGNet', document_mode: 'research' } } }),
    async (calls) => {
      const data = await listArtifactsAPI({
        document_mode: 'research',
        doc_id: 'd/1',
        source_kind: 'brief',
        artifact_kind: 'sandbox_visual',
        pinned: true,
        q: 'attention map',
        include_payload: 1,
      })
      assert.equal(data.artifacts[0].id, 'a1')
      const url = new URL(calls[0].url, 'http://localhost')
      assert.equal(url.pathname, '/api/artifacts')
      assert.equal(url.searchParams.get('document_mode'), 'research')
      assert.equal(url.searchParams.get('doc_id'), 'd/1')
      assert.equal(url.searchParams.get('source_kind'), 'brief')
      assert.equal(url.searchParams.get('artifact_kind'), 'sandbox_visual')
      assert.equal(url.searchParams.get('pinned'), '1')
      assert.equal(url.searchParams.get('q'), 'attention map')
      assert.equal(url.searchParams.get('include_payload'), '1')
      assert.equal(calls[0].init.cache, 'no-store')

      await listArtifactsAPI()
      assert.equal(calls[1].url, '/api/artifacts')

      await listArtifactsAPI({ pinned: false, q: '   ', include_payload: 0 })
      const url2 = new URL(calls[2].url, 'http://localhost')
      assert.equal(url2.searchParams.has('pinned'), false)
      assert.equal(url2.searchParams.has('q'), false)
      assert.equal(url2.searchParams.get('include_payload'), '0')
    },
  ))

test('getArtifactAPI fetches single artifact and rejects with error code on 404', () =>
  withFetch(
    (url) =>
      url.includes('missing')
        ? json({ detail: { code: 'artifact_not_found', fallback: 'Artifact not found.' } }, 404)
        : json({ artifact: { id: 'a/1', title: 'Plot' } }),
    async (calls) => {
      const data = await getArtifactAPI('a/1')
      assert.equal(calls[0].url, '/api/artifacts/a%2F1')
      assert.equal(calls[0].init.cache, 'no-store')
      assert.equal(data.artifact.title, 'Plot')

      await assert.rejects(
        getArtifactAPI('missing'),
        (err) => err.status === 404 && err.code === 'artifact_not_found',
      )
    },
  ))

test('createArtifactAPI posts JSON body and throws on HTTP error', () =>
  withFetch(
    (_url, init) => {
      const parsed = JSON.parse(init.body)
      return parsed.title === 'bad'
        ? json({ detail: 'Unsafe SandboxVisual' }, 400)
        : json({ artifact: { id: 'a_new', title: parsed.title } }, 201)
    },
    async (calls) => {
      const res = await createArtifactAPI({
        title: 'Summary Card',
        doc_ids: ['d1'],
        payload: { version: '1.0', surfaceId: 's1', rootId: 'r1', components: [] },
      })
      assert.equal(calls[0].url, '/api/artifacts')
      assert.equal(calls[0].init.method, 'POST')
      assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
      assert.equal(res.artifact.id, 'a_new')

      await assert.rejects(createArtifactAPI({ title: 'bad', payload: {} }), (err) => err.status === 400)
    },
  ))

test('updateArtifactAPI sends PATCH with JSON changes and throws on HTTP error', () =>
  withFetch(
    (_url, init) =>
      init.body.includes('fail')
        ? json({ detail: 'Validation error' }, 400)
        : json({ artifact: { id: 'a1', title: 'Renamed', pin_order: 0 } }),
    async (calls) => {
      const res = await updateArtifactAPI('a/1', { title: 'Renamed', pinned: true })
      assert.equal(calls[0].url, '/api/artifacts/a%2F1')
      assert.equal(calls[0].init.method, 'PATCH')
      assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
      assert.deepEqual(JSON.parse(calls[0].init.body), { title: 'Renamed', pinned: true })
      assert.equal(res.artifact.title, 'Renamed')

      await assert.rejects(updateArtifactAPI('a1', { title: 'fail' }), (err) => err.status === 400)
    },
  ))

test('setArtifactPinOrderAPI sends PUT /api/artifacts/pin-order with artifact_ids', () =>
  withFetch(
    (_url, init) =>
      JSON.parse(init.body).artifact_ids.includes('err')
        ? json({ detail: 'Server error' }, 500)
        : json({ status: 'ok' }),
    async (calls) => {
      const res = await setArtifactPinOrderAPI(['a2', 'a1'])
      assert.equal(calls[0].url, '/api/artifacts/pin-order')
      assert.equal(calls[0].init.method, 'PUT')
      assert.equal(calls[0].init.headers['Content-Type'], 'application/json')
      assert.deepEqual(JSON.parse(calls[0].init.body), { artifact_ids: ['a2', 'a1'] })
      assert.equal(res.status, 'ok')

      await assert.rejects(setArtifactPinOrderAPI(['err']), (err) => err.status === 500)
    },
  ))

test('deleteArtifactAPI sends DELETE and throws on HTTP error', () =>
  withFetch(
    (url) =>
      url.includes('gone')
        ? json({ detail: { code: 'artifact_not_found' } }, 404)
        : json({ status: 'deleted' }),
    async (calls) => {
      const res = await deleteArtifactAPI('a/1')
      assert.equal(calls[0].url, '/api/artifacts/a%2F1')
      assert.equal(calls[0].init.method, 'DELETE')
      assert.equal(res.status, 'deleted')

      await assert.rejects(
        deleteArtifactAPI('gone'),
        (err) => err.status === 404 && err.code === 'artifact_not_found',
      )
    },
  ))

const SAMPLE_PAPERS = {
  d1: { id: 'd1', title: 'EEGNet Compact CNN', document_mode: 'research' },
  d2: { id: 'd2', title: 'RoFormer Rotary Position', document_mode: 'research' },
  g1: { id: 'g1', title: 'Tax Filing Guide', document_mode: 'general' },
}

const SAMPLE_ARTIFACTS = [
  {
    id: 'art-old-pin',
    title: 'Old Pinned Diagram',
    caption: 'Block overview',
    artifact_kind: 'a2ui',
    source_kind: 'chat_document',
    document_mode: 'research',
    doc_ids: ['d1'],
    pin_order: 1,
    updated_at: '2026-12-20T10:00:00Z',
  },
  {
    id: 'art-brief',
    title: 'EEGNet Briefing',
    caption: 'Interactive paradigm switcher',
    artifact_kind: 'sandbox_visual',
    source_kind: 'brief',
    document_mode: 'research',
    doc_ids: ['d1'],
    pin_order: null,
    updated_at: '2026-12-30T09:00:00Z',
  },
  {
    id: 'art-top-pin',
    title: 'RoPE Angles',
    caption: 'Relative rotation demo',
    artifact_kind: 'sandbox_visual',
    source_kind: 'chat_compare',
    document_mode: 'research',
    doc_ids: ['d1', 'd2'],
    pin_order: 0,
    updated_at: '2026-12-29T08:00:00Z',
  },
  {
    id: 'art-general',
    title: 'Budget Breakdown',
    caption: 'Quarterly table',
    artifact_kind: 'a2ui',
    source_kind: 'chat_document',
    document_mode: 'general',
    doc_ids: ['g1'],
    pin_order: null,
    updated_at: '2026-12-30T11:00:00Z',
  },
  {
    id: 'art-newest-unpin',
    title: 'Latency Chart',
    caption: 'Throughput comparison',
    artifact_kind: 'a2ui',
    source_kind: 'chat_graph',
    document_mode: 'research',
    doc_ids: ['d2'],
    pin_order: null,
    updated_at: '2026-12-30T12:00:00Z',
  },
]

test('sortArtifactsPinnedFirst orders pinned by pin_order asc, then unpinned by updated_at desc', () => {
  const sorted = sortArtifactsPinnedFirst(SAMPLE_ARTIFACTS.filter((a) => a.document_mode === 'research'))
  assert.deepEqual(sorted.map((a) => a.id), [
    'art-top-pin',
    'art-old-pin',
    'art-newest-unpin',
    'art-brief',
  ])
})

test('filterArtifacts respects documentMode, source filter, and search query across title/caption/paper title', () => {
  assert.deepEqual(
    filterArtifacts(SAMPLE_ARTIFACTS, { documentMode: 'general' }).map((a) => a.id),
    ['art-general'],
  )
  assert.deepEqual(
    filterArtifacts(SAMPLE_ARTIFACTS, { documentMode: 'research', filter: 'pinned' }).map((a) => a.id),
    ['art-top-pin', 'art-old-pin'],
  )
  assert.deepEqual(
    filterArtifacts(SAMPLE_ARTIFACTS, { documentMode: 'research', filter: 'chat' }).map((a) => a.id),
    ['art-top-pin', 'art-old-pin', 'art-newest-unpin'],
  )
  assert.deepEqual(
    filterArtifacts(SAMPLE_ARTIFACTS, { documentMode: 'research', filter: 'brief' }).map((a) => a.id),
    ['art-brief'],
  )
  // Search matches title, caption, and linked paper title case-insensitively
  assert.deepEqual(
    filterArtifacts(SAMPLE_ARTIFACTS, { documentMode: 'research', query: 'ROTARY', papers: SAMPLE_PAPERS }).map((a) => a.id),
    ['art-top-pin', 'art-newest-unpin'],
  )
  assert.deepEqual(
    filterArtifacts(SAMPLE_ARTIFACTS, { documentMode: 'research', query: 'paradigm', papers: SAMPLE_PAPERS }).map((a) => a.id),
    ['art-brief'],
  )
  assert.deepEqual(
    filterArtifacts(SAMPLE_ARTIFACTS, { documentMode: 'research', query: 'latency', papers: SAMPLE_PAPERS }).map((a) => a.id),
    ['art-newest-unpin'],
  )
})

test('groupArtifactsByPaper groups by live paper in matching mode with pinned-first rows', () => {
  const groups = groupArtifactsByPaper(SAMPLE_ARTIFACTS, SAMPLE_PAPERS, 'research')
  assert.deepEqual(groups.map((g) => g.id), ['d2', 'd1'])
  const d1 = groups.find((g) => g.id === 'd1')
  assert.deepEqual(d1.rows.map((r) => r.id), ['art-top-pin', 'art-old-pin', 'art-brief'])
  const d2 = groups.find((g) => g.id === 'd2')
  assert.deepEqual(d2.rows.map((r) => r.id), ['art-top-pin', 'art-newest-unpin'])
})

test('artifactSourceToChatKind maps source_kind values cleanly', () => {
  assert.equal(artifactSourceToChatKind('chat_document'), 'document')
  assert.equal(artifactSourceToChatKind('chat_compare'), 'compare')
  assert.equal(artifactSourceToChatKind('chat_graph'), 'graph')
  assert.equal(artifactSourceToChatKind('chat_whiteboard'), 'whiteboard')
  assert.equal(artifactSourceToChatKind('chat_paper2code'), 'paper2code')
  assert.equal(artifactSourceToChatKind('brief'), 'document')
})

test('resolveArtifactAgentTarget prefers live source conversation, then live linked paper, else null', () => {
  assert.deepEqual(
    resolveArtifactAgentTarget(
      {
        source_conversation_id: 'c1',
        source_conversation_exists: true,
        source_message_id: 42,
        doc_ids: ['d1'],
      },
      { papers: SAMPLE_PAPERS },
    ),
    { mode: 'conversation', conversationId: 'c1', messageId: 42 },
  )
  assert.deepEqual(
    resolveArtifactAgentTarget(
      {
        source_conversation_id: 'c_deleted',
        source_conversation_exists: false,
        doc_ids: ['deleted-doc', 'd2'],
      },
      { papers: SAMPLE_PAPERS },
    ),
    { mode: 'paper', docId: 'd2', paper: SAMPLE_PAPERS.d2 },
  )
  assert.equal(
    resolveArtifactAgentTarget(
      {
        source_conversation_id: 'c_deleted',
        source_conversation_exists: false,
        doc_ids: ['deleted-doc'],
      },
      { papers: SAMPLE_PAPERS },
    ),
    null,
  )
})

test('canExportArtifactPng blocks sandbox_visual when local_only or disableSandboxChatVisuals is set, while allowing declarative a2ui', () => {
  assert.equal(canExportArtifactPng(null), false)
  assert.equal(canExportArtifactPng({ artifact_kind: 'sandbox_visual', local_only: false }, { disableSandboxChatVisuals: false }), true)
  assert.equal(canExportArtifactPng({ artifact_kind: 'sandbox_visual', local_only: true }, { disableSandboxChatVisuals: false }), false)
  assert.equal(canExportArtifactPng({ artifact_kind: 'sandbox_visual', local_only: false }, { disableSandboxChatVisuals: true }), false)
  assert.equal(canExportArtifactPng({ artifact_kind: 'sandbox_visual', local_only: true }, { disableSandboxChatVisuals: true }), false)
  assert.equal(canExportArtifactPng({ artifact_kind: 'a2ui', local_only: true }, { disableSandboxChatVisuals: true }), true)
  assert.equal(canExportArtifactPng({ artifact_kind: 'a2ui', local_only: false }, { disableSandboxChatVisuals: false }), true)
})

test('aiPanel open({ promptOverride, send: true }) preserves unsent draft and quote, forwarding uiAction without slash-skill parsing', () => {
  const aiPanelSrc = readFrontend('src/aiPanel/aiPanel.js')
  assert.match(aiPanelSrc, /const promptOverride = opts\.promptOverride \?\? null/)
  assert.match(aiPanelSrc, /if \(promptOverride == null && opts\.question != null\) \{ input\.value = opts\.question; autosize\(\) \}/)
  assert.match(aiPanelSrc, /if \(opts\.send\) await send\(\{ promptOverride, uiAction: opts\.uiAction \|\| null \}\)/)
  assert.match(
    aiPanelSrc,
    /if \(promptOverride == null\) \{\s*if \(quote && adapter\.applyQuote\)[\s\S]*?state\.clearQuote\(\)\s*input\.value = ''\s*autosize\(\)\s*activeSkills\.clear\(\)\s*renderChips\(\)\s*\}/,
  )
  assert.match(aiPanelSrc, /newConversation\(target, \{ preserveDraft = false \} = \{\}\)/)
  assert.match(aiPanelSrc, /if \(!preserveDraft\) \{\s*input\.value = ''\s*autosize\(\)\s*\}/)
})

test('aiChatsPage guards stale artifact list/search races, reconciles selectedArtifactDetail, preserves draft on handoff, and gates PNG export', () => {
  const src = readFrontend('src/pages/aiChatsPage.js')
  assert.match(src, /let artifactListGeneration = 0/)
  assert.match(src, /let artifactSearchGeneration = 0/)
  assert.match(src, /const modeSnapshot = page\.mode/)
  assert.match(src, /listGen !== artifactListGeneration \|\| page\.mode !== modeSnapshot/)
  assert.match(src, /searchGen !== artifactSearchGeneration \|\| page\.mode !== modeSnapshot/)
  assert.match(src, /function reconcileSelectedArtifactDetail\(/)
  assert.match(src, /reconcileSelectedArtifactDetail\(\{ preserveMissing: preserveStage \}\)/)
  assert.match(src, /reconcileSelectedArtifactDetail\(\{ preserveMissing: false \}\)/)
  assert.match(src, /if \(targetDocId && page\.artifactPapers\[targetDocId\]\)/)
  assert.match(src, /t\('library:search\.noResults', \{ query: artifactQuery\.trim\(\) \}\)/)
  assert.match(src, /const titleText = artifact\.title \|\| t\('chat:artifacts\.untitled'\)/)
  assert.match(src, /promptOverride: built\.promptText/)
  assert.match(src, /inlinePanel\.newConversation\(target, \{ preserveDraft: true \}\)/)
  assert.match(src, /canExportPngForArtifact\(artifact\)/)
  assert.match(src, /canExportPngForArtifact\(detail\)/)
  assert.match(src, /pngDisabled: !canExportPngForArtifact\(item\.artifact\)/)
})
