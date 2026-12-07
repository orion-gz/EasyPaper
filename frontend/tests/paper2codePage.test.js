import test from 'node:test'
import assert from 'node:assert/strict'
import {
  renderPaper2CodePage,
  resumePaper2CodePage,
  flushPaper2CodePage,
  safeGithubHref,
  isValidPublicGithubRepoUrl,
  computePreGenLanguageDisabled,
  derivePageViewMode,
  buildDownloadFilename,
  resolveGenerationModelInitial,
  persistGenerationModel,
} from '../src/pages/paper2codePage.js'

function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)) },
    removeItem: (k) => { map.delete(k) },
  }
}

test('page controller exports expected lifecycle functions', () => {
  assert.equal(typeof renderPaper2CodePage, 'function')
  assert.equal(typeof resumePaper2CodePage, 'function')
  assert.equal(typeof flushPaper2CodePage, 'function')
})

test('safeGithubHref allows only valid https://github.com URLs and rejects XSS schemes', () => {
  assert.equal(safeGithubHref('https://github.com/pytorch/pytorch'), 'https://github.com/pytorch/pytorch')
  assert.equal(
    safeGithubHref('https://github.com/org/repo/blob/main/src/attn.py#L42-L78'),
    'https://github.com/org/repo/blob/main/src/attn.py#L42-L78',
  )
  assert.equal(safeGithubHref('javascript:alert(1)'), null)
  assert.equal(safeGithubHref('http://github.com/org/repo'), null)
  assert.equal(safeGithubHref('https://evil.example.com/org/repo'), null)
  assert.equal(safeGithubHref('https://github.com/only-owner'), null)
  assert.equal(safeGithubHref(''), null)
  assert.equal(safeGithubHref(null), null)
})

test('isValidPublicGithubRepoUrl validates root owner/repo URLs strictly', () => {
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/karpathy/nanoGPT'), true)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/karpathy/nanoGPT.git'), true)
  assert.equal(isValidPublicGithubRepoUrl('https://github.com/karpathy/nanoGPT/blob/main/model.py'), false)
  assert.equal(isValidPublicGithubRepoUrl('http://github.com/karpathy/nanoGPT'), false)
  assert.equal(isValidPublicGithubRepoUrl('https://gitlab.com/user/repo'), false)
  assert.equal(isValidPublicGithubRepoUrl('not a url'), false)
})

test('computePreGenLanguageDisabled disables language selector only when targeting public GitHub repo', () => {
  // Detected repo + forceAiOnly=false -> disabled
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: ['https://github.com/org/repo'] },
      manualRepoUrl: '',
      forceAiOnly: false,
      processingPolicy: 'inherit',
    }),
    true,
  )

  // Manual repo URL + forceAiOnly=false -> disabled
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: [] },
      manualRepoUrl: 'https://github.com/org/manual',
      forceAiOnly: false,
      processingPolicy: 'inherit',
    }),
    true,
  )

  // Toggling forceAiOnly=true re-enables language selector immediately
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: ['https://github.com/org/repo'] },
      manualRepoUrl: 'https://github.com/org/manual',
      forceAiOnly: true,
      processingPolicy: 'inherit',
    }),
    false,
  )

  // No repo URL -> AI fallback uses language selector (enabled)
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: [] },
      manualRepoUrl: '',
      forceAiOnly: false,
      processingPolicy: 'inherit',
    }),
    false,
  )

  // local_only privacy policy skips GitHub lookup -> language selector enabled
  assert.equal(
    computePreGenLanguageDisabled({
      eligibility: { detected_repos: ['https://github.com/org/repo'] },
      manualRepoUrl: '',
      forceAiOnly: false,
      processingPolicy: 'local_only',
    }),
    false,
  )
})

test('derivePageViewMode selects empty, pregen, progress, or workspace accurately', () => {
  assert.equal(derivePageViewMode({ selectedDocId: null }), 'empty')

  // Paper selected with no project yet -> Pre-Generation Confirmation (never auto-generating)
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: { project: null, concepts: [] },
    }),
    'pregen',
  )

  // Reconnected generating project -> Progress view
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'generating' },
        concepts: [],
        progress: { status: 'generating', kind: 'paper2code_generate' },
      },
    }),
    'progress',
  )

  // Full example synthesis keeps 3-pane workspace visible while running inline
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'ready' },
        concepts: [{ id: 'c1', title: 'Attention' }],
        progress: { status: 'generating', kind: 'paper2code_full_example' },
      },
      isStreamingProgress: true,
      activeRunKind: 'paper2code_full_example',
    }),
    'workspace',
  )

  // Ready project with concepts -> 3-pane workspace
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'ready' },
        concepts: [{ id: 'c1', title: 'Attention' }],
      },
    }),
    'workspace',
  )

  // Configure mode returns to Pre-Generation Confirmation even when project exists
  assert.equal(
    derivePageViewMode({
      selectedDocId: 'doc-1',
      projectState: {
        project: { status: 'ready' },
        concepts: [{ id: 'c1', title: 'Attention' }],
      },
      showConfigure: true,
    }),
    'pregen',
  )
})

test('buildDownloadFilename maps language extensions and sanitizes paper titles', () => {
  assert.equal(buildDownloadFilename('Attention Is All You Need!', 'python'), 'attention-is-all-you-need-example.py')
  assert.equal(buildDownloadFilename('Fast Kernel', 'cuda'), 'fast-kernel-example.cu')
  assert.equal(buildDownloadFilename('논문 제목', 'rust'), 'paper2code-example.rs')
})

test('generation model persistence uses dedicated Paper2Code key with host default fallback', () => {
  const storage = createMemoryStorage()
  const initial = resolveGenerationModelInitial({
    storage,
    getDefaultGenerationModel: () => ({ provider: 'openai', model: 'gpt-5', effort: 'high' }),
  })
  assert.deepEqual(initial, { provider: 'openai', model: 'gpt-5', effort: 'high' })

  persistGenerationModel({
    storage,
    selection: { provider: 'claude', model: 'claude-opus-4-7', effort: 'max' },
  })

  const restored = resolveGenerationModelInitial({
    storage,
    getDefaultGenerationModel: () => ({ provider: 'openai', model: 'gpt-5', effort: 'low' }),
  })
  assert.deepEqual(restored, { provider: 'claude', model: 'claude-opus-4-7', effort: 'max' })
})
