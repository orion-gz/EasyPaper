/**
 * Paper2Code 3-Pane Page Controller (#page-paper2code).
 *
 * Bridges paper theory and verified concept-by-concept implementations in
 * Research Mode: searchable paper picker, pre-generation confirmation (never
 * auto-generating), reconnectable 4-stage SSE generation progress, 3-pane code
 * walkthrough with CodeMirror 6 + line comments, on-demand full runnable example,
 * and reused dual-grounded AI Assistant pane.
 */

import { copyActionIconHtml, copyTextWithFeedback } from '../citationCopy.js'
import { icon } from '../icons.js'
import { skel, skeletonLabel } from '../statusState.js'
import { t, getLocale, errorMessage } from '../i18n.js'
import { formatTranslationHtml } from '../textFormat.js'
import {
  fetchPaper2CodePapersAPI,
  fetchPaper2CodeEligibilityAPI,
  fetchPaper2CodeProjectAPI,
  streamPaper2CodeGenerateAPI,
  streamPaper2CodeFullExampleAPI,
  subscribePaper2CodeEventsAPI,
  cancelPaper2CodeTaskAPI,
  saveConceptCodeAPI,
  saveFullExampleCodeAPI,
  createCommentAPI,
  updateCommentAPI,
  deleteCommentAPI,
} from '../paper2code/paper2codeApi.js'
import {
  LANGUAGE_OPTIONS,
  getLanguageOption,
  isConceptDirty,
  isProjectStale,
  hasUserWork,
  filterPapers,
  commentsForTarget,
} from '../paper2code/paper2codeModel.js'
import { createPaper2CodeEditor } from '../paper2code/paper2codeEditor.js'
import { fitsKeepalive } from '../keepalive.js'
import { PAPER2CODE_DOC_HANDOFF_KEY, buildPaper2CodeRoute } from '../paper2code/paper2codeNav.js'

const P2C_GEN_MODEL_KEY = 'easypaper_paper2code_gen_model'
const P2C_NAV_OPEN_KEY = 'easypaper_paper2code_nav_open'

const GITHUB_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/

let activeController = null

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Render AI-written prose (summaries, verification notes) with LaTeX and inline code.
 * Code spans are split off first so a `$` inside code is never read as math.
 */
export function renderProseHtml(text) {
  return String(text ?? '')
    .split(/`([^`\n]+)`/)
    .map((part, i) => (i % 2 ? `<code>${escapeHtml(part)}</code>` : formatTranslationHtml(part)))
    .join('')
}

/**
 * Validate and normalize an external `https://github.com/<owner>/<repo>...` link
 * so untrusted PDF or backend URLs can never emit `javascript:` or non-GitHub hrefs.
 */
export function safeGithubHref(rawUrl) {
  if (typeof rawUrl !== 'string') return null
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
      return null
    }
    if (parsed.username || parsed.password || parsed.port) {
      return null
    }
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (segments.length < 2) return null
    if (segments[0] === '.' || segments[0] === '..' || segments[1] === '.' || segments[1] === '..') {
      return null
    }
    if (!GITHUB_SEGMENT_RE.test(segments[0]) || !GITHUB_SEGMENT_RE.test(segments[1])) {
      return null
    }
    return parsed.href
  } catch {
    return null
  }
}

/**
 * Validate whether a user-entered manual URL points to a public `https://github.com/owner/repo` root.
 */
export function isValidPublicGithubRepoUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
      return false
    }
    if (parsed.username || parsed.password || parsed.port) {
      return false
    }
    const segments = parsed.pathname.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(Boolean)
    if (segments.length !== 2) return false
    if (segments[0] === '.' || segments[0] === '..' || segments[1] === '.' || segments[1] === '..') {
      return false
    }
    return GITHUB_SEGMENT_RE.test(segments[0]) && GITHUB_SEGMENT_RE.test(segments[1])
  } catch {
    return false
  }
}

/**
 * Determine whether the Pre-Generation Language Selector must be disabled
 * because generation targets an official public GitHub repository verbatim.
 */
export function computePreGenLanguageDisabled({
  eligibility = null,
  manualRepoUrl = '',
  forceAiOnly = false,
  processingPolicy = 'inherit',
} = {}) {
  if (processingPolicy === 'local_only') return false
  if (forceAiOnly) return false
  const detectedRepos = Array.isArray(eligibility?.detected_repos) ? eligibility.detected_repos : []
  const hasDetected = detectedRepos.some((url) => Boolean(safeGithubHref(url)))
  const hasManual = String(manualRepoUrl || '').trim().length > 0
  return hasDetected || hasManual
}

/**
 * Derive which top-level view (`empty`, `pregen`, `progress`, `workspace`) to display.
 */
export function derivePageViewMode({
  selectedDocId = null,
  projectState = null,
  isStreamingProgress = false,
  activeRunKind = 'paper2code_generate',
  showConfigure = false,
} = {}) {
  if (!selectedDocId) return 'empty'
  const project = projectState?.project || null
  const concepts = Array.isArray(projectState?.concepts) ? projectState.concepts : []
  const progressStatus = projectState?.progress?.status
  const projectGenerating = project?.status === 'generating' || progressStatus === 'generating'
  const runningKind = projectState?.progress?.kind || activeRunKind || 'paper2code_generate'

  if ((isStreamingProgress || projectGenerating) && runningKind !== 'paper2code_full_example') {
    return 'progress'
  }
  if (showConfigure || !project || concepts.length === 0) {
    return 'pregen'
  }
  return 'workspace'
}

/**
 * Build a safe single-file download name for the generated full runnable example.
 */
export function buildDownloadFilename(title, language) {
  const opt = getLanguageOption(language)
  const rawSlug = String(title || 'paper2code')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const base = rawSlug || 'paper2code'
  return `${base}-example.${opt.ext}`
}

/**
 * Classify the terminal SSE outcome (`complete`, `cancelled`, `failed`, or `eof`
 * when a stream ends without an explicit terminal event).
 */
export function classifyTerminalSseOutcome(terminalEvent) {
  const type = terminalEvent?.type ?? null
  if (type === 'complete') return { status: 'complete', event: terminalEvent }
  if (type === 'cancelled') return { status: 'cancelled', event: terminalEvent }
  if (type === 'failed' || type === 'error') return { status: 'failed', event: terminalEvent }
  return { status: 'eof', event: null }
}

/**
 * Resolve the failure banner error string while suppressing benign `'cancelled'`
 * state persisted when a user cancels a first-time generation.
 */
export function resolveFailureBannerError({ lastRunError = null, project = null } = {}) {
  const normalizedLast = typeof lastRunError === 'string' ? lastRunError.trim() : ''
  if (normalizedLast && normalizedLast.toLowerCase() !== 'cancelled') {
    return normalizedLast
  }
  if (typeof project?.error === 'string') {
    const normalizedProj = project.error.trim()
    if (normalizedProj && normalizedProj.toLowerCase() !== 'cancelled') {
      return normalizedProj
    }
  }
  return null
}

/**
 * Determine whether regenerating the Full Runnable Example requires user confirmation
 * because persisted edits, unsaved live editor changes, or comments would be lost.
 */
export function shouldConfirmFullExampleRegenerate({
  project = null,
  comments = [],
  activeTargetType = 'concept',
  dirtyLive = false,
} = {}) {
  if (activeTargetType === 'full_example' && dirtyLive) return true
  if (isFullExampleDirty(project)) return true
  return commentsForTarget(comments, 'full_example').length > 0
}

function safeStorageGet(storage, key) {
  try {
    return storage?.getItem?.(key) ?? null
  } catch {
    return null
  }
}

function safeStorageSet(storage, key, value) {
  try {
    storage?.setItem?.(key, value)
  } catch {}
}

function safeStorageRemove(storage, key) {
  try {
    storage?.removeItem?.(key)
  } catch {}
}

/**
 * The generation model is the host's Paper2Code setting. localStorage keeps the last selection
 * with its reasoning effort, which settings do not store: it is used whole when it names the
 * same model as the setting (or there is no setting), else only the setting is used.
 */
export function resolveGenerationModelInitial({ storage, getDefaultGenerationModel } = {}) {
  let saved = null
  try {
    const parsed = JSON.parse(safeStorageGet(storage, P2C_GEN_MODEL_KEY) || 'null')
    if (parsed && typeof parsed === 'object' && parsed.provider) {
      saved = {
        provider: String(parsed.provider),
        model: parsed.model ? String(parsed.model) : '',
        effort: parsed.effort != null && parsed.effort !== '' ? String(parsed.effort) : null,
      }
    }
  } catch {
    // Ignore a malformed storage entry.
  }
  const def = typeof getDefaultGenerationModel === 'function' ? getDefaultGenerationModel() : null
  if (!def?.provider) return saved || { provider: 'antigravity', model: '', effort: null }
  const setting = { provider: String(def.provider), model: def.model ? String(def.model) : '' }
  if (saved && saved.provider === setting.provider && saved.model === setting.model) return saved
  return { ...setting, effort: def.effort != null && def.effort !== '' ? String(def.effort) : null }
}

/**
 * Persist Paper2Code's generation model/effort selection under its dedicated localStorage key.
 */
export function persistGenerationModel({ storage, selection } = {}) {
  if (!selection || !selection.provider) return
  safeStorageSet(
    storage,
    P2C_GEN_MODEL_KEY,
    JSON.stringify({
      provider: String(selection.provider),
      model: selection.model ? String(selection.model) : '',
      effort: selection.effort != null && selection.effort !== '' ? String(selection.effort) : null,
    }),
  )
}

function resolveSafeErrorText(rawValue, fallbackText) {
  const text = typeof rawValue === 'string' ? rawValue.trim() : ''
  if (!text) return fallbackText
  if (getLocale() !== 'ko' && /[가-힣]/.test(text)) return fallbackText
  return text
}

function resolveTaskErrorMessage(errOrEvent, fallbackText) {
  if (!errOrEvent) return fallbackText
  if (typeof errOrEvent === 'string') {
    const mapped = t(`errors:${errOrEvent}`)
    if (mapped) return mapped
    return resolveSafeErrorText(errOrEvent, fallbackText)
  }
  const code = errOrEvent.error_code || errOrEvent.code
  if (code) {
    const resolved = errorMessage({ code, params: errOrEvent.params, fallback: errOrEvent.fallback }, '')
    if (resolved) return resolved
  }
  const raw = errOrEvent.error || errOrEvent.message
  if (typeof raw === 'string' && /^[a-z0-9_]+$/i.test(raw.trim())) {
    const mapped = t(`errors:${raw.trim()}`)
    if (mapped) return mapped
  }
  return resolveSafeErrorText(raw, fallbackText)
}

function getEditorLabels() {
  return {
    addComment: t('paper2code:editor.addComment'),
    gutterAddTitle: t('paper2code:editor.gutterAddTitle'),
    edit: t('paper2code:editor.edit'),
    delete: t('paper2code:editor.delete'),
    save: t('paper2code:editor.save'),
    cancel: t('paper2code:editor.cancel'),
    askAi: t('paper2code:editor.askAi'),
    commentPlaceholder: t('paper2code:editor.commentPlaceholder'),
    linePrefix: t('paper2code:editor.linePrefix'),
    commentAria: t('paper2code:editor.commentAria'),
    keyLineLabel: t('paper2code:editor.keyLineLabel'),
  }
}

function getVerificationLabel(status) {
  switch (status) {
    case 'warning':
      return t('paper2code:verify.warning')
    case 'discrepancy':
      return t('paper2code:verify.discrepancy')
    default:
      return t('paper2code:verify.verified')
  }
}

function getVerificationCategoryLabel(category) {
  switch (String(category || '').toLowerCase()) {
    case 'equation':
      return t('paper2code:verify.category.equation')
    case 'shape':
      return t('paper2code:verify.category.shape')
    case 'missing_step':
      return t('paper2code:verify.category.missing_step')
    case 'syntax':
      return t('paper2code:verify.category.syntax')
    case 'practical_difference':
      return t('paper2code:verify.category.practical_difference')
    case 'runnable':
      return t('paper2code:verify.category.runnable')
    case 'provenance':
      return t('paper2code:verify.category.provenance')
    default:
      return t('paper2code:verify.category.general')
  }
}

function getVerificationIconName(status) {
  if (status === 'warning' || status === 'discrepancy') return 'alertTriangle'
  return 'checkCircle'
}

function formatStageLabel(stage, kind, sourceType, forceAiOnly) {
  if (kind === 'paper2code_full_example') {
    if (stage === 'repairing') return t('paper2code:progress.stage.repairing')
    if (stage === 'verifying') return t('paper2code:progress.stage.fullExampleVerify')
    if (stage === 'queued') return t('paper2code:progress.stage.queued')
    return t('paper2code:progress.stage.fullExampleExtract')
  }
  switch (stage) {
    case 'queued':
      return t('paper2code:progress.stage.queued')
    case 'discovering_repo':
      return t('paper2code:progress.stage.discovering_repo')
    case 'fetching_files':
      return t('paper2code:progress.stage.fetching_files')
    case 'extracting_concepts':
      return (sourceType === 'ai_generated' || forceAiOnly)
        ? t('paper2code:progress.stage.analyzing_paper')
        : t('paper2code:progress.stage.extracting_concepts')
    case 'verifying':
      return t('paper2code:progress.stage.verifying')
    case 'repairing':
      return t('paper2code:progress.stage.repairing')
    default:
      return t('paper2code:progress.stage.queued')
  }
}

function isFullExampleDirty(project) {
  if (!project || project.full_example_user_code == null) return false
  return project.full_example_user_code !== (project.full_example_code ?? '')
}

function getPaperBadges(paper) {
  const badges = []
  if (paper.project_status === 'generating') {
    badges.push({ kind: 'generating', label: t('paper2code:paperStatus.generating') })
  } else if (paper.has_project) {
    badges.push({ kind: 'generated', label: t('paper2code:paperStatus.generated') })
  }
  const hasGithub = Boolean(paper.repo_url) || (Array.isArray(paper.detected_repos) && paper.detected_repos.length > 0)
  if (hasGithub) {
    badges.push({ kind: 'github', label: t('paper2code:paperStatus.officialGithub') })
  }
  if (paper.eligible === true) {
    badges.push({ kind: 'eligible', label: t('paper2code:paperStatus.eligible') })
  } else if (paper.eligible === false) {
    badges.push({ kind: 'ineligible', label: t('paper2code:paperStatus.ineligible') })
  } else {
    badges.push({ kind: 'pending', label: t('paper2code:paperStatus.pending') })
  }
  return badges
}

/**
 * Flush any pending debounced CodeMirror edit save before switching away from Paper2Code.
 */
export async function flushPaper2CodePage() {
  await activeController?.flushSave?.()
}

/** Follow a change of the Paper2Code model setting made outside the page. */
export function setPaper2CodeGenerationModel(selection) {
  activeController?.setGenerationModel?.(selection)
}

/** The selected paper and the code on screen, for the AI panel; null with no paper. */
export function getPaper2CodeAiContext() {
  return activeController?.getAiContext?.() || null
}

export function getPaper2CodeSelectedDocId() {
  return activeController?.getSelectedDocId?.() || null
}

export async function focusPaper2CodeTarget(docId, targetType = null) {
  return activeController?.focusTarget?.(docId, targetType)
}

/**
 * Resume an already-mounted Paper2Code workspace without resetting editor scroll or state,
 * while still honoring new `easypaper_paper2code_doc` handoffs and refreshing the paper list.
 */
export async function resumePaper2CodePage(host = {}) {
  const doc = globalThis.document
  const root = doc?.getElementById?.('page-paper2code')
  if (!root) return
  if (activeController && activeController.root === root) {
    activeController.updateHost(host)
    await activeController.resume()
    return
  }
  await renderPaper2CodePage(host)
}

/**
 * Mount or refresh the Paper2Code 3-pane workspace page inside `#page-paper2code`.
 */
export async function renderPaper2CodePage(host = {}) {
  if (typeof globalThis.document !== 'undefined') {
    await import('../styles/paper2code.css').catch(() => {})
  }
  const doc = globalThis.document
  const root = doc?.getElementById?.('page-paper2code')
  if (!root) return

  if (activeController && activeController.root === root) {
    activeController.updateHost(host)
    await activeController.init()
    return
  }

  activeController?.destroy?.()
  activeController = mountPaper2CodePage(root, host)
  await activeController.init()
}

const SAVE_RETRY_MS = 5000
const SSE_RECONNECT_MS = 2000

const docOfRoute = (route) => new URLSearchParams(String(route || '').split('?')[1] || '').get('doc')

function mountPaper2CodePage(root, initialHost) {
  const doc = root.ownerDocument || globalThis.document
  const storage = globalThis.localStorage
  const session = globalThis.sessionStorage

  let host = initialHost || {}
  let destroyed = false
  let papers = []
  let selectedDocId = null
  let projectState = null
  let loadSequence = 0
  let dropdownOpen = false
  let kebabOpen = false
  let paperSearchQuery = ''
  let activeTarget = { type: 'concept', conceptId: null }
  let showConfigure = false
  let verifyDetailsExpanded = false
  let repoFilesExpanded = false
  let commentsMenuOpen = false
  let navOpen = safeStorageGet(storage, P2C_NAV_OPEN_KEY) !== 'false'
  let saveState = 'saved' // saved | saving | error
  let pendingSavePromise = null
  let dirtyLive = false
  let selectionSnapshot = { code: '', lineStart: 1, lineEnd: 1 }

  // Generation model: the Paper2Code setting, plus the effort kept in localStorage
  let generationModel = resolveGenerationModelInitial({
    storage,
    getDefaultGenerationModel: () => host.getDefaultGenerationModel?.(),
  })

  // Pre-generation form state (reset when switching papers)
  let preGen = {
    manualRepoUrl: '',
    forceAiOnly: false,
    language: 'python',
    framework: '',
    overrideIneligible: false,
    languageTouched: false,
  }
  let includeUserEditsFullEx = false

  // Active SSE stream state
  let streamAbortController = null
  let isStreamingProgress = false
  let progressState = {
    kind: 'paper2code_generate',
    stage: 'queued',
    step: 0,
    totalSteps: 4,
    sourceType: null,
    warnings: [],
    cancelling: false,
  }
  let lastRunError = null

  // Child controllers
  let topbarModelPicker = null
  let pregenModelPicker = null
  let editor = null

  function toast(msg, kind = 'info') {
    if (destroyed) return
    host.showToast?.(msg, kind)
  }

  async function confirmDialog(message, opts = {}) {
    if (typeof host.showCustomConfirm === 'function') {
      return Boolean(await host.showCustomConfirm(message, opts))
    }
    if (typeof globalThis.confirm === 'function') {
      return Boolean(globalThis.confirm(message))
    }
    return true
  }

  // ── Base Shell Markup ───────────────────────────────────────────────────
  root.innerHTML = `
    <div class="p2c-shell">
      <header class="p2c-topbar" role="toolbar" aria-label="${escapeHtml(t('paper2code:topbar.aria'))}">
        <div class="p2c-topbar-left">
          <button type="button" class="p2c-icon-btn" id="p2c-nav-toggle-btn" title="${escapeHtml(t('paper2code:topbar.toggleNav'))}" aria-label="${escapeHtml(t('paper2code:topbar.toggleNav'))}">
            ${icon('panelLeft', 16)}
          </button>
          <div class="p2c-paper-picker" id="p2c-paper-picker">
            <button type="button" class="p2c-paper-picker-btn" id="p2c-paper-picker-btn" aria-haspopup="listbox" aria-expanded="false" aria-label="${escapeHtml(t('paper2code:topbar.selectPaperAria'))}">
              <span class="p2c-paper-picker-label" id="p2c-paper-picker-label">${escapeHtml(t('paper2code:topbar.selectPaper'))}</span>
              <span class="p2c-caret">${icon('chevronDown', 13)}</span>
            </button>
            <div class="p2c-paper-dropdown hidden" id="p2c-paper-dropdown">
              <div class="p2c-paper-search-wrap">
                <span class="p2c-paper-search-icon">${icon('search', 14)}</span>
                <input type="search" class="p2c-paper-search-input" id="p2c-paper-search-input" placeholder="${escapeHtml(t('paper2code:topbar.searchPlaceholder'))}" aria-label="${escapeHtml(t('paper2code:topbar.searchPlaceholder'))}" />
              </div>
              <div class="p2c-paper-list" id="p2c-paper-list" role="listbox"></div>
            </div>
          </div>
          <div class="p2c-topbar-meta" id="p2c-topbar-pills"></div>
        </div>
        <div class="p2c-topbar-right">
          <button type="button" class="p2c-action-pill p2c-action-pill-ai ai-action-btn" id="p2c-generate-btn">
            ${icon('code2', 14)}
            <span id="p2c-generate-btn-label">${escapeHtml(t('paper2code:topbar.generate'))}</span>
          </button>
          <div class="p2c-kebab-wrap" id="p2c-kebab-wrap">
            <button type="button" class="p2c-icon-btn p2c-kebab-trigger" id="p2c-kebab-btn" title="${escapeHtml(t('paper2code:topbar.menuOpen'))}" aria-label="${escapeHtml(t('paper2code:topbar.menuOpen'))}" aria-haspopup="dialog" aria-expanded="false" aria-controls="p2c-kebab-menu">
              ${icon('moreVertical', 16)}
            </button>
            <div class="p2c-kebab-menu hidden" id="p2c-kebab-menu" role="dialog" aria-modal="false" aria-label="${escapeHtml(t('paper2code:topbar.menuOpen'))}">
              <div class="p2c-kebab-section">
                <div class="p2c-kebab-section-title" id="p2c-kebab-ai-title" role="presentation">${escapeHtml(t('paper2code:topbar.menuAiModel'))}</div>
                <div class="p2c-kebab-ai-block">
                  <div class="p2c-topbar-model-picker" id="p2c-topbar-model-picker" title="${escapeHtml(t('paper2code:topbar.modelPickerTitle'))}" aria-label="${escapeHtml(t('paper2code:topbar.modelPickerTitle'))}">
                    <div id="p2c-topbar-model-picker-mount"></div>
                  </div>
                </div>
              </div>
              <div class="p2c-kebab-divider"></div>
              <div class="p2c-kebab-section">
                <div class="p2c-kebab-section-title" id="p2c-kebab-actions-title" role="presentation">${escapeHtml(t('paper2code:topbar.menuActions'))}</div>
                <button type="button" class="p2c-kebab-item" id="p2c-full-example-btn">
                  ${icon('play', 15)}
                  <span class="p2c-kebab-item-label">${escapeHtml(t('paper2code:topbar.fullExample'))}</span>
                </button>
                <button type="button" class="p2c-kebab-item" id="p2c-refresh-btn">
                  ${icon('refreshCw', 15)}
                  <span class="p2c-kebab-item-label">${escapeHtml(t('paper2code:topbar.refresh'))}</span>
                </button>
                <a class="p2c-kebab-item hidden" id="p2c-kebab-repo-link" target="_blank" rel="noopener noreferrer">
                  ${icon('externalLink', 15)}
                  <span class="p2c-kebab-item-label">${escapeHtml(t('paper2code:topbar.openRepoTitle'))}</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </header>
      <div class="p2c-body">
        <main class="p2c-stage-area" id="p2c-stage-area">
          <div class="p2c-empty-state">
            ${skeletonLabel(t('common:status.loading'))}
            <div class="p2c-empty-card">${skel(54, 54)}${skel('36%', 22)}${skel('62%', 14)}
              <div class="p2c-empty-paper-grid">${`<div class="skel-p2c-card skel-card">${skel('86%', 14)}${skel('40%', 12)}</div>`.repeat(4)}</div>
            </div>
          </div>
        </main>
      </div>
    </div>
  `

  const navToggleBtn = root.querySelector('#p2c-nav-toggle-btn')
  const paperPickerEl = root.querySelector('#p2c-paper-picker')
  const paperPickerBtn = root.querySelector('#p2c-paper-picker-btn')
  const paperPickerLabel = root.querySelector('#p2c-paper-picker-label')
  const paperDropdownEl = root.querySelector('#p2c-paper-dropdown')
  const paperSearchInput = root.querySelector('#p2c-paper-search-input')
  const paperListEl = root.querySelector('#p2c-paper-list')
  const refreshBtn = root.querySelector('#p2c-refresh-btn')
  const topbarPillsEl = root.querySelector('#p2c-topbar-pills')
  const topbarModelPickerEl = root.querySelector('#p2c-topbar-model-picker')
  const topbarModelPickerMountEl = root.querySelector('#p2c-topbar-model-picker-mount')
  const generateBtn = root.querySelector('#p2c-generate-btn')
  const generateBtnLabel = root.querySelector('#p2c-generate-btn-label')
  const fullExampleBtn = root.querySelector('#p2c-full-example-btn')
  const kebabWrapEl = root.querySelector('#p2c-kebab-wrap')
  const kebabBtn = root.querySelector('#p2c-kebab-btn')
  const kebabMenuEl = root.querySelector('#p2c-kebab-menu')
  const kebabAiTitleEl = root.querySelector('#p2c-kebab-ai-title')
  const kebabActionsTitleEl = root.querySelector('#p2c-kebab-actions-title')
  const kebabRepoLinkEl = root.querySelector('#p2c-kebab-repo-link')
  const stageAreaEl = root.querySelector('#p2c-stage-area')

  function syncGenerationModelPickers(source) {
    if (source !== 'topbar') {
      topbarModelPicker?.setValue?.(generationModel.provider, generationModel.model, generationModel.effort)
    }
    if (source !== 'pregen') {
      pregenModelPicker?.setValue?.(generationModel.provider, generationModel.model, generationModel.effort)
    }
  }

  function handleModelChange(source, provider, model, effort) {
    const previous = generationModel
    generationModel = {
      provider: provider || generationModel.provider,
      model: model || '',
      effort: effort ?? null,
    }
    persistGenerationModel({ storage, selection: generationModel })
    syncGenerationModelPickers(source)
    // A pick on the page saves the setting (effort stays here); a settings change (no source) only updates the page.
    const modelChanged = generationModel.provider !== previous.provider || generationModel.model !== previous.model
    if (source && modelChanged) host.onGenerationModelChange?.(generationModel.provider, generationModel.model)
    // Refresh full example target summary if currently showing empty full-example prompt
    const summaryEl = stageAreaEl.querySelector('#p2c-fullex-target-summary')
    if (summaryEl && projectState?.project) {
      const langLabel = getLanguageOption(projectState.project.language).label
      summaryEl.textContent = t('paper2code:fullExample.targetSummary', {
        language: projectState.project.framework ? `${langLabel} · ${projectState.project.framework}` : langLabel,
        model: generationModel.model || generationModel.provider,
      })
    }
  }

  if (typeof host.mountModelPicker === 'function') {
    topbarModelPicker = host.mountModelPicker(topbarModelPickerMountEl, {
      compact: true,
      enableApiEffort: true,
      initialProvider: generationModel.provider,
      initialModel: generationModel.model || undefined,
      initialEffort: generationModel.effort ?? undefined,
      onChange: (provider, model, effort) => handleModelChange('topbar', provider, model, effort),
    })
  }

  function setNavOpen(nextOpen) {
    navOpen = Boolean(nextOpen)
    safeStorageSet(storage, P2C_NAV_OPEN_KEY, navOpen ? 'true' : 'false')
    navToggleBtn.classList.toggle('active', navOpen)
    navToggleBtn.setAttribute('aria-pressed', String(navOpen))
    const leftPane = stageAreaEl.querySelector('.p2c-left-pane')
    if (leftPane) leftPane.classList.toggle('collapsed', !navOpen)
  }

  setNavOpen(navOpen)

  // ── Save & Lifecycle Cleanup Helpers ────────────────────────────────────
  function abortActiveStream() {
    if (streamAbortController) {
      streamAbortController.abort()
      streamAbortController = null
    }
    isStreamingProgress = false
  }

  function destroyEditor() {
    if (editor) {
      editor.destroy()
      editor = null
    }
  }

  function destroyPregenPicker() {
    if (pregenModelPicker) {
      pregenModelPicker.destroy?.()
      pregenModelPicker = null
    }
  }

  async function flushActiveEditorSave() {
    editor?.flush?.()
    if (pendingSavePromise) {
      try {
        await pendingSavePromise
      } catch {
        // Error toast already surfaced inside save handler.
      }
    }
  }

  // ── Target Resolution ───────────────────────────────────────────────────
  function getActiveConcept() {
    const concepts = projectState?.concepts || []
    if (!concepts.length || activeTarget.type === 'full_example') return null
    return concepts.find((c) => c.id === activeTarget.conceptId) || concepts[0] || null
  }

  function getActiveTargetData() {
    const project = projectState?.project
    const comments = projectState?.comments || []
    if (!project) return null
    if (activeTarget.type === 'full_example') {
      const lang = project.full_example_language || project.language || 'python'
      const orig = project.full_example_code ?? ''
      const user = project.full_example_user_code
      return {
        type: 'full_example',
        conceptId: null,
        title: t('paper2code:fullExample.title'),
        language: lang,
        originalCode: orig,
        userCode: user,
        code: user != null ? user : orig,
        dirty: isFullExampleDirty(project),
        keyLines: [],
        comments: commentsForTarget(comments, 'full_example'),
      }
    }
    const concept = getActiveConcept()
    if (!concept) return null
    const orig = concept.original_code ?? ''
    const user = concept.user_code
    return {
      type: 'concept',
      conceptId: concept.id,
      concept,
      title: concept.title,
      language: project.language || 'python',
      originalCode: orig,
      userCode: user,
      code: user != null ? user : orig,
      dirty: isConceptDirty(concept),
      keyLines: Array.isArray(concept.key_lines) ? concept.key_lines : [],
      comments: commentsForTarget(comments, 'concept', concept.id),
    }
  }

  // The AI panel's view of this page: the selected paper and the code on screen.
  function getAiContext() {
    if (!selectedDocId) return null
    const target = getActiveTargetData()
    return {
      docId: selectedDocId,
      title: papers.find((p) => p.doc_id === selectedDocId)?.title || projectState?.document?.title || selectedDocId,
      targetType: target?.type || 'concept',
      conceptId: target?.conceptId || null,
      scope: target?.title || '',
      totalPages: projectState?.document?.total_pages || null,
    }
  }

  // ── Topbar Rendering ────────────────────────────────────────────────────
  function renderTopbarState() {
    const selectedPaper = papers.find((p) => p.doc_id === selectedDocId) || null
    const project = projectState?.project || null
    const concepts = projectState?.concepts || []
    const hasProject = Boolean(project && concepts.length > 0)
    const viewMode = derivePageViewMode({
      selectedDocId,
      projectState,
      isStreamingProgress,
      activeRunKind: progressState.kind,
      showConfigure,
    })

    // Paper picker trigger label
    if (selectedPaper || projectState?.document) {
      const titleText = selectedPaper?.title
        || projectState?.document?.title
        || selectedPaper?.filename
        || selectedDocId
      paperPickerLabel.textContent = titleText
      paperPickerBtn.title = titleText
    } else {
      paperPickerLabel.textContent = t('paper2code:topbar.selectPaper')
      paperPickerBtn.title = t('paper2code:topbar.selectPaperAria')
    }

    // Subtle inline source & language metadata (mirrors whiteboard save-status weight)
    topbarPillsEl.replaceChildren()
    const safeRepoHref = (project && project.source_type === 'official_github')
      ? safeGithubHref(project.repo_url)
      : null
    if (kebabRepoLinkEl) {
      if (safeRepoHref && (hasProject || project?.status === 'ready')) {
        kebabRepoLinkEl.href = safeRepoHref
        kebabRepoLinkEl.classList.remove('hidden')
      } else {
        kebabRepoLinkEl.classList.add('hidden')
      }
    }

    if (project && (hasProject || project.status === 'ready')) {
      const sourceText = project.source_type === 'official_github'
        ? t('paper2code:topbar.sourceGithub')
        : t('paper2code:topbar.sourceAi')
      const activeLang = (activeTarget.type === 'full_example' && project.full_example_language)
        ? project.full_example_language
        : project.language
      const langOpt = getLanguageOption(activeLang)
      const langText = (activeTarget.type !== 'full_example' && project.framework)
        ? `${langOpt.label} · ${project.framework}`
        : langOpt.label

      const sourceSpan = doc.createElement('span')
      sourceSpan.className = 'p2c-topbar-meta-text'
      sourceSpan.textContent = `${sourceText} · ${langText}`
      topbarPillsEl.append(sourceSpan)

      if (safeRepoHref) {
        const link = doc.createElement('a')
        link.className = 'p2c-topbar-meta-link'
        link.href = safeRepoHref
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        link.title = t('paper2code:topbar.openRepoTitle')
        link.setAttribute('aria-label', t('paper2code:topbar.openRepoTitle'))
        link.innerHTML = icon('externalLink', 12)
        topbarPillsEl.append(link)
      }
    }

    // Action buttons
    generateBtnLabel.textContent = hasProject
      ? t('paper2code:topbar.regenerate')
      : t('paper2code:topbar.generate')

    const busy = isStreamingProgress || project?.status === 'generating'
    generateBtn.disabled = !selectedDocId || busy
    fullExampleBtn.disabled = !selectedDocId || !hasProject || busy
    navToggleBtn.disabled = viewMode !== 'workspace'
    fullExampleBtn.classList.toggle('active', viewMode === 'workspace' && activeTarget.type === 'full_example')
  }

  function renderPaperDropdownList() {
    const matched = filterPapers(papers, paperSearchQuery)
    paperListEl.replaceChildren()

    if (!matched.length) {
      const emptyEl = doc.createElement('div')
      emptyEl.className = 'p2c-paper-list-empty'
      emptyEl.textContent = papers.length === 0
        ? t('paper2code:empty.noPapers')
        : t('paper2code:topbar.noMatchingPapers')
      paperListEl.append(emptyEl)
      return
    }

    for (const paper of matched) {
      const item = doc.createElement('button')
      item.type = 'button'
      item.className = 'p2c-paper-option' + (paper.doc_id === selectedDocId ? ' active' : '')
      item.setAttribute('role', 'option')
      item.setAttribute('aria-selected', String(paper.doc_id === selectedDocId))

      const titleRow = doc.createElement('div')
      titleRow.className = 'p2c-paper-option-title'
      titleRow.textContent = paper.title || paper.filename || paper.doc_id

      const metaRow = doc.createElement('div')
      metaRow.className = 'p2c-paper-option-meta'
      for (const b of getPaperBadges(paper)) {
        const badge = doc.createElement('span')
        badge.className = `p2c-badge p2c-badge-${b.kind}`
        badge.textContent = b.label
        metaRow.append(badge)
      }
      const langId = paper.language || paper.suggested_language
      if (langId) {
        const langBadge = doc.createElement('span')
        langBadge.className = 'p2c-badge p2c-badge-lang'
        const opt = getLanguageOption(langId)
        langBadge.textContent = paper.framework ? `${opt.label} · ${paper.framework}` : opt.label
        metaRow.append(langBadge)
      }

      item.append(titleRow, metaRow)
      item.addEventListener('click', () => {
        setDropdownOpen(false)
        void openPaper(paper.doc_id)
      })
      paperListEl.append(item)
    }
  }

  function closeKebabMenu() {
    if (!kebabOpen && kebabMenuEl.classList.contains('hidden')) return
    kebabOpen = false
    kebabMenuEl.classList.add('hidden')
    kebabBtn.classList.remove('active')
    kebabBtn.setAttribute('aria-expanded', 'false')
    kebabMenuEl.querySelectorAll('.provider-picker.open').forEach((p) => p.classList.remove('open'))
  }

  function setKebabOpen(nextOpen) {
    const shouldOpen = Boolean(nextOpen)
    if (!shouldOpen) {
      closeKebabMenu()
      return
    }
    setDropdownOpen(false)
    kebabOpen = true
    kebabMenuEl.classList.remove('hidden')
    kebabBtn.classList.add('active')
    kebabBtn.setAttribute('aria-expanded', 'true')
  }

  function setDropdownOpen(nextOpen) {
    dropdownOpen = Boolean(nextOpen)
    if (dropdownOpen) closeKebabMenu()
    paperDropdownEl.classList.toggle('hidden', !dropdownOpen)
    paperPickerBtn.classList.toggle('open', dropdownOpen)
    paperPickerBtn.setAttribute('aria-expanded', String(dropdownOpen))
    if (dropdownOpen) {
      renderPaperDropdownList()
      paperSearchInput.focus()
      paperSearchInput.select?.()
    }
  }

  // ── View Rendering: Home (analyses so far, then papers to start from) ───
  function renderEmptyView() {
    destroyEditor()
    destroyPregenPicker()
    stageAreaEl.replaceChildren()

    const wrap = doc.createElement('div')
    wrap.className = 'p2c-empty-state'

    const card = doc.createElement('div')
    card.className = 'p2c-empty-card'

    const iconWrap = doc.createElement('div')
    iconWrap.className = 'p2c-empty-icon'
    iconWrap.innerHTML = icon('code2', 28)

    const h2 = doc.createElement('h2')
    h2.className = 'p2c-empty-title'
    h2.textContent = t('paper2code:empty.title')

    const subtitle = doc.createElement('p')
    subtitle.className = 'p2c-empty-subtitle'
    subtitle.textContent = t('paper2code:empty.subtitle')

    card.append(iconWrap, h2, subtitle)

    const isAnalysis = (paper) => paper.has_project || paper.project_status === 'generating'
    const appendSection = (label, list) => {
      const labelEl = doc.createElement('div')
      labelEl.className = 'p2c-empty-list-label'
      labelEl.textContent = label
      const grid = doc.createElement('div')
      grid.className = 'p2c-empty-paper-grid'
      for (const paper of list) {
        const btn = doc.createElement('button')
        btn.type = 'button'
        btn.className = 'p2c-empty-paper-card'

        const titleEl = doc.createElement('div')
        titleEl.className = 'p2c-empty-paper-title'
        titleEl.textContent = paper.title || paper.filename || paper.doc_id

        const badgesEl = doc.createElement('div')
        badgesEl.className = 'p2c-empty-paper-badges'
        const badges = getPaperBadges(paper)
        if (isAnalysis(paper)) {
          if (paper.language) {
            const opt = getLanguageOption(paper.language)
            badges.push({ kind: 'lang', label: paper.framework ? `${opt.label} · ${paper.framework}` : opt.label })
          }
          if (paper.concept_count) badges.push({ kind: 'lang', label: t('paper2code:home.concepts', { count: paper.concept_count }) })
        }
        for (const b of badges) {
          const span = doc.createElement('span')
          span.className = `p2c-badge p2c-badge-${b.kind}`
          span.textContent = b.label
          badgesEl.append(span)
        }
        btn.append(titleEl, badgesEl)
        btn.addEventListener('click', () => void openPaper(paper.doc_id))
        grid.append(btn)
      }
      card.append(labelEl, grid)
    }

    if (papers.length === 0) {
      const noPapers = doc.createElement('div')
      noPapers.className = 'p2c-empty-notice'
      noPapers.textContent = t('paper2code:empty.noPapers')
      card.append(noPapers)
    } else {
      const analyses = papers.filter(isAnalysis)
      const others = papers.filter((paper) => !isAnalysis(paper))
      if (analyses.length) appendSection(t('paper2code:home.analyses', { total: analyses.length }), analyses)
      if (others.length) appendSection(t('paper2code:empty.chooseFromList'), others.slice(0, 8))
    }

    wrap.append(card)
    stageAreaEl.append(wrap)
  }

  // Through the workspace router, so back/forward can step between the home and papers.
  function openPaper(docId) {
    return host.navigate ? host.navigate(buildPaper2CodeRoute(docId)) : selectPaper(docId)
  }

  // Shaped like the pre-generation card; the fetch result decides the real view.
  function renderLoadingView() {
    destroyEditor()
    destroyPregenPicker()
    stageAreaEl.innerHTML = `<div class="p2c-pregen-wrap">${skeletonLabel(t('common:status.loading'))}
      <section class="p2c-pregen-card">
        <div class="p2c-pregen-header">${skel(84, 18)}${skel('46%', 22)}${skel('86%', 13)}</div>
        ${skel('100%', 40)}${`<div class="skel-stack">${skel('22%', 14)}${skel('64%', 12)}${skel('100%', 36)}</div>`.repeat(3)}
        <div class="p2c-pregen-footer">${skel(110, 32)}</div>
      </section>
    </div>`
  }

  // ── View Rendering: Pre-Generation Confirmation ─────────────────────────
  function renderPreGenView() {
    destroyEditor()
    destroyPregenPicker()
    stageAreaEl.replaceChildren()

    const docInfo = projectState?.document || papers.find((p) => p.doc_id === selectedDocId) || {}
    const elig = projectState?.eligibility || null
    const project = projectState?.project || null
    const concepts = projectState?.concepts || []
    const isLocalOnly = docInfo.processing_policy === 'local_only'
    const detectedRepos = Array.isArray(elig?.detected_repos) ? elig.detected_repos : []

    if (!preGen.languageTouched && elig?.suggested_language) {
      preGen.language = getLanguageOption(elig.suggested_language).id
      preGen.framework = elig.suggested_framework || ''
    }

    const wrap = doc.createElement('div')
    wrap.className = 'p2c-pregen-wrap'

    const card = doc.createElement('section')
    card.className = 'p2c-pregen-card'

    // Header
    const header = doc.createElement('div')
    header.className = 'p2c-pregen-header'
    const headerTop = doc.createElement('div')
    headerTop.className = 'p2c-pregen-header-top'
    const badge = doc.createElement('span')
    badge.className = 'p2c-pregen-badge'
    badge.textContent = t('paper2code:pregen.badge')
    headerTop.append(badge)

    if (project && concepts.length > 0) {
      const backBtn = doc.createElement('button')
      backBtn.type = 'button'
      backBtn.className = 'p2c-btn p2c-btn-ghost p2c-btn-sm'
      backBtn.innerHTML = icon('arrowLeft', 13)
      const backLabel = doc.createElement('span')
      backLabel.textContent = t('paper2code:pregen.backToCode')
      backBtn.append(backLabel)
      backBtn.addEventListener('click', () => {
        showConfigure = false
        renderCurrentStage()
      })
      headerTop.append(backBtn)
    }

    const titleEl = doc.createElement('h2')
    titleEl.className = 'p2c-pregen-title'
    titleEl.textContent = docInfo.title || docInfo.filename || selectedDocId

    const subEl = doc.createElement('p')
    subEl.className = 'p2c-pregen-subtitle'
    subEl.textContent = t('paper2code:pregen.subtitle')

    header.append(headerTop, titleEl, subEl)
    card.append(header)

    // Previous error banner if applicable (skip benign user cancellation)
    const errorSource = resolveFailureBannerError({ lastRunError, project })
    if (errorSource) {
      const errBanner = doc.createElement('div')
      errBanner.className = 'p2c-alert p2c-alert-error'
      errBanner.innerHTML = icon('alertTriangle', 15)
      const errMsg = doc.createElement('span')
      errMsg.textContent = t('paper2code:pregen.lastRunFailed', {
        error: resolveTaskErrorMessage(errorSource, t('paper2code:progress.failedFallback')),
      })
      errBanner.append(errMsg)
      card.append(errBanner)
    }

    // Eligibility status box
    const eligBox = doc.createElement('div')
    eligBox.id = 'p2c-elig-box'
    const isCheckingElig = !elig || elig.status === 'pending' || elig.status === 'running'
    const isFailedElig = elig?.status === 'failed'
    const isEligibleReady = elig?.status === 'ready'
    const isIneligible = isEligibleReady && elig.eligible === false

    eligBox.className = isCheckingElig
      ? 'p2c-elig-box is-checking'
      : (isFailedElig
        ? 'p2c-elig-box is-failed'
        : (isIneligible ? 'p2c-elig-box is-ineligible' : 'p2c-elig-box is-eligible'))

    if (isCheckingElig) {
      setEligCheckingContent(eligBox)
    } else if (isFailedElig) {
      const top = doc.createElement('div')
      top.className = 'p2c-elig-failed-row'
      const head = doc.createElement('div')
      head.className = 'p2c-elig-head'
      head.innerHTML = icon('alertTriangle', 15)
      const heading = doc.createElement('strong')
      heading.textContent = t('paper2code:pregen.eligibilityCheckFailed')
      head.append(heading)

      const retryBtn = doc.createElement('button')
      retryBtn.type = 'button'
      retryBtn.id = 'p2c-retry-elig-btn'
      retryBtn.className = 'p2c-btn p2c-btn-ghost p2c-btn-sm'
      retryBtn.textContent = t('paper2code:pregen.retryEligibility')
      retryBtn.addEventListener('click', () => {
        if (!selectedDocId || !projectState) return
        projectState = {
          ...projectState,
          eligibility: { ...(projectState.eligibility || {}), status: 'running', error: null },
        }
        renderCurrentStage()
        void ensureEligibilityReady(selectedDocId, loadSequence)
      })
      top.append(head, retryBtn)
      eligBox.append(top)
    } else if (isIneligible) {
      const top = doc.createElement('div')
      top.className = 'p2c-elig-head'
      top.innerHTML = icon('alertTriangle', 15)
      const heading = doc.createElement('strong')
      heading.textContent = t('paper2code:pregen.eligibilityIneligibleTitle')
      top.append(heading)

      const reasonEl = doc.createElement('p')
      reasonEl.className = 'p2c-elig-reason'
      reasonEl.innerHTML = renderProseHtml(elig.reason || t('paper2code:pregen.eligibilityIneligibleFallback'))

      const overrideWrap = doc.createElement('label')
      overrideWrap.className = 'p2c-checkbox-row p2c-override-row'
      const overrideCb = doc.createElement('input')
      overrideCb.type = 'checkbox'
      overrideCb.id = 'p2c-override-ineligible-cb'
      overrideCb.checked = preGen.overrideIneligible
      const overrideText = doc.createElement('span')
      overrideText.textContent = t('paper2code:pregen.tryAnywayToggle')
      overrideWrap.append(overrideCb, overrideText)

      eligBox.append(top, reasonEl, overrideWrap)
    } else {
      const top = doc.createElement('div')
      top.className = 'p2c-elig-head'
      top.innerHTML = icon('checkCircle', 15)
      const heading = doc.createElement('strong')
      heading.textContent = elig?.domain_category === 'natural_science_computational'
        ? t('paper2code:pregen.eligibilityEligibleSci')
        : t('paper2code:pregen.eligibilityEligibleCs')
      top.append(heading)
      eligBox.append(top)
      if (elig?.reason) {
        const reasonEl = doc.createElement('p')
        reasonEl.className = 'p2c-elig-reason'
        reasonEl.innerHTML = renderProseHtml(elig.reason)
        eligBox.append(reasonEl)
      }
    }
    card.append(eligBox)

    // Code Source Section
    const sourceSec = doc.createElement('div')
    sourceSec.className = 'p2c-form-section'
    const sourceLabel = doc.createElement('h3')
    sourceLabel.className = 'p2c-form-heading'
    sourceLabel.textContent = t('paper2code:pregen.sourceHeading')
    sourceSec.append(sourceLabel)

    if (isLocalOnly) {
      const localNote = doc.createElement('div')
      localNote.className = 'p2c-alert p2c-alert-info'
      localNote.innerHTML = icon('lock', 14)
      const msg = doc.createElement('span')
      msg.textContent = t('paper2code:pregen.localOnlyHint')
      localNote.append(msg)
      sourceSec.append(localNote)
    } else {
      if (detectedRepos.length > 0) {
        const detectedBox = doc.createElement('div')
        detectedBox.className = 'p2c-detected-repos'
        const lbl = doc.createElement('span')
        lbl.className = 'p2c-detected-label'
        lbl.textContent = t('paper2code:pregen.detectedRepoFound')
        detectedBox.append(lbl)
        const linksWrap = doc.createElement('div')
        linksWrap.className = 'p2c-detected-links'
        for (const repoUrl of detectedRepos) {
          const href = safeGithubHref(repoUrl)
          if (!href) continue
          const a = doc.createElement('a')
          a.className = 'p2c-repo-chip'
          a.href = href
          a.target = '_blank'
          a.rel = 'noopener noreferrer'
          a.innerHTML = icon('gitBranch', 12)
          const txt = doc.createElement('span')
          txt.textContent = href.replace(/^https:\/\/github\.com\//i, '')
          a.append(txt)
          const ext = doc.createElement('span')
          ext.innerHTML = icon('externalLink', 11)
          a.append(ext)
          linksWrap.append(a)
        }
        detectedBox.append(linksWrap)
        sourceSec.append(detectedBox)
      } else {
        const autoHint = doc.createElement('p')
        autoHint.className = 'p2c-form-hint'
        autoHint.textContent = t('paper2code:pregen.autoDiscoveryHint')
        sourceSec.append(autoHint)
      }

      const repoInputGroup = doc.createElement('div')
      repoInputGroup.className = 'p2c-field-group'
      const repoInputLbl = doc.createElement('label')
      repoInputLbl.className = 'p2c-field-label'
      repoInputLbl.htmlFor = 'p2c-manual-repo-input'
      repoInputLbl.textContent = t('paper2code:pregen.manualRepoLabel')

      const repoInput = doc.createElement('input')
      repoInput.type = 'url'
      repoInput.id = 'p2c-manual-repo-input'
      repoInput.className = 'p2c-text-input'
      repoInput.placeholder = t('paper2code:pregen.manualRepoPlaceholder')
      repoInput.value = preGen.manualRepoUrl
      repoInput.disabled = preGen.forceAiOnly

      const repoErr = doc.createElement('div')
      repoErr.className = 'p2c-field-error hidden'
      repoErr.id = 'p2c-manual-repo-error'
      repoErr.textContent = t('paper2code:pregen.invalidRepoUrl')

      repoInputGroup.append(repoInputLbl, repoInput, repoErr)

      const forceWrap = doc.createElement('label')
      forceWrap.className = 'p2c-checkbox-row'
      const forceCb = doc.createElement('input')
      forceCb.type = 'checkbox'
      forceCb.id = 'p2c-force-ai-cb'
      forceCb.checked = preGen.forceAiOnly
      const forceSpan = doc.createElement('span')
      forceSpan.textContent = t('paper2code:pregen.forceAiOnlyLabel')
      forceWrap.append(forceCb, forceSpan)

      sourceSec.append(repoInputGroup, forceWrap)
    }
    card.append(sourceSec)

    // Language & Framework Section
    const langSec = doc.createElement('div')
    langSec.className = 'p2c-form-section'
    const langHeading = doc.createElement('h3')
    langHeading.className = 'p2c-form-heading'
    langHeading.textContent = t('paper2code:pregen.languageHeading')

    const langGrid = doc.createElement('div')
    langGrid.className = 'p2c-lang-grid'

    const langSelect = doc.createElement('select')
    langSelect.id = 'p2c-lang-select'
    langSelect.className = 'p2c-select-input'
    langSelect.setAttribute('aria-label', t('paper2code:pregen.languageHeading'))
    for (const opt of LANGUAGE_OPTIONS) {
      const option = doc.createElement('option')
      option.value = opt.id
      option.textContent = opt.label
      option.selected = opt.id === preGen.language
      langSelect.append(option)
    }

    const fwGroup = doc.createElement('div')
    fwGroup.className = 'p2c-fw-wrap'
    const fwInput = doc.createElement('input')
    fwInput.type = 'text'
    fwInput.id = 'p2c-framework-input'
    fwInput.className = 'p2c-text-input'
    fwInput.placeholder = t('paper2code:pregen.frameworkPlaceholder')
    fwInput.setAttribute('aria-label', t('paper2code:pregen.frameworkLabel'))
    fwInput.value = preGen.framework
    fwGroup.append(fwInput)

    langGrid.append(langSelect, fwGroup)

    const langNote = doc.createElement('p')
    langNote.className = 'p2c-form-hint'
    langNote.id = 'p2c-lang-note'

    langSec.append(langHeading, langGrid, langNote)
    card.append(langSec)

    // Model Picker Section
    const modelSec = doc.createElement('div')
    modelSec.className = 'p2c-form-section'
    const modelHeading = doc.createElement('h3')
    modelHeading.className = 'p2c-form-heading'
    modelHeading.textContent = t('paper2code:pregen.modelHeading')
    const pregenPickerMount = doc.createElement('div')
    pregenPickerMount.className = 'p2c-pregen-model-picker'
    pregenPickerMount.id = 'p2c-pregen-model-picker'
    const modelNote = doc.createElement('p')
    modelNote.className = 'p2c-form-hint'
    modelNote.textContent = t('paper2code:pregen.modelNote')
    modelSec.append(modelHeading, pregenPickerMount, modelNote)
    card.append(modelSec)

    // Footer CTA
    const footer = doc.createElement('div')
    footer.className = 'p2c-pregen-footer'
    const startBtn = doc.createElement('button')
    startBtn.type = 'button'
    startBtn.id = 'p2c-pregen-start-btn'
    startBtn.className = 'p2c-btn p2c-btn-primary p2c-btn-lg ai-action-btn'
    startBtn.innerHTML = icon('code2', 14)
    const startLbl = doc.createElement('span')
    startLbl.textContent = t('paper2code:pregen.startBtn')
    startBtn.append(startLbl)
    footer.append(startBtn)
    card.append(footer)

    wrap.append(card)
    stageAreaEl.append(wrap)

    if (typeof host.mountModelPicker === 'function') {
      pregenModelPicker = host.mountModelPicker(pregenPickerMount, {
        compact: false,
        enableApiEffort: true,
        initialProvider: generationModel.provider,
        initialModel: generationModel.model || undefined,
        initialEffort: generationModel.effort ?? undefined,
        onChange: (provider, model, effort) => handleModelChange('pregen', provider, model, effort),
      })
    }

    const syncPreGenConstraints = () => {
      const langDisabled = computePreGenLanguageDisabled({
        eligibility: elig,
        manualRepoUrl: preGen.manualRepoUrl,
        forceAiOnly: preGen.forceAiOnly,
        processingPolicy: docInfo.processing_policy,
      })
      langSelect.disabled = langDisabled
      fwInput.disabled = langDisabled
      langNote.textContent = langDisabled
        ? t('paper2code:pregen.languageLockedNote')
        : t('paper2code:pregen.languageAiNote')
      langNote.classList.toggle('is-locked', langDisabled)

      const trimmedManual = preGen.manualRepoUrl.trim()
      const manualInvalid = !isLocalOnly && !preGen.forceAiOnly && trimmedManual.length > 0 && !isValidPublicGithubRepoUrl(trimmedManual)
      const repoErrEl = card.querySelector('#p2c-manual-repo-error')
      if (repoErrEl) repoErrEl.classList.toggle('hidden', !manualInvalid)

      const repoInputEl = card.querySelector('#p2c-manual-repo-input')
      if (repoInputEl) repoInputEl.disabled = preGen.forceAiOnly

      const blockedByEligibility = isIneligible && !preGen.overrideIneligible
      startBtn.disabled = blockedByEligibility || manualInvalid || isStreamingProgress
    }

    syncPreGenConstraints()

    card.querySelector('#p2c-override-ineligible-cb')?.addEventListener('change', (e) => {
      preGen.overrideIneligible = Boolean(e.target.checked)
      syncPreGenConstraints()
    })
    card.querySelector('#p2c-manual-repo-input')?.addEventListener('input', (e) => {
      preGen.manualRepoUrl = String(e.target.value || '')
      syncPreGenConstraints()
    })
    card.querySelector('#p2c-force-ai-cb')?.addEventListener('change', (e) => {
      preGen.forceAiOnly = Boolean(e.target.checked)
      syncPreGenConstraints()
    })
    langSelect.addEventListener('change', (e) => {
      preGen.languageTouched = true
      preGen.language = String(e.target.value || 'python')
    })
    fwInput.addEventListener('input', (e) => {
      preGen.languageTouched = true
      preGen.framework = String(e.target.value || '')
    })
    startBtn.addEventListener('click', () => {
      void startCodeGeneration()
    })
  }

  // ── View Rendering: Progress View ───────────────────────────────────────
  function buildProgressCardElement(kind) {
    const card = doc.createElement('section')
    card.className = 'p2c-progress-card'

    const head = doc.createElement('div')
    head.className = 'p2c-progress-head'
    const title = doc.createElement('h2')
    title.className = 'p2c-progress-title'
    title.textContent = kind === 'paper2code_full_example'
      ? t('paper2code:progress.titleFullExample')
      : t('paper2code:progress.titleGenerate')

    const stepBadge = doc.createElement('span')
    stepBadge.className = 'p2c-progress-step-badge'
    const total = progressState.totalSteps || (kind === 'paper2code_full_example' ? 2 : 4)
    const step = Math.min(total, Math.max(1, Number(progressState.step) || 1))
    stepBadge.textContent = t('paper2code:progress.stepCounter', { step, total })

    head.append(title, stepBadge)

    const subtitle = doc.createElement('p')
    subtitle.className = 'p2c-progress-subtitle'
    subtitle.textContent = t('paper2code:progress.subtitle')

    const stepsList = doc.createElement('ol')
    stepsList.className = 'p2c-progress-steps'

    const stage = progressState.stage || 'queued'
    let steps
    if (kind === 'paper2code_full_example') {
      const step2Active = stage === 'verifying' || stage === 'repairing'
      steps = [
        {
          id: 'extract',
          label: t('paper2code:progress.stage.fullExampleExtract'),
          state: step2Active ? 'done' : 'active',
        },
        {
          id: 'verify',
          label: stage === 'repairing'
            ? t('paper2code:progress.stage.repairing')
            : t('paper2code:progress.stage.fullExampleVerify'),
          state: step2Active ? 'active' : 'pending',
        },
      ]
    } else {
      const curStep = stage === 'queued'
        ? 0
        : (stage === 'discovering_repo' ? 1
          : (stage === 'fetching_files' ? 2
            : (stage === 'extracting_concepts' ? (progressState.step || 3)
              : (stage === 'verifying' || stage === 'repairing' ? 4 : 1))))
      const isAi = progressState.sourceType === 'ai_generated' || preGen.forceAiOnly
      steps = [
        {
          id: 'discover',
          label: t('paper2code:progress.stage.discovering_repo'),
          state: curStep > 1 ? 'done' : (curStep === 1 ? 'active' : 'pending'),
        },
        {
          id: 'fetch',
          label: isAi ? t('paper2code:progress.stage.analyzing_paper') : t('paper2code:progress.stage.fetching_files'),
          state: curStep > 2 ? 'done' : (curStep === 2 ? 'active' : 'pending'),
        },
        {
          id: 'extract',
          label: t('paper2code:progress.stage.extracting_concepts'),
          state: curStep > 3 ? 'done' : (curStep === 3 ? 'active' : 'pending'),
        },
        {
          id: 'verify',
          label: stage === 'repairing' ? t('paper2code:progress.stage.repairing') : t('paper2code:progress.stage.verifying'),
          state: curStep >= 4 ? 'active' : 'pending',
        },
      ]
    }

    for (const s of steps) {
      const li = doc.createElement('li')
      li.className = `p2c-progress-step is-${s.state}`
      const marker = doc.createElement('span')
      marker.className = 'p2c-progress-step-icon'
      if (s.state === 'done') {
        marker.innerHTML = icon('checkCircle', 15)
      } else if (s.state === 'active') {
        marker.innerHTML = `<span class="p2c-spinner" aria-hidden="true"></span>`
      } else {
        marker.innerHTML = `<span class="p2c-step-dot" aria-hidden="true"></span>`
      }
      const label = doc.createElement('span')
      label.className = 'p2c-progress-step-label'
      label.textContent = s.label
      li.append(marker, label)
      stepsList.append(li)
    }

    const activeStatus = doc.createElement('div')
    activeStatus.className = 'p2c-progress-active-line'
    activeStatus.textContent = formatStageLabel(stage, kind, progressState.sourceType, preGen.forceAiOnly)

    card.append(head, subtitle, stepsList, activeStatus)

    if (Array.isArray(progressState.warnings) && progressState.warnings.length > 0) {
      const warnBox = doc.createElement('div')
      warnBox.className = 'p2c-progress-warnings'
      const warnTitle = doc.createElement('div')
      warnTitle.className = 'p2c-progress-warnings-title'
      warnTitle.textContent = t('paper2code:progress.warningsHeading')
      warnBox.append(warnTitle)
      for (const w of progressState.warnings) {
        const item = doc.createElement('div')
        item.className = 'p2c-alert p2c-alert-warning'
        item.innerHTML = icon('alertTriangle', 14)
        const msg = doc.createElement('span')
        msg.textContent = resolveSafeErrorText(w.message, w.code || '')
        item.append(msg)
        warnBox.append(item)
      }
      card.append(warnBox)
    }

    const footer = doc.createElement('div')
    footer.className = 'p2c-progress-footer'
    const cancelBtn = doc.createElement('button')
    cancelBtn.type = 'button'
    cancelBtn.className = 'p2c-btn p2c-btn-ghost'
    cancelBtn.disabled = progressState.cancelling
    cancelBtn.textContent = progressState.cancelling
      ? t('paper2code:progress.cancelling')
      : t('paper2code:progress.cancelBtn')
    cancelBtn.addEventListener('click', () => void handleCancelTask())
    footer.append(cancelBtn)
    card.append(footer)

    return card
  }

  function renderProgressView() {
    destroyEditor()
    destroyPregenPicker()
    stageAreaEl.replaceChildren()
    const wrap = doc.createElement('div')
    wrap.className = 'p2c-progress-wrap'
    wrap.append(buildProgressCardElement(progressState.kind || 'paper2code_generate'))
    stageAreaEl.append(wrap)
  }

  // ── View Rendering: 3-Pane Workspace ────────────────────────────────────
  function renderLeftPane(leftPaneEl) {
    const project = projectState?.project
    const concepts = projectState?.concepts || []
    const comments = projectState?.comments || []
    if (!project) return

    leftPaneEl.replaceChildren()
    leftPaneEl.classList.toggle('collapsed', !navOpen)

    // Overview Card
    const overviewCard = doc.createElement('section')
    overviewCard.className = 'p2c-overview-card'

    const ovHead = doc.createElement('div')
    ovHead.className = 'p2c-overview-head'
    const ovTitle = doc.createElement('h3')
    ovTitle.className = 'p2c-overview-title'
    ovTitle.textContent = t('paper2code:nav.overviewTitle')

    const configBtn = doc.createElement('button')
    configBtn.type = 'button'
    configBtn.className = 'p2c-link-btn'
    configBtn.title = t('paper2code:nav.configureRegenerate')
    configBtn.textContent = t('paper2code:nav.configureRegenerate')
    configBtn.addEventListener('click', () => {
      void (async () => {
        await flushActiveEditorSave()
        showConfigure = true
        renderCurrentStage()
      })()
    })
    ovHead.append(ovTitle, configBtn)
    overviewCard.append(ovHead)

    if (project.overview_summary) {
      const ovSummary = doc.createElement('p')
      ovSummary.className = 'p2c-overview-summary'
      ovSummary.innerHTML = renderProseHtml(project.overview_summary)
      overviewCard.append(ovSummary)
    }

    const vSum = project.verification_summary || {}
    if (vSum.total != null) {
      const countsEl = doc.createElement('div')
      countsEl.className = 'p2c-overview-counts'
      countsEl.textContent = t('paper2code:verify.summaryCounts', {
        verified: vSum.verified ?? 0,
        warning: vSum.warning ?? 0,
        discrepancy: vSum.discrepancy ?? 0,
      })
      overviewCard.append(countsEl)
    }

    if (Array.isArray(project.repo_files) && project.repo_files.length > 0) {
      const filesToggle = doc.createElement('button')
      filesToggle.type = 'button'
      filesToggle.className = 'p2c-files-toggle'
      filesToggle.innerHTML = icon(repoFilesExpanded ? 'chevronDown' : 'chevronRight', 12)
      const lbl = doc.createElement('span')
      lbl.textContent = t('paper2code:nav.repoFilesCount', { count: project.repo_files.length })
      filesToggle.append(lbl)
      filesToggle.addEventListener('click', () => {
        repoFilesExpanded = !repoFilesExpanded
        renderLeftPane(leftPaneEl)
      })
      overviewCard.append(filesToggle)

      if (repoFilesExpanded) {
        const fileList = doc.createElement('ul')
        fileList.className = 'p2c-repo-files-list'
        for (const f of project.repo_files) {
          const li = doc.createElement('li')
          li.textContent = typeof f === 'string' ? f : (f?.path || '')
          fileList.append(li)
        }
        overviewCard.append(fileList)
      }
    }

    leftPaneEl.append(overviewCard)

    // Concept Navigator
    const navSection = doc.createElement('div')
    navSection.className = 'p2c-nav-section'
    const navHeading = doc.createElement('div')
    navHeading.className = 'p2c-nav-heading'
    navHeading.textContent = t('paper2code:nav.conceptsHeading')
    navSection.append(navHeading)

    const navList = doc.createElement('div')
    navList.className = 'p2c-nav-list'
    const activeConcept = getActiveConcept()

    concepts.forEach((concept, index) => {
      const isActive = activeTarget.type === 'concept' && activeConcept?.id === concept.id
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = 'p2c-nav-item' + (isActive ? ' active' : '')

      const rowTop = doc.createElement('div')
      rowTop.className = 'p2c-nav-item-top'

      const num = doc.createElement('span')
      num.className = 'p2c-nav-index'
      num.textContent = String(index + 1)

      const title = doc.createElement('span')
      title.className = 'p2c-nav-item-title'
      title.textContent = concept.title

      const vIcon = doc.createElement('span')
      const vStatus = concept.verification_status || 'verified'
      vIcon.className = `p2c-nav-verify is-${vStatus}`
      vIcon.title = getVerificationLabel(vStatus)
      vIcon.innerHTML = icon(getVerificationIconName(vStatus), 13)

      rowTop.append(num, title, vIcon)

      const rowBottom = doc.createElement('div')
      rowBottom.className = 'p2c-nav-item-meta'

      const anchorParts = []
      if (concept.paper_section) anchorParts.push(concept.paper_section)
      if (Array.isArray(concept.paper_equations) && concept.paper_equations.length > 0) {
        anchorParts.push(concept.paper_equations[0])
      } else if (concept.paper_page_num) {
        anchorParts.push(t('paper2code:nav.pagePrefix', { page: concept.paper_page_num }))
      }
      if (anchorParts.length > 0) {
        const anchor = doc.createElement('span')
        anchor.className = 'p2c-nav-anchor'
        anchor.textContent = anchorParts.join(' · ')
        rowBottom.append(anchor)
      }

      const rightMeta = doc.createElement('span')
      rightMeta.className = 'p2c-nav-item-flags'

      const isEdited = isActive ? (isConceptDirty(concept) || dirtyLive) : isConceptDirty(concept)
      if (isEdited) {
        const dot = doc.createElement('span')
        dot.className = 'p2c-edited-dot'
        dot.title = t('paper2code:nav.editedTooltip')
        dot.setAttribute('aria-label', t('paper2code:nav.editedTooltip'))
        rightMeta.append(dot)
      }

      const cmtCount = commentsForTarget(comments, 'concept', concept.id).length
      if (cmtCount > 0) {
        const cBadge = doc.createElement('span')
        cBadge.className = 'p2c-comment-count-badge'
        cBadge.setAttribute('aria-label', t('paper2code:nav.commentCountAria', { count: cmtCount }))
        cBadge.innerHTML = icon('messageSquare', 11)
        const cNum = doc.createElement('span')
        cNum.textContent = String(cmtCount)
        cBadge.append(cNum)
        rightMeta.append(cBadge)
      }

      rowBottom.append(rightMeta)
      btn.append(rowTop, rowBottom)

      btn.addEventListener('click', () => {
        void switchTarget({ type: 'concept', conceptId: concept.id })
      })
      navList.append(btn)
    })

    navSection.append(navList)
    leftPaneEl.append(navSection)

    // Pinned Bottom Full Example Item
    const fullExBtn = doc.createElement('button')
    fullExBtn.type = 'button'
    fullExBtn.className = 'p2c-nav-full-example' + (activeTarget.type === 'full_example' ? ' active' : '')

    const feLeft = doc.createElement('div')
    feLeft.className = 'p2c-nav-fe-left'
    feLeft.innerHTML = icon('play', 13)
    const feTitle = doc.createElement('span')
    feTitle.textContent = t('paper2code:nav.fullExampleTitle')
    feLeft.append(feTitle)

    const feRight = doc.createElement('div')
    feRight.className = 'p2c-nav-fe-right'
    const hasFe = Boolean(project.full_example_code)
    const feDirty = activeTarget.type === 'full_example'
      ? (isFullExampleDirty(project) || dirtyLive)
      : isFullExampleDirty(project)
    if (feDirty) {
      const dot = doc.createElement('span')
      dot.className = 'p2c-edited-dot'
      dot.title = t('paper2code:nav.editedTooltip')
      feRight.append(dot)
    }
    const feComments = commentsForTarget(comments, 'full_example').length
    if (feComments > 0) {
      const cBadge = doc.createElement('span')
      cBadge.className = 'p2c-comment-count-badge'
      cBadge.textContent = String(feComments)
      feRight.append(cBadge)
    }
    const feStatus = doc.createElement('span')
    feStatus.className = `p2c-badge ${hasFe ? 'p2c-badge-generated' : 'p2c-badge-pending'}`
    feStatus.textContent = hasFe
      ? t('paper2code:nav.fullExampleReady')
      : t('paper2code:nav.fullExampleGenerate')
    feRight.append(feStatus)

    fullExBtn.append(feLeft, feRight)
    fullExBtn.addEventListener('click', () => {
      void switchTarget({ type: 'full_example', conceptId: null })
    })
    leftPaneEl.append(fullExBtn)
  }

  function renderVerificationStrip(container, { status, notes, sourceMeta, comments }) {
    const strip = doc.createElement('div')
    strip.className = 'p2c-source-verify-strip'

    const row = doc.createElement('div')
    row.className = 'p2c-strip-row'

    const leftGroup = doc.createElement('div')
    leftGroup.className = 'p2c-strip-left'

    // Source provenance
    if (sourceMeta.isGithub) {
      const srcBadge = doc.createElement('span')
      srcBadge.className = 'p2c-source-meta'
      srcBadge.innerHTML = icon('gitBranch', 12)
      const txt = doc.createElement('span')
      const pathText = sourceMeta.filePath
        ? t('paper2code:center.sourceGithubFile', { path: sourceMeta.filePath })
        : t('paper2code:topbar.sourceGithub')
      const lineSpan = sourceMeta.lineStart
        ? (sourceMeta.lineEnd && sourceMeta.lineEnd !== sourceMeta.lineStart
          ? `L${sourceMeta.lineStart}–L${sourceMeta.lineEnd}`
          : `L${sourceMeta.lineStart}`)
        : ''
      txt.textContent = lineSpan ? `${pathText} · ${lineSpan}` : pathText
      srcBadge.append(txt)
      leftGroup.append(srcBadge)

      const safePermalink = safeGithubHref(sourceMeta.permalink)
      if (safePermalink) {
        const link = doc.createElement('a')
        link.className = 'p2c-permalink-link'
        link.href = safePermalink
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        const lbl = doc.createElement('span')
        lbl.textContent = t('paper2code:center.openPermalink')
        link.append(lbl)
        const ic = doc.createElement('span')
        ic.innerHTML = icon('externalLink', 11)
        link.append(ic)
        leftGroup.append(link)
      }
    } else {
      const srcBadge = doc.createElement('span')
      srcBadge.className = 'p2c-source-meta'
      srcBadge.innerHTML = icon('code2', 12)
      const txt = doc.createElement('span')
      txt.textContent = t('paper2code:center.sourceAiDirect')
      srcBadge.append(txt)
      leftGroup.append(srcBadge)
    }

    const rightGroup = doc.createElement('div')
    rightGroup.className = 'p2c-strip-right'

    // Verification badge + expandable toggle
    const safeNotes = Array.isArray(notes) ? notes : []
    const vBadge = doc.createElement('span')
    vBadge.className = `p2c-verify-badge is-${status || 'verified'}`
    vBadge.innerHTML = icon(getVerificationIconName(status), 13)
    const vTxt = doc.createElement('span')
    vTxt.textContent = getVerificationLabel(status)
    vBadge.append(vTxt)

    const toggleNotesBtn = doc.createElement('button')
    toggleNotesBtn.type = 'button'
    toggleNotesBtn.className = 'p2c-strip-toggle-btn'
    toggleNotesBtn.setAttribute('aria-expanded', String(verifyDetailsExpanded))
    const toggleTxt = doc.createElement('span')
    toggleTxt.textContent = t('paper2code:center.verifyToggle', { count: safeNotes.length })
    toggleNotesBtn.append(toggleTxt)
    const chev = doc.createElement('span')
    chev.innerHTML = icon(verifyDetailsExpanded ? 'chevronUp' : 'chevronDown', 12)
    toggleNotesBtn.append(chev)

    rightGroup.append(vBadge, toggleNotesBtn)

    // Comments jump dropdown (kept in DOM so comment CRUD updates it live without recreating editor)
    const jumpWrap = doc.createElement('div')
    jumpWrap.className = 'p2c-comments-jump-wrap' + (comments.length > 0 ? '' : ' hidden')
    jumpWrap.id = 'p2c-comments-jump-wrap'

    const jumpBtn = doc.createElement('button')
    jumpBtn.type = 'button'
    jumpBtn.className = 'p2c-strip-toggle-btn'
    jumpBtn.id = 'p2c-comments-jump-btn'
    jumpBtn.innerHTML = icon('messageSquare', 12)
    const jumpTxt = doc.createElement('span')
    jumpTxt.id = 'p2c-comments-jump-label'
    jumpTxt.textContent = t('paper2code:center.commentsList', { count: comments.length })
    jumpBtn.append(jumpTxt)

    const jumpMenu = doc.createElement('div')
    jumpMenu.className = 'p2c-comments-jump-menu' + (commentsMenuOpen ? '' : ' hidden')
    jumpMenu.id = 'p2c-comments-jump-menu'

    jumpBtn.addEventListener('click', (e) => {
      e.stopPropagation()
      commentsMenuOpen = !commentsMenuOpen
      jumpMenu.classList.toggle('hidden', !commentsMenuOpen)
    })

    jumpWrap.append(jumpBtn, jumpMenu)
    rightGroup.append(jumpWrap)

    row.append(leftGroup, rightGroup)
    strip.append(row)

    const details = doc.createElement('div')
    details.className = 'p2c-verify-details' + (verifyDetailsExpanded ? '' : ' hidden')
    if (safeNotes.length === 0) {
      const emptyNote = doc.createElement('div')
      emptyNote.className = 'p2c-verify-empty'
      emptyNote.textContent = t('paper2code:center.verifyNoNotes')
      details.append(emptyNote)
    } else {
      for (const note of safeNotes) {
        const item = doc.createElement('div')
        item.className = `p2c-verify-note is-${note?.severity || 'info'}`
        const cat = doc.createElement('span')
        cat.className = 'p2c-verify-note-cat'
        cat.textContent = getVerificationCategoryLabel(note?.category)
        const msg = doc.createElement('span')
        msg.className = 'p2c-verify-note-msg'
        msg.innerHTML = renderProseHtml(note?.message)
        item.append(cat, msg)
        details.append(item)
      }
    }
    strip.append(details)

    toggleNotesBtn.addEventListener('click', () => {
      verifyDetailsExpanded = !verifyDetailsExpanded
      details.classList.toggle('hidden', !verifyDetailsExpanded)
      toggleNotesBtn.setAttribute('aria-expanded', String(verifyDetailsExpanded))
      chev.innerHTML = icon(verifyDetailsExpanded ? 'chevronUp' : 'chevronDown', 12)
    })

    container.append(strip)
    populateCommentsJumpMenu(comments)
  }

  function populateCommentsJumpMenu(commentsList) {
    const jumpWrap = stageAreaEl.querySelector('#p2c-comments-jump-wrap')
    const jumpLabel = stageAreaEl.querySelector('#p2c-comments-jump-label')
    const jumpMenu = stageAreaEl.querySelector('#p2c-comments-jump-menu')
    if (!jumpWrap || !jumpLabel || !jumpMenu) return

    const list = Array.isArray(commentsList) ? commentsList : []
    jumpWrap.classList.toggle('hidden', list.length === 0)
    jumpLabel.textContent = t('paper2code:center.commentsList', { count: list.length })
    jumpMenu.replaceChildren()
    if (list.length === 0) {
      commentsMenuOpen = false
      jumpMenu.classList.add('hidden')
      return
    }

    for (const cmt of list) {
      const opt = doc.createElement('button')
      opt.type = 'button'
      opt.className = 'p2c-comments-jump-item'
      const lineTag = doc.createElement('span')
      lineTag.className = 'p2c-comments-jump-line'
      lineTag.textContent = cmt.line_start === cmt.line_end
        ? `L${cmt.line_start}`
        : `L${cmt.line_start}–L${cmt.line_end}`
      const snippet = doc.createElement('span')
      snippet.className = 'p2c-comments-jump-text'
      snippet.textContent = String(cmt.content || '').slice(0, 72)
      opt.append(lineTag, snippet)
      opt.addEventListener('click', () => {
        commentsMenuOpen = false
        jumpMenu.classList.add('hidden')
        editor?.focusLine?.(cmt.line_start)
      })
      jumpMenu.append(opt)
    }
  }

  function renderEditorToolbar(container, target) {
    const toolbar = doc.createElement('div')
    toolbar.className = 'p2c-editor-toolbar'

    const left = doc.createElement('div')
    left.className = 'p2c-editor-toolbar-left'

    const editedBadge = doc.createElement('span')
    editedBadge.id = 'p2c-edited-badge'
    editedBadge.className = 'p2c-edited-badge' + ((target.dirty || dirtyLive) ? '' : ' hidden')
    editedBadge.textContent = t('paper2code:center.editedBadge')

    const saveStatusEl = doc.createElement('span')
    saveStatusEl.id = 'p2c-save-status'
    saveStatusEl.className = 'p2c-save-status'
    saveStatusEl.dataset.state = saveState
    saveStatusEl.textContent = saveState === 'saving'
      ? t('paper2code:center.saving')
      : (saveState === 'error' ? t('paper2code:center.saveFailed') : t('paper2code:center.saved'))

    left.append(editedBadge, saveStatusEl)

    const right = doc.createElement('div')
    right.className = 'p2c-editor-toolbar-right'

    const addCmtBtn = doc.createElement('button')
    addCmtBtn.type = 'button'
    addCmtBtn.className = 'p2c-tool-btn'
    addCmtBtn.innerHTML = icon('messageSquare', 13)
    const addCmtLbl = doc.createElement('span')
    addCmtLbl.textContent = t('paper2code:center.addCommentBtn')
    addCmtBtn.append(addCmtLbl)
    addCmtBtn.addEventListener('click', () => {
      if (!editor) return
      const sel = editor.getSelectedCode()
      editor.openComposer(sel.lineStart, sel.lineEnd)
    })

    const resetBtn = doc.createElement('button')
    resetBtn.type = 'button'
    resetBtn.id = 'p2c-reset-code-btn'
    resetBtn.className = 'p2c-tool-btn' + ((target.dirty || dirtyLive) ? '' : ' hidden')
    resetBtn.innerHTML = icon('undo2', 13)
    const resetLbl = doc.createElement('span')
    resetLbl.textContent = t('paper2code:center.resetBtn')
    resetBtn.append(resetLbl)
    resetBtn.addEventListener('click', () => void handleResetCode(target))

    const copyBtn = doc.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'p2c-tool-btn'
    copyBtn.innerHTML = copyActionIconHtml('copy', 13)
    const copyLbl = doc.createElement('span')
    copyLbl.dataset.copyLabel = ''
    copyLbl.textContent = t('paper2code:center.copyBtn')
    copyBtn.append(copyLbl)
    copyBtn.addEventListener('click', () => {
      const code = editor ? editor.getCode() : target.code
      void copyTextWithFeedback(code, {
        button: copyBtn,
        copiedLabel: t('viewer:citation.copied'),
        onCopied: () => toast(t('paper2code:center.copiedToast'), 'success'),
        onError: () => toast(t('paper2code:center.copyFailedToast'), 'error'),
      })
    })

    right.append(addCmtBtn, resetBtn, copyBtn)

    if (target.type === 'full_example') {
      const dlBtn = doc.createElement('button')
      dlBtn.type = 'button'
      dlBtn.className = 'p2c-tool-btn'
      dlBtn.innerHTML = icon('download', 13)
      const dlLbl = doc.createElement('span')
      dlLbl.textContent = t('paper2code:center.downloadBtn')
      dlBtn.append(dlLbl)
      dlBtn.addEventListener('click', () => {
        const code = editor ? editor.getCode() : target.code
        const title = projectState?.document?.title || projectState?.document?.filename || selectedDocId
        const filename = buildDownloadFilename(title, target.language)
        const blob = new Blob([code], { type: 'text/plain;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = doc.createElement('a')
        a.href = url
        a.download = filename
        doc.body.appendChild(a)
        a.click()
        doc.body.removeChild(a)
        URL.revokeObjectURL(url)
      })
      right.append(dlBtn)
    }

    const askBtn = doc.createElement('button')
    askBtn.type = 'button'
    askBtn.id = 'p2c-ask-code-btn'
    askBtn.className = 'p2c-tool-btn p2c-tool-btn-accent ai-action-btn is-sm'
    askBtn.innerHTML = icon('messageSquare', 14)
    const askLbl = doc.createElement('span')
    askLbl.id = 'p2c-ask-code-label'
    askLbl.textContent = selectionSnapshot.code.trim()
      ? t('paper2code:center.askSelectionBtn')
      : t('paper2code:center.askSnippetBtn')
    askBtn.append(askLbl)
    askBtn.addEventListener('click', () => handleAskSelectedCode(target))

    right.append(askBtn)
    toolbar.append(left, right)
    container.append(toolbar)
  }

  function mountOrUpdateCodeMirror(editorHostEl, target) {
    if (!editorHostEl) return
    if (editor) {
      editor.setDocument({
        code: target.code,
        language: target.language,
        keyLines: target.keyLines,
        comments: target.comments,
      })
      return
    }

    const makeEditor = typeof host.createEditor === 'function' ? host.createEditor : createPaper2CodeEditor
    editor = makeEditor(editorHostEl, {
      code: target.code,
      language: target.language,
      keyLines: target.keyLines,
      comments: target.comments,
      labels: getEditorLabels(),
      onCodeChange: (nextCode, anchors) => {
        void handleEditorSave(nextCode, anchors)
      },
      onRequestAddComment: ({ lineStart, lineEnd, content }) =>
        handleCreateComment({ lineStart, lineEnd, content }),
      onEditComment: (comment, nextContent) =>
        handleUpdateComment(comment, nextContent),
      onDeleteComment: (comment) => {
        void handleDeleteComment(comment)
      },
      onAskComment: (comment) => handleAskComment(comment),
      onSelectionChange: (sel) => {
        selectionSnapshot = sel || { code: '', lineStart: 1, lineEnd: 1 }
        const askLbl = stageAreaEl.querySelector('#p2c-ask-code-label')
        if (askLbl) {
          askLbl.textContent = selectionSnapshot.code.trim()
            ? t('paper2code:center.askSelectionBtn')
            : t('paper2code:center.askSnippetBtn')
        }
        const curTarget = getActiveTargetData()
        if (curTarget && editor) {
          const isModifiedNow = editor.getCode() !== curTarget.originalCode
          if (isModifiedNow !== dirtyLive) {
            dirtyLive = isModifiedNow
            const editedEl = stageAreaEl.querySelector('#p2c-edited-badge')
            const resetEl = stageAreaEl.querySelector('#p2c-reset-code-btn')
            if (editedEl) editedEl.classList.toggle('hidden', !dirtyLive)
            if (resetEl) resetEl.classList.toggle('hidden', !dirtyLive)
            const leftPane = stageAreaEl.querySelector('.p2c-left-pane')
            if (leftPane) renderLeftPane(leftPane)
          }
        }
      },
    })
  }

  function renderCenterContent(centerPaneEl) {
    if (!centerPaneEl) return
    const project = projectState?.project
    const documentMeta = projectState?.document
    if (!project) return

    // Preserve existing CM6 host node when merely refreshing header/toolbar
    destroyEditor()
    centerPaneEl.replaceChildren()

    // Stale revision banner
    if (isProjectStale(project, documentMeta)) {
      const stale = doc.createElement('div')
      stale.className = 'p2c-alert p2c-alert-warning p2c-stale-banner'
      stale.innerHTML = icon('alertTriangle', 15)
      const txt = doc.createElement('span')
      txt.textContent = t('paper2code:center.staleBanner')
      const regenBtn = doc.createElement('button')
      regenBtn.type = 'button'
      regenBtn.className = 'p2c-btn p2c-btn-sm p2c-btn-secondary'
      regenBtn.textContent = t('paper2code:topbar.regenerate')
      regenBtn.addEventListener('click', () => void handleTopbarGenerateClick())
      stale.append(txt, regenBtn)
      centerPaneEl.append(stale)
    }

    // Prior-run error notice (if regenerating failed while preserving existing concepts)
    const priorError = resolveFailureBannerError({ lastRunError, project })
    if (priorError) {
      const errBanner = doc.createElement('div')
      errBanner.className = 'p2c-alert p2c-alert-error'
      errBanner.innerHTML = icon('alertTriangle', 15)
      const txt = doc.createElement('span')
      txt.textContent = t('paper2code:pregen.lastRunFailed', {
        error: resolveTaskErrorMessage(priorError, t('paper2code:progress.failedFallback')),
      })
      errBanner.append(txt)
      centerPaneEl.append(errBanner)
    }

    // Full Example running progress inline inside Center Pane
    const fullExampleRunning = (isStreamingProgress || projectState?.progress?.status === 'generating')
      && progressState.kind === 'paper2code_full_example'
    if (activeTarget.type === 'full_example' && fullExampleRunning) {
      const wrap = doc.createElement('div')
      wrap.className = 'p2c-progress-wrap is-inline'
      wrap.append(buildProgressCardElement('paper2code_full_example'))
      centerPaneEl.append(wrap)
      return
    }

    // Full Example not yet generated prompt card
    if (activeTarget.type === 'full_example' && !project.full_example_code) {
      const wrap = doc.createElement('div')
      wrap.className = 'p2c-fullex-prompt-wrap'
      const card = doc.createElement('section')
      card.className = 'p2c-fullex-card'

      const head = doc.createElement('div')
      head.className = 'p2c-fullex-head'
      head.innerHTML = icon('play', 18)
      const h2 = doc.createElement('h2')
      h2.textContent = t('paper2code:fullExample.title')
      head.append(h2)

      const lead = doc.createElement('p')
      lead.className = 'p2c-fullex-lead'
      lead.textContent = t('paper2code:fullExample.emptyLead')

      const langLabel = getLanguageOption(project.language).label
      const summary = doc.createElement('div')
      summary.id = 'p2c-fullex-target-summary'
      summary.className = 'p2c-fullex-summary'
      summary.textContent = t('paper2code:fullExample.targetSummary', {
        language: project.framework ? `${langLabel} · ${project.framework}` : langLabel,
        model: generationModel.model || generationModel.provider,
      })

      const includeLabel = doc.createElement('label')
      includeLabel.className = 'p2c-checkbox-row'
      const includeCb = doc.createElement('input')
      includeCb.type = 'checkbox'
      includeCb.checked = includeUserEditsFullEx
      includeCb.addEventListener('change', (e) => {
        includeUserEditsFullEx = Boolean(e.target.checked)
      })
      const includeText = doc.createElement('span')
      includeText.textContent = t('paper2code:fullExample.includeEditsLabel')
      includeLabel.append(includeCb, includeText)

      const genBtn = doc.createElement('button')
      genBtn.type = 'button'
      genBtn.className = 'p2c-btn p2c-btn-primary ai-action-btn'
      genBtn.disabled = isStreamingProgress || project.status === 'generating'
      genBtn.innerHTML = icon('code2', 14)
      const genLbl = doc.createElement('span')
      genLbl.textContent = t('paper2code:fullExample.generateBtn')
      genBtn.append(genLbl)
      genBtn.addEventListener('click', () => void startFullExampleGeneration())

      card.append(head, lead, summary, includeLabel, genBtn)
      wrap.append(card)
      centerPaneEl.append(wrap)
      return
    }

    const target = getActiveTargetData()
    if (!target) return
    dirtyLive = target.dirty

    // Target Header (Concept Header or Full Example Header)
    const header = doc.createElement('section')
    header.className = 'p2c-concept-header'

    const headerTop = doc.createElement('div')
    headerTop.className = 'p2c-concept-header-top'

    const titleEl = doc.createElement('h2')
    titleEl.className = 'p2c-concept-title'
    titleEl.textContent = target.title
    headerTop.append(titleEl)

    const chipsWrap = doc.createElement('div')
    chipsWrap.className = 'p2c-concept-chips'

    if (target.type === 'concept') {
      const c = target.concept
      if (c.paper_page_num >= 1) {
        const pageChip = doc.createElement('button')
        pageChip.type = 'button'
        pageChip.className = 'p2c-paper-ref-chip is-clickable'
        pageChip.title = t('paper2code:center.openPaperPage', { page: c.paper_page_num })
        const parts = []
        if (c.paper_section) parts.push(c.paper_section)
        parts.push(t('paper2code:nav.pagePrefix', { page: c.paper_page_num }))
        const label = doc.createElement('span')
        label.textContent = parts.join(' · ')
        pageChip.append(label)
        const ic = doc.createElement('span')
        ic.innerHTML = icon('externalLink', 11)
        pageChip.append(ic)
        pageChip.addEventListener('click', () => {
          host.openDocumentPage?.(selectedDocId, c.paper_page_num)
        })
        chipsWrap.append(pageChip)
      } else if (c.paper_section) {
        const secChip = doc.createElement('span')
        secChip.className = 'p2c-paper-ref-chip'
        secChip.textContent = c.paper_section
        chipsWrap.append(secChip)
      }

      for (const eq of c.paper_equations || []) {
        const eqChip = doc.createElement('span')
        eqChip.className = 'p2c-eq-chip'
        eqChip.textContent = String(eq)
        chipsWrap.append(eqChip)
      }
    } else {
      const feVer = project.full_example_verification || {}
      if (feVer.include_user_edits) {
        const badge = doc.createElement('span')
        badge.className = 'p2c-badge p2c-badge-eligible'
        badge.textContent = t('paper2code:fullExample.includesEditsBadge')
        chipsWrap.append(badge)
      }
      const includeLabel = doc.createElement('label')
      includeLabel.className = 'p2c-inline-check'
      const includeCb = doc.createElement('input')
      includeCb.type = 'checkbox'
      includeCb.checked = includeUserEditsFullEx
      includeCb.addEventListener('change', (e) => {
        includeUserEditsFullEx = Boolean(e.target.checked)
      })
      const includeSpan = doc.createElement('span')
      includeSpan.textContent = t('paper2code:fullExample.includeEditsLabel')
      includeLabel.append(includeCb, includeSpan)

      const regenFeBtn = doc.createElement('button')
      regenFeBtn.type = 'button'
      regenFeBtn.className = 'p2c-btn p2c-btn-sm p2c-btn-secondary'
      regenFeBtn.innerHTML = icon('refreshCw', 12)
      const regenLbl = doc.createElement('span')
      regenLbl.textContent = t('paper2code:fullExample.regenerateBtn')
      regenFeBtn.append(regenLbl)
      regenFeBtn.addEventListener('click', () => void handleRegenerateFullExample())

      chipsWrap.append(includeLabel, regenFeBtn)
    }

    headerTop.append(chipsWrap)
    header.append(headerTop)

    if (target.type === 'concept' && target.concept.summary) {
      const summaryEl = doc.createElement('p')
      summaryEl.className = 'p2c-concept-summary'
      summaryEl.innerHTML = renderProseHtml(target.concept.summary)
      header.append(summaryEl)
    } else if (target.type === 'full_example' && project.full_example_verification?.summary) {
      const summaryEl = doc.createElement('p')
      summaryEl.className = 'p2c-concept-summary'
      summaryEl.innerHTML = renderProseHtml(project.full_example_verification.summary)
      header.append(summaryEl)
    }

    centerPaneEl.append(header)

    // Source & Expandable Verification Strip
    if (target.type === 'concept') {
      const c = target.concept
      renderVerificationStrip(centerPaneEl, {
        status: c.verification_status || 'verified',
        notes: c.verification_notes || [],
        sourceMeta: {
          isGithub: project.source_type === 'official_github',
          filePath: c.source_file_path,
          lineStart: c.source_line_start,
          lineEnd: c.source_line_end,
          permalink: c.github_permalink,
        },
        comments: target.comments,
      })
    } else {
      const feVer = project.full_example_verification || {}
      renderVerificationStrip(centerPaneEl, {
        status: feVer.status || 'verified',
        notes: feVer.notes || [],
        sourceMeta: { isGithub: false },
        comments: target.comments,
      })
    }

    // Editor Toolbar & CodeMirror 6 Host
    renderEditorToolbar(centerPaneEl, target)

    const editorHost = doc.createElement('div')
    editorHost.className = 'p2c-editor-host'
    editorHost.id = 'p2c-editor-host'
    centerPaneEl.append(editorHost)

    mountOrUpdateCodeMirror(editorHost, target)
  }

  function renderWorkspaceView() {
    destroyPregenPicker()
    stageAreaEl.replaceChildren()

    const layout = doc.createElement('div')
    layout.className = 'p2c-workspace-layout'

    const leftPane = doc.createElement('aside')
    leftPane.className = 'p2c-left-pane' + (navOpen ? '' : ' collapsed')
    leftPane.id = 'p2c-left-pane'

    const centerPane = doc.createElement('div')
    centerPane.className = 'p2c-center-pane'
    centerPane.id = 'p2c-center-pane'

    layout.append(leftPane, centerPane)
    stageAreaEl.append(layout)

    renderLeftPane(leftPane)
    renderCenterContent(centerPane)
  }

  function renderCurrentStage() {
    if (destroyed) return
    const viewMode = derivePageViewMode({
      selectedDocId,
      projectState,
      isStreamingProgress,
      activeRunKind: progressState.kind,
      showConfigure,
    })

    renderTopbarState()

    if (viewMode === 'empty') {
      renderEmptyView()
    } else if (viewMode === 'progress') {
      renderProgressView()
    } else if (viewMode === 'pregen') {
      renderPreGenView()
    } else {
      renderWorkspaceView()
    }
  }

  // ── Target Switching & Code / Comment CRUD ──────────────────────────────
  async function switchTarget(nextTarget) {
    if (destroyed) return
    if (
      activeTarget.type === nextTarget.type
      && (nextTarget.type !== 'concept' || activeTarget.conceptId === nextTarget.conceptId)
    ) {
      return
    }
    // No need to wait for the server: an unsaved edit stays in the loaded project.
    editor?.flush?.()
    activeTarget = { type: nextTarget.type, conceptId: nextTarget.conceptId ?? null }
    commentsMenuOpen = false
    const unsaved = unsavedEdits.get(editKey(activeTarget))
    saveState = !unsaved ? 'saved' : (unsaved.failed ? 'error' : 'saving')
    host.onAiContextChange?.()
    const leftPane = stageAreaEl.querySelector('#p2c-left-pane')
    const centerPane = stageAreaEl.querySelector('#p2c-center-pane')
    if (leftPane && centerPane) {
      renderLeftPane(leftPane)
      renderCenterContent(centerPane)
      renderTopbarState()
    } else {
      renderCurrentStage()
    }
  }

  function setEligCheckingContent(eligBox) {
    if (!eligBox) return
    eligBox.className = 'p2c-elig-box is-checking'
    eligBox.replaceChildren()
    eligBox.innerHTML = '<span class="p2c-spinner" aria-hidden="true"></span>'
    const text = doc.createElement('span')
    text.textContent = t('paper2code:pregen.eligibilityChecking')
    eligBox.append(text)
  }

  function updateSaveBadge(state) {
    saveState = state
    const statusEl = stageAreaEl.querySelector('#p2c-save-status')
    if (!statusEl) return
    statusEl.dataset.state = state
    statusEl.textContent = state === 'saving'
      ? t('paper2code:center.saving')
      : (state === 'error' ? t('paper2code:center.saveFailed') : t('paper2code:center.saved'))
  }

  // Edits the server has not confirmed yet, only the latest per concept or full example. They are
  // sent one request at a time, so an older save can never land on top of a newer one.
  const unsavedEdits = new Map()
  let saveRetryTimer = null
  let saveFailing = false
  const editKey = ({ docId = selectedDocId, type, conceptId }) => [docId, type, conceptId || ''].join('/')

  /** Shows an unsaved edit in the loaded project, so leaving and reopening the concept keeps it. */
  function applyUnsavedEdit(edit) {
    if (!projectState?.project || selectedDocId !== edit.docId) return
    const userCode = edit.isReset ? null : edit.code
    if (edit.type === 'full_example') {
      projectState.project = { ...projectState.project, full_example_user_code: userCode }
    } else {
      projectState.concepts = (projectState.concepts || []).map((c) => (
        c.id === edit.conceptId ? { ...c, user_code: userCode } : c
      ))
    }
  }

  function setLoadedProject(data) {
    projectState = data
    for (const edit of unsavedEdits.values()) applyUnsavedEdit(edit)
  }

  function saveUnsavedEdits() {
    clearTimeout(saveRetryTimer)
    saveRetryTimer = null
    const previous = pendingSavePromise
    const run = (async () => {
      if (previous) await previous
      for (const [key, edit] of [...unsavedEdits]) {
        if (unsavedEdits.get(key) === edit) await sendEdit(key, edit)
      }
    })()
    pendingSavePromise = run
    return run.finally(() => {
      if (pendingSavePromise === run) pendingSavePromise = null
    })
  }

  async function sendEdit(key, edit) {
    const isActive = () => {
      const target = destroyed || selectedDocId !== edit.docId ? null : getActiveTargetData()
      return Boolean(target) && editKey(target) === key
    }
    edit.sent = true
    if (isActive()) updateSaveBadge('saving')
    const options = edit.isReset
      ? { reset: true, commentAnchors: edit.anchors }
      : { userCode: edit.code, commentAnchors: edit.anchors }
    let res
    try {
      res = edit.type === 'full_example'
        ? await saveFullExampleCodeAPI(edit.docId, options)
        : await saveConceptCodeAPI(edit.docId, edit.conceptId, options)
    } catch (err) {
      if (err?.status === 404 && edit.anchors.length) {
        // A comment was deleted meanwhile; the code itself can still be saved.
        edit.anchors = []
        return sendEdit(key, edit)
      }
      edit.failed = true
      if (destroyed) return
      // 404: the concept is gone, because the code was generated again.
      if (err?.status === 404) unsavedEdits.delete(key)
      else if (!err?.status || err.status >= 500 || err.status === 401 || err.status === 429) {
        saveRetryTimer ||= setTimeout(() => void saveUnsavedEdits(), SAVE_RETRY_MS)
      }
      if (isActive()) updateSaveBadge('error')
      if (!saveFailing) toast(resolveTaskErrorMessage(err, t('paper2code:center.saveFailed')), 'error')
      saveFailing = true
      return
    }

    saveFailing = false
    if (unsavedEdits.get(key) !== edit) return
    unsavedEdits.delete(key)
    if (destroyed || selectedDocId !== edit.docId || !projectState) return

    if (Array.isArray(res.comments)) {
      const otherComments = (projectState.comments || []).filter((c) => (
        edit.type === 'full_example'
          ? c.target_type !== 'full_example'
          : !(c.target_type === 'concept' && c.p2c_concept_id === edit.conceptId)
      ))
      projectState.comments = [...otherComments, ...res.comments]
    }
    if (isActive()) {
      if (Array.isArray(res.comments)) populateCommentsJumpMenu(res.comments)
      dirtyLive = !edit.isReset
      updateSaveBadge('saved')
      stageAreaEl.querySelector('#p2c-edited-badge')?.classList.toggle('hidden', edit.isReset)
      stageAreaEl.querySelector('#p2c-reset-code-btn')?.classList.toggle('hidden', edit.isReset)
    }
    const leftPane = stageAreaEl.querySelector('#p2c-left-pane')
    if (leftPane) renderLeftPane(leftPane)
  }

  async function handleEditorSave(nextCode, anchors) {
    const target = getActiveTargetData()
    if (!selectedDocId || !target || !projectState) return

    const targetCommentIds = new Set(
      commentsForTarget(projectState.comments || [], target.type, target.conceptId).map((c) => c.id),
    )
    const edit = {
      docId: selectedDocId,
      type: target.type,
      conceptId: target.conceptId,
      code: nextCode,
      isReset: nextCode === target.originalCode,
      anchors: (Array.isArray(anchors) ? anchors : [])
        .filter((a) => a && a.id && targetCommentIds.has(a.id))
        .map((a) => ({ id: a.id, line_start: a.line_start, line_end: a.line_end })),
    }
    unsavedEdits.set(editKey(edit), edit)
    applyUnsavedEdit(edit)
    await saveUnsavedEdits()
  }

  // The debounced edit still has to leave the window; one that cannot holds the window open instead.
  const onBeforeUnload = (event) => {
    editor?.flush?.()
    const stuck = [...unsavedEdits.values()].some((edit) => edit.failed || !edit.sent || !fitsKeepalive(edit.code))
    if (stuck) event.preventDefault()
  }

  async function handleResetCode(target) {
    if (!target || !selectedDocId) return
    const ok = await confirmDialog(t('paper2code:confirm.resetCodeMessage'), {
      title: t('paper2code:confirm.resetCodeTitle'),
      confirmText: t('paper2code:confirm.resetCodeConfirm'),
      cancelText: t('paper2code:confirm.regenerateCancel'),
      danger: true,
    })
    if (!ok || destroyed) return

    const targetDocId = selectedDocId
    const resetBtnEl = stageAreaEl.querySelector('#p2c-reset-code-btn')
    if (resetBtnEl) resetBtnEl.disabled = true
    editor?.cancelPendingSave?.()
    unsavedEdits.delete(editKey(target))
    if (pendingSavePromise) {
      try {
        await pendingSavePromise
      } catch {
        // Error already handled by in-flight save; continue with explicit reset.
      }
    }
    if (destroyed || selectedDocId !== targetDocId) return
    try {
      const res = target.type === 'full_example'
        ? await saveFullExampleCodeAPI(targetDocId, { reset: true })
        : await saveConceptCodeAPI(targetDocId, target.conceptId, { reset: true })

      if (destroyed || selectedDocId !== targetDocId) return

      if (target.type === 'full_example') {
        projectState.project = { ...projectState.project, full_example_user_code: res.full_example_user_code ?? null }
      } else {
        projectState.concepts = (projectState.concepts || []).map((c) => (
          c.id === target.conceptId ? { ...c, user_code: res.user_code ?? null } : c
        ))
      }

      if (Array.isArray(res.comments)) {
        const otherComments = (projectState.comments || []).filter((c) => (
          target.type === 'full_example'
            ? c.target_type !== 'full_example'
            : !(c.target_type === 'concept' && c.p2c_concept_id === target.conceptId)
        ))
        projectState.comments = [...otherComments, ...res.comments]
      }

      dirtyLive = false
      updateSaveBadge('saved')
      const refreshedTarget = getActiveTargetData()
      if (editor && refreshedTarget) {
        editor.setDocument({
          code: refreshedTarget.code,
          language: refreshedTarget.language,
          keyLines: refreshedTarget.keyLines,
          comments: refreshedTarget.comments,
        })
      }
      populateCommentsJumpMenu(refreshedTarget?.comments || [])
      const editedEl = stageAreaEl.querySelector('#p2c-edited-badge')
      const resetEl = stageAreaEl.querySelector('#p2c-reset-code-btn')
      if (editedEl) editedEl.classList.add('hidden')
      if (resetEl) resetEl.classList.add('hidden')
      const leftPane = stageAreaEl.querySelector('#p2c-left-pane')
      if (leftPane) renderLeftPane(leftPane)
      toast(t('paper2code:center.resetSuccess'), 'success')
    } catch (err) {
      if (!destroyed) toast(resolveTaskErrorMessage(err, t('paper2code:center.saveFailed')), 'error')
    } finally {
      if (resetBtnEl) resetBtnEl.disabled = false
    }
  }

  async function handleCreateComment({ lineStart, lineEnd, content }) {
    const targetDocId = selectedDocId
    const target = getActiveTargetData()
    if (!targetDocId || !target) return
    try {
      const created = await createCommentAPI(targetDocId, {
        target_type: target.type,
        p2c_concept_id: target.type === 'concept' ? target.conceptId : null,
        line_start: lineStart,
        line_end: lineEnd,
        content,
      })
      if (destroyed || selectedDocId !== targetDocId) return
      projectState.comments = [...(projectState.comments || []), created]
      const updatedTargetComments = commentsForTarget(projectState.comments, target.type, target.conceptId)
      editor?.setComments?.(updatedTargetComments)
      populateCommentsJumpMenu(updatedTargetComments)
      const leftPane = stageAreaEl.querySelector('#p2c-left-pane')
      if (leftPane) renderLeftPane(leftPane)
      toast(t('paper2code:editor.commentCreated'), 'success')
    } catch (err) {
      if (!destroyed) toast(resolveTaskErrorMessage(err, t('errors:unknown')), 'error')
      throw err
    }
  }

  async function handleUpdateComment(comment, nextContent) {
    const targetDocId = selectedDocId
    const target = getActiveTargetData()
    if (!targetDocId || !target || !comment?.id) return
    try {
      const updated = await updateCommentAPI(targetDocId, comment.id, { content: nextContent })
      if (destroyed || selectedDocId !== targetDocId) return
      projectState.comments = (projectState.comments || []).map((c) => (c.id === comment.id ? updated : c))
      const updatedTargetComments = commentsForTarget(projectState.comments, target.type, target.conceptId)
      editor?.setComments?.(updatedTargetComments)
      populateCommentsJumpMenu(updatedTargetComments)
      toast(t('paper2code:editor.commentUpdated'), 'success')
    } catch (err) {
      if (!destroyed) toast(resolveTaskErrorMessage(err, t('errors:unknown')), 'error')
      throw err
    }
  }

  async function handleDeleteComment(comment) {
    const targetDocId = selectedDocId
    const target = getActiveTargetData()
    if (!targetDocId || !target || !comment?.id) return
    const ok = await confirmDialog(t('paper2code:confirm.deleteCommentMessage'), {
      title: t('paper2code:confirm.deleteCommentTitle'),
      confirmText: t('paper2code:confirm.deleteCommentConfirm'),
      cancelText: t('paper2code:confirm.regenerateCancel'),
      danger: true,
    })
    if (!ok || destroyed || selectedDocId !== targetDocId) return
    try {
      await deleteCommentAPI(targetDocId, comment.id)
      if (destroyed || selectedDocId !== targetDocId) return
      projectState.comments = (projectState.comments || []).filter((c) => c.id !== comment.id)
      const updatedTargetComments = commentsForTarget(projectState.comments, target.type, target.conceptId)
      editor?.setComments?.(updatedTargetComments)
      populateCommentsJumpMenu(updatedTargetComments)
      const leftPane = stageAreaEl.querySelector('#p2c-left-pane')
      if (leftPane) renderLeftPane(leftPane)
      toast(t('paper2code:editor.commentDeleted'), 'success')
    } catch (err) {
      if (!destroyed) toast(resolveTaskErrorMessage(err, t('errors:unknown')), 'error')
    }
  }

  function handleAskSelectedCode(target) {
    if (!target) return
    const sel = editor?.getSelectedCode?.() || { code: '', lineStart: 1, lineEnd: 1 }
    const fullCode = editor?.getCode?.() ?? target.code
    const hasSelection = Boolean(sel.code && sel.code.trim())
    const lineCount = Math.max(1, fullCode.split('\n').length)

    host.openAiPanel?.({
      quote: {
        code: hasSelection ? sel.code : fullCode,
        label: target.title,
        lineStart: hasSelection ? sel.lineStart : 1,
        lineEnd: hasSelection ? sel.lineEnd : lineCount,
      },
    })
  }

  function handleAskComment(comment) {
    const target = getActiveTargetData()
    if (!target || !comment) return
    const lines = (editor?.getCode?.() ?? target.code).split('\n')
    const start = Math.max(1, Math.min(lines.length, Number(comment.line_start) || 1))
    const end = Math.max(start, Math.min(lines.length, Number(comment.line_end) || start))
    const slice = lines.slice(start - 1, end).join('\n')

    host.openAiPanel?.({ quote: { code: slice, label: target.title, lineStart: start, lineEnd: end } })
  }

  // ── Generation, Full Example & Reconnectable SSE ────────────────────────
  function refreshProgressUi() {
    if (progressState.kind === 'paper2code_full_example' && activeTarget.type !== 'full_example') {
      renderTopbarState()
      return
    }
    renderCurrentStage()
  }

  function handleSseEvent(event, docId) {
    if (destroyed || selectedDocId !== docId || !event) return
    const type = event.type

    if (type === 'snapshot') {
      progressState = {
        ...progressState,
        kind: event.kind || progressState.kind,
        stage: event.stage || 'queued',
        step: event.step ?? 0,
        totalSteps: event.total_steps ?? (event.kind === 'paper2code_full_example' ? 2 : 4),
        sourceType: event.source_type || progressState.sourceType,
        warnings: Array.isArray(event.warnings) ? event.warnings : [],
      }
      refreshProgressUi()
    } else if (type === 'stage') {
      progressState = {
        ...progressState,
        kind: event.kind || progressState.kind,
        stage: event.stage || progressState.stage,
        step: event.step ?? progressState.step,
        totalSteps: event.total_steps ?? progressState.totalSteps,
        sourceType: event.source_type || progressState.sourceType,
      }
      refreshProgressUi()
    } else if (type === 'warning') {
      const msg = event.message || ''
      const exists = progressState.warnings.some((w) => w.code === event.code && w.message === msg)
      if (!exists) {
        progressState = {
          ...progressState,
          warnings: [...progressState.warnings, { code: event.code, message: msg }],
        }
        refreshProgressUi()
      }
    }
  }

  async function runSseTask(docId, streamFn, initialKind) {
    abortActiveStream()
    const ctrl = new AbortController()
    streamAbortController = ctrl
    isStreamingProgress = true
    lastRunError = null
    progressState = {
      kind: initialKind,
      stage: 'queued',
      step: 0,
      totalSteps: initialKind === 'paper2code_full_example' ? 2 : 4,
      sourceType: null,
      warnings: [],
      cancelling: false,
    }
    showConfigure = false
    renderCurrentStage()

    let terminalEvent = null
    let follow = streamFn
    let attempts = 0
    const onEvent = (event) => {
      const tType = event?.type
      if (tType === 'complete' || tType === 'failed' || tType === 'cancelled' || tType === 'error') {
        terminalEvent = event
      }
      attempts = 0
      handleSseEvent(event, docId)
    }
    try {
      while (!terminalEvent) {
        try {
          await follow(ctrl.signal, onEvent)
        } catch (err) {
          // Only a lost connection is worth another try, not an answer that refuses the request.
          const connectionLost = err instanceof TypeError || (follow !== streamFn && err?.status >= 500)
          if (!connectionLost) throw err
        }
        if (ctrl.signal.aborted || destroyed || selectedDocId !== docId) return
        if (terminalEvent) break
        // The run goes on in the server, so join it again; if it has ended, the server says how.
        if (follow === streamFn) toast(t('errors:network'), 'warning')
        await new Promise((resolve) => setTimeout(resolve, Math.min(30_000, SSE_RECONNECT_MS * 2 ** attempts)))
        attempts += 1
        if (ctrl.signal.aborted || destroyed || selectedDocId !== docId) return
        follow = (signal, onStreamEvent) => subscribePaper2CodeEventsAPI(docId, { onEvent: onStreamEvent, signal })
      }
    } catch (err) {
      if (ctrl.signal.aborted || err?.name === 'AbortError' || destroyed) return
      isStreamingProgress = false
      if (streamAbortController === ctrl) streamAbortController = null
      const msg = resolveTaskErrorMessage(err, t('paper2code:progress.failedFallback'))
      lastRunError = msg
      toast(msg, 'error')
      await flushActiveEditorSave()
      if (destroyed || selectedDocId !== docId) return
      await refreshSelectedProjectAndPapers(docId, { runKind: initialKind })
      return
    }

    if (ctrl.signal.aborted || destroyed || selectedDocId !== docId) return
    isStreamingProgress = false
    if (streamAbortController === ctrl) streamAbortController = null

    const isHiddenInShell = () => Boolean(root?.closest?.('.page-outlet') && !root?.classList?.contains?.('active'))
    const isVisibleHere = () => !destroyed && selectedDocId === docId && !isHiddenInShell()
    const outcome = classifyTerminalSseOutcome(terminalEvent)
    if (outcome.status === 'cancelled') {
      if (isVisibleHere()) toast(t('paper2code:progress.cancelledToast'), 'info')
    } else if (outcome.status === 'failed') {
      const errMsg = resolveTaskErrorMessage(outcome.event, t('paper2code:progress.failedFallback'))
      lastRunError = errMsg
      if (isVisibleHere()) toast(errMsg, 'error')
    } else if (outcome.status === 'complete') {
      lastRunError = null
      if (isVisibleHere()) {
        toast(
          initialKind === 'paper2code_full_example'
            ? t('paper2code:progress.fullExampleCompletedToast')
            : t('paper2code:progress.completedToast'),
          'success',
        )
      }
      // The new example replaces the old one, along with any edit of it still waiting to be saved.
      if (initialKind === 'paper2code_full_example') unsavedEdits.delete(editKey({ docId, type: 'full_example' }))
    }

    await flushActiveEditorSave()
    if (destroyed || selectedDocId !== docId) return

    await refreshSelectedProjectAndPapers(docId, {
      preferTarget: outcome.status === 'complete'
        ? (initialKind === 'paper2code_full_example' ? 'full_example' : 'first_concept')
        : null,
      runKind: initialKind,
    })
  }

  async function startCodeGeneration() {
    const docId = selectedDocId
    if (!docId || isStreamingProgress) return

    const project = projectState?.project
    const concepts = projectState?.concepts || []
    const comments = projectState?.comments || []
    if (project && concepts.length > 0 && (dirtyLive || hasUserWork(project, concepts, comments))) {
      const ok = await confirmDialog(t('paper2code:confirm.regenerateMessage'), {
        title: t('paper2code:confirm.regenerateTitle'),
        confirmText: t('paper2code:confirm.regenerateConfirm'),
        cancelText: t('paper2code:confirm.regenerateCancel'),
        danger: true,
      })
      if (!ok || destroyed || selectedDocId !== docId) return
    }

    await flushActiveEditorSave()
    if (destroyed || selectedDocId !== docId) return

    const docInfo = projectState?.document || {}
    const elig = projectState?.eligibility
    const langLocked = computePreGenLanguageDisabled({
      eligibility: elig,
      manualRepoUrl: preGen.manualRepoUrl,
      forceAiOnly: preGen.forceAiOnly,
      processingPolicy: docInfo.processing_policy,
    })

    const currentModel = topbarModelPicker?.getValue?.() || pregenModelPicker?.getValue?.() || generationModel
    const payload = {
      provider: currentModel?.provider || null,
      model: currentModel?.model || null,
      effort: currentModel?.effort ?? null,
      language: langLocked ? null : preGen.language,
      framework: langLocked ? null : (preGen.framework.trim() || null),
      repo_url_override: (!preGen.forceAiOnly && preGen.manualRepoUrl.trim()) ? preGen.manualRepoUrl.trim() : null,
      force_ai_only: Boolean(preGen.forceAiOnly),
      locale: getLocale(),
    }

    await runSseTask(
      docId,
      (signal, onEvent) => streamPaper2CodeGenerateAPI(docId, payload, { onEvent, signal }),
      'paper2code_generate',
    )
  }

  async function handleTopbarGenerateClick() {
    const viewMode = derivePageViewMode({
      selectedDocId,
      projectState,
      isStreamingProgress,
      activeRunKind: progressState.kind,
      showConfigure,
    })
    if (viewMode === 'pregen') {
      const pregenBtn = stageAreaEl.querySelector('#p2c-pregen-start-btn')
      if (pregenBtn?.disabled) return
    }
    await startCodeGeneration()
  }

  async function startFullExampleGeneration() {
    const docId = selectedDocId
    if (!docId || isStreamingProgress) return
    await flushActiveEditorSave()
    if (destroyed || selectedDocId !== docId) return

    const currentModel = topbarModelPicker?.getValue?.() || generationModel
    const payload = {
      provider: currentModel?.provider || null,
      model: currentModel?.model || null,
      effort: currentModel?.effort ?? null,
      include_user_edits: Boolean(includeUserEditsFullEx),
      locale: getLocale(),
    }
    activeTarget = { type: 'full_example', conceptId: null }

    await runSseTask(
      docId,
      (signal, onEvent) => streamPaper2CodeFullExampleAPI(docId, payload, { onEvent, signal }),
      'paper2code_full_example',
    )
  }

  async function handleRegenerateFullExample() {
    const project = projectState?.project
    const comments = projectState?.comments || []
    if (shouldConfirmFullExampleRegenerate({
      project,
      comments,
      activeTargetType: activeTarget.type,
      dirtyLive,
    })) {
      const ok = await confirmDialog(t('paper2code:fullExample.confirmRegenerateMessage'), {
        title: t('paper2code:fullExample.confirmRegenerateTitle'),
        confirmText: t('paper2code:confirm.regenerateConfirm'),
        cancelText: t('paper2code:confirm.regenerateCancel'),
        danger: true,
      })
      if (!ok || destroyed) return
    }
    await startFullExampleGeneration()
  }

  async function handleCancelTask() {
    const docId = selectedDocId
    if (!docId || progressState.cancelling) return
    progressState = { ...progressState, cancelling: true }
    renderCurrentStage()
    try {
      await cancelPaper2CodeTaskAPI(docId)
    } catch (err) {
      if (destroyed) return
      progressState = { ...progressState, cancelling: false }
      renderCurrentStage()
      toast(resolveTaskErrorMessage(err, t('paper2code:progress.cancelFailed')), 'error')
    }
  }

  // ── Paper Loading, Eligibility Polling & Reconnect ──────────────────────
  async function refreshPapersList() {
    try {
      const res = await fetchPaper2CodePapersAPI()
      if (destroyed) return
      papers = Array.isArray(res?.papers) ? res.papers : []
      if (dropdownOpen) renderPaperDropdownList()
      renderTopbarState()
    } catch (err) {
      if (!destroyed) {
        toast(resolveTaskErrorMessage(err, t('errors:unknown')), 'error')
      }
    }
  }

  async function ensureEligibilityReady(docId, seq) {
    const elig = projectState?.eligibility
    const docRev = Number(projectState?.document?.content_revision) || 1
    const isFresh = elig && Number(elig.content_revision) === docRev
    if (isFresh && (elig.status === 'ready' || elig.status === 'failed')) {
      return
    }

    const MAX_ELIGIBILITY_POLLS = 60 // Up to 90s @ 1500ms while LLM/GitHub analysis finishes
    const MAX_CONSECUTIVE_ERRORS = 3
    let current = null
    let polls = 0
    let consecutiveErrors = 0

    while (!destroyed && seq === loadSequence && selectedDocId === docId) {
      try {
        current = await fetchPaper2CodeEligibilityAPI(docId, getLocale())
        consecutiveErrors = 0
      } catch {
        consecutiveErrors += 1
        if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
          current = {
            ...(projectState?.eligibility || {}),
            doc_id: docId,
            content_revision: docRev,
            status: 'failed',
            error: 'eligibility_poll_failed',
          }
          break
        }
        await new Promise((r) => setTimeout(r, 1500))
        continue
      }

      if (destroyed || seq !== loadSequence || selectedDocId !== docId) return

      const stillRunning = current?.status === 'pending' || current?.status === 'running'
      if (!stillRunning) {
        break
      }

      if (projectState) {
        projectState = { ...projectState, eligibility: current }
        const eligBox = stageAreaEl.querySelector('#p2c-elig-box')
        if (eligBox && !eligBox.classList.contains('is-checking')) {
          setEligCheckingContent(eligBox)
        }
      }

      polls += 1
      if (polls >= MAX_ELIGIBILITY_POLLS) {
        current = {
          ...current,
          status: 'failed',
          error: 'eligibility_timeout',
        }
        break
      }

      await new Promise((r) => setTimeout(r, 1500))
    }

    if (destroyed || seq !== loadSequence || selectedDocId !== docId) return
    if (projectState && current) {
      projectState = { ...projectState, eligibility: current }
      if (
        derivePageViewMode({
          selectedDocId,
          projectState,
          isStreamingProgress,
          activeRunKind: progressState.kind,
          showConfigure,
        }) === 'pregen'
      ) {
        renderCurrentStage()
      }
    }
  }

  async function refreshSelectedProjectAndPapers(docId, { preferTarget = null, runKind = null } = {}) {
    const seq = ++loadSequence
    try {
      const [projData, papersRes] = await Promise.all([
        fetchPaper2CodeProjectAPI(docId),
        fetchPaper2CodePapersAPI().catch(() => null),
      ])
      if (destroyed || seq !== loadSequence || selectedDocId !== docId) return
      if (papersRes && Array.isArray(papersRes.papers)) {
        papers = papersRes.papers
      }
      const hadActiveConceptEditor = Boolean(editor) && activeTarget.type === 'concept' && runKind === 'paper2code_full_example'
      const concepts = projData?.concepts || []
      const stillHasConcept = activeTarget.conceptId && concepts.some((c) => c.id === activeTarget.conceptId)
      if (hadActiveConceptEditor && stillHasConcept) {
        // Keep the user's active concept editor intact while updating full-example status in left nav & topbar.
        setLoadedProject(projData)
        renderTopbarState()
        const leftPane = stageAreaEl.querySelector('#p2c-left-pane')
        if (leftPane) renderLeftPane(leftPane)
        host.onAiContextChange?.()
        return
      }
      setLoadedProject(projData)
      if (preferTarget === 'full_example') {
        activeTarget = { type: 'full_example', conceptId: null }
      } else if (preferTarget === 'first_concept' || activeTarget.type !== 'full_example') {
        activeTarget = {
          type: 'concept',
          conceptId: stillHasConcept ? activeTarget.conceptId : (concepts[0]?.id ?? null),
        }
      }
      renderCurrentStage()
      host.onAiContextChange?.()
    } catch (err) {
      if (!destroyed && seq === loadSequence) {
        toast(resolveTaskErrorMessage(err, t('errors:unknown')), 'error')
      }
    }
  }

  async function selectPaper(docId, { forceReload = false } = {}) {
    if (destroyed) return
    if (!docId) {
      await flushActiveEditorSave()
      abortActiveStream()
      selectedDocId = null
      projectState = null
      host.onAiTargetChange?.()
      renderCurrentStage()
      return
    }
    if (docId === selectedDocId && !forceReload && projectState) {
      return
    }

    await flushActiveEditorSave()
    if (destroyed) return
    abortActiveStream()

    selectedDocId = docId
    const seq = ++loadSequence
    showConfigure = false
    verifyDetailsExpanded = false
    repoFilesExpanded = false
    commentsMenuOpen = false
    lastRunError = null
    dirtyLive = false
    saveState = 'saved'
    activeTarget = { type: 'concept', conceptId: null }
    preGen = {
      manualRepoUrl: '',
      forceAiOnly: false,
      language: 'python',
      framework: '',
      overrideIneligible: false,
      languageTouched: false,
    }
    includeUserEditsFullEx = false
    projectState = null
    renderTopbarState()
    renderLoadingView()

    try {
      const data = await fetchPaper2CodeProjectAPI(docId)
      if (destroyed || seq !== loadSequence || selectedDocId !== docId) return

      setLoadedProject(data)
      const concepts = data?.concepts || []
      activeTarget = { type: 'concept', conceptId: concepts[0]?.id ?? null }
      if (data?.project) {
        const proj = data.project
        const detected = Array.isArray(data?.eligibility?.detected_repos) ? data.eligibility.detected_repos : []
        preGen.language = getLanguageOption(proj.language || data?.eligibility?.suggested_language).id
        preGen.framework = proj.framework ?? data?.eligibility?.suggested_framework ?? ''
        preGen.forceAiOnly = proj.source_type === 'ai_generated' && detected.length > 0
        if (proj.source_type === 'official_github' && proj.repo_url && !detected.includes(proj.repo_url)) {
          preGen.manualRepoUrl = proj.repo_url
        }
      } else if (data?.eligibility?.suggested_language) {
        preGen.language = getLanguageOption(data.eligibility.suggested_language).id
        preGen.framework = data.eligibility.suggested_framework || ''
      }
      includeUserEditsFullEx = concepts.some(isConceptDirty)

      host.onAiTargetChange?.()

      if (data?.project?.status === 'generating' || data?.progress?.status === 'generating') {
        const snap = data.progress || {}
        const kind = snap.kind || 'paper2code_generate'
        await runSseTask(
          docId,
          (signal, onEvent) => subscribePaper2CodeEventsAPI(docId, { onEvent, signal }),
          kind,
        )
        return
      }

      renderCurrentStage()
      if (!data?.project || concepts.length === 0) {
        void ensureEligibilityReady(docId, seq)
      }
    } catch (err) {
      if (destroyed || seq !== loadSequence) return
      toast(resolveTaskErrorMessage(err, t('errors:unknown')), 'error')
      renderCurrentStage()
    }
  }

  function consumeHandoffDocId() {
    const raw = safeStorageGet(session, PAPER2CODE_DOC_HANDOFF_KEY)
    if (raw) {
      safeStorageRemove(session, PAPER2CODE_DOC_HANDOFF_KEY)
      return raw.trim() || null
    }
    return null
  }

  // ── Global / Toolbar Listeners ──────────────────────────────────────────
  const onDocClick = (e) => {
    if (dropdownOpen && !paperPickerEl.contains(e.target)) {
      setDropdownOpen(false)
    }
    if (kebabOpen && !kebabWrapEl.contains(e.target)) {
      closeKebabMenu()
    }
    if (commentsMenuOpen && !e.target?.closest?.('.p2c-comments-jump-wrap')) {
      commentsMenuOpen = false
      stageAreaEl.querySelector('.p2c-comments-jump-menu')?.classList.add('hidden')
    }
  }
  const onDocKeyDown = (e) => {
    if (e.key !== 'Escape') return
    if (kebabOpen) {
      const openPicker = kebabMenuEl.querySelector('.provider-picker.open')
      if (openPicker) {
        openPicker.classList.remove('open')
      } else {
        closeKebabMenu()
        kebabBtn.focus()
      }
      return
    }
    if (dropdownOpen) {
      setDropdownOpen(false)
      paperPickerBtn.focus()
    }
  }
  const onLocaleChanged = async () => {
    if (destroyed) return
    await flushActiveEditorSave()
    if (destroyed) return
    navToggleBtn.title = t('paper2code:topbar.toggleNav')
    navToggleBtn.setAttribute('aria-label', t('paper2code:topbar.toggleNav'))
    paperPickerBtn.setAttribute('aria-label', t('paper2code:topbar.selectPaperAria'))
    paperSearchInput.placeholder = t('paper2code:topbar.searchPlaceholder')
    paperSearchInput.setAttribute('aria-label', t('paper2code:topbar.searchPlaceholder'))
    kebabBtn.title = t('paper2code:topbar.menuOpen')
    kebabBtn.setAttribute('aria-label', t('paper2code:topbar.menuOpen'))
    kebabMenuEl.setAttribute('aria-label', t('paper2code:topbar.menuOpen'))
    if (kebabAiTitleEl) kebabAiTitleEl.textContent = t('paper2code:topbar.menuAiModel')
    if (kebabActionsTitleEl) kebabActionsTitleEl.textContent = t('paper2code:topbar.menuActions')
    topbarModelPickerEl.title = t('paper2code:topbar.modelPickerTitle')
    topbarModelPickerEl.setAttribute('aria-label', t('paper2code:topbar.modelPickerTitle'))
    const fullExLabel = fullExampleBtn.querySelector('.p2c-kebab-item-label')
    if (fullExLabel) fullExLabel.textContent = t('paper2code:topbar.fullExample')
    const refreshLabel = refreshBtn.querySelector('.p2c-kebab-item-label')
    if (refreshLabel) refreshLabel.textContent = t('paper2code:topbar.refresh')
    const repoLabel = kebabRepoLinkEl?.querySelector('.p2c-kebab-item-label')
    if (repoLabel) repoLabel.textContent = t('paper2code:topbar.openRepoTitle')
    renderCurrentStage()
  }

  const onBackgroundJobFinished = (event) => {
    if (destroyed) return
    const job = event?.detail
    if (!job || (job.kind !== 'paper2code_generate' && job.kind !== 'paper2code_full_example')) return
    void refreshPapersList()
    if (selectedDocId && job.doc_id === selectedDocId && !isStreamingProgress) {
      void refreshSelectedProjectAndPapers(selectedDocId, {
        preferTarget: job.status === 'succeeded'
          ? (job.kind === 'paper2code_full_example' ? 'full_example' : 'first_concept')
          : null,
        runKind: job.kind,
      })
    }
  }

  doc.addEventListener('click', onDocClick)
  doc.addEventListener('keydown', onDocKeyDown)
  doc.addEventListener('easypaper:locale-changed', onLocaleChanged)
  doc.addEventListener('easypaper:background-job-finished', onBackgroundJobFinished)
  globalThis.addEventListener?.('beforeunload', onBeforeUnload)

  navToggleBtn.addEventListener('click', () => setNavOpen(!navOpen))
  paperPickerBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    setDropdownOpen(!dropdownOpen)
  })
  paperSearchInput.addEventListener('input', (e) => {
    paperSearchQuery = String(e.target.value || '')
    renderPaperDropdownList()
  })
  kebabBtn.addEventListener('click', (e) => {
    e.stopPropagation()
    setKebabOpen(!kebabOpen)
  })
  refreshBtn.addEventListener('click', () => {
    closeKebabMenu()
    void refreshPapersList()
  })
  generateBtn.addEventListener('click', () => {
    closeKebabMenu()
    void handleTopbarGenerateClick()
  })
  fullExampleBtn.addEventListener('click', () => {
    closeKebabMenu()
    if (selectedDocId && projectState?.concepts?.length) {
      void switchTarget({ type: 'full_example', conceptId: null })
    }
  })
  kebabRepoLinkEl?.addEventListener('click', () => closeKebabMenu())

  return {
    root,
    updateHost(nextHost) {
      host = nextHost || {}
    },
    setGenerationModel({ provider, model } = {}) {
      if (!provider || (provider === generationModel.provider && (model || '') === generationModel.model)) return
      // Keeps the effort stored for this model, if any.
      const next = resolveGenerationModelInitial({ storage, getDefaultGenerationModel: () => ({ provider, model }) })
      handleModelChange(null, next.provider, next.model, next.effort)
    },
    async init() {
      const handoffDocId = consumeHandoffDocId()
      await refreshPapersList()
      if (destroyed) return
      const targetDoc = handoffDocId || docOfRoute(host.route)
      if (targetDoc) {
        await selectPaper(targetDoc, { forceReload: Boolean(handoffDocId) || !projectState })
      } else if (selectedDocId) {
        await selectPaper(null)
      } else {
        renderCurrentStage()
      }
    },
    async resume() {
      const handoffDocId = consumeHandoffDocId()
      await refreshPapersList()
      if (destroyed) return
      if (handoffDocId) {
        await selectPaper(handoffDocId, { forceReload: true })
        return
      }
      const routeDoc = docOfRoute(host.route)
      if (routeDoc !== selectedDocId) {
        await selectPaper(routeDoc)
      } else if (!selectedDocId) {
        renderCurrentStage()
      } else if (
        projectState
        && (!projectState.eligibility || projectState.eligibility.status === 'pending' || projectState.eligibility.status === 'running')
        && !(projectState.concepts?.length)
      ) {
        void ensureEligibilityReady(selectedDocId, loadSequence)
      }
    },
    async flushSave() {
      await flushActiveEditorSave()
    },
    getAiContext,
    getSelectedDocId: () => selectedDocId,
    async focusTarget(docId, targetType = null) {
      if (!docId || destroyed) return
      if (selectedDocId !== docId) {
        await selectPaper(docId, { forceReload: true })
      } else if (!isStreamingProgress) {
        await refreshSelectedProjectAndPapers(docId, {
          preferTarget: targetType === 'full_example' ? 'full_example' : null,
        })
      }
      if (destroyed || selectedDocId !== docId) return
      if (targetType === 'full_example' && projectState?.concepts?.length) {
        await switchTarget({ type: 'full_example', conceptId: null })
      }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      abortActiveStream()
      destroyEditor()
      destroyPregenPicker()
      topbarModelPicker?.destroy?.()
      topbarModelPicker = null
      doc.removeEventListener('click', onDocClick)
      doc.removeEventListener('keydown', onDocKeyDown)
      doc.removeEventListener('easypaper:locale-changed', onLocaleChanged)
      doc.removeEventListener('easypaper:background-job-finished', onBackgroundJobFinished)
      globalThis.removeEventListener?.('beforeunload', onBeforeUnload)
      root.replaceChildren()
    },
  }
}
