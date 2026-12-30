// Writing assistant page: find evidence for a sentence, check a draft's citations, draft related work.
// The draft itself stays in the user's editor; nothing typed here is stored.

import '../styles/writing.css'
import { replayBackgroundJobEventsAPI, streamEvents } from '../api.js'
import { copyActionIconHtml, copyTextWithFeedback, formatCiteCommand, triggerBlobDownload } from '../citationCopy.js'
import { getLocale, t } from '../i18n.js'
import { icon } from '../icons.js'
import { animateDirectionalReveal, bindSlidingIndicator } from '../interactiveUi.js'
import { fetchLibrary } from '../library.js'
import { skeletonLines } from '../statusState.js'
import { draftParagraphs, formatDraft, formatSentence } from '../writingFormat.js'

const TOOLS = ['evidence', 'check', 'draft']
const MIN_PAPERS = 2
const MAX_PAPERS = 10
const DRAFT_LANGUAGES = [['en', 'English'], ['ko', '한국어'], ['ja', '日本語'], ['zh-Hans', '简体中文']]

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`)

const TOOL_COPY = {
  evidence: () => ({ name: t('writing:tool.evidence'), hint: t('writing:evidence.hint'), run: t('writing:tool.evidence') }),
  check: () => ({ name: t('writing:tool.check'), hint: t('writing:check.hint'), run: t('writing:check.run') }),
  draft: () => ({ name: t('writing:tool.draft'), hint: t('writing:draft.hint'), run: t('writing:draft.run') }),
}
const VERDICTS = {
  supports: () => t('writing:verdict.supports'),
  partial: () => t('writing:verdict.partial'),
  contradicts: () => t('writing:verdict.contradicts'),
  unrelated: () => t('writing:verdict.unrelated'),
  unverified: () => t('writing:verdict.unverified'),
  missing: () => t('writing:verdict.missing'),
  pending: () => t('writing:verdict.pending'),
}
const MEANINGS = {
  supports: () => t('writing:meaning.supports'),
  partial: () => t('writing:meaning.partial'),
  contradicts: () => t('writing:meaning.contradicts'),
  unrelated: () => t('writing:meaning.unrelated'),
}
const REASONS = {
  no_answer: () => t('writing:why.no_answer'),
  quote_not_found: () => t('writing:why.quote_not_found'),
  no_text: () => t('writing:why.no_text'),
  local_only: () => t('writing:why.local_only'),
  unavailable: () => t('writing:why.unavailable'),
  ai_failed: () => t('writing:why.ai_failed'),
}
const NOTICES = {
  ai_failed: detail => t('writing:notice.ai_failed', { detail }),
  terms_failed: () => t('writing:notice.terms_failed'),
  sentences_lost: count => t('writing:notice.sentences_lost', { count }),
}
const ERRORS = {
  no_text: () => t('writing:error.no_text'),
  bad_answer: () => t('writing:error.bad_answer'),
}
const STAGES = {
  index: ({ done, total }) => t('writing:stage.index', { done: done + 1, total }),
  search: () => t('writing:stage.search'),
  judge: ({ done, total }) => t('writing:stage.judge', { done, total }),
  write: () => t('writing:stage.write'),
}

const freshRun = () => ({ running: false, jobId: null, stage: null, error: '', notices: [], items: null, verdicts: {} })
const freshState = () => ({
  tool: 'evidence',
  evidence: { ...freshRun(), input: '', terms: [] },
  check: { ...freshRun(), input: '', skipped: 0 },
  draft: { ...freshRun(), focus: '', language: 'en', filter: '', selected: new Set(), papers: {}, sentences: [], active: null, bibtex: '', cited: [] },
})
let state = freshState()
let documents = null
let host = {}
let renderGeneration = 0
const aborts = {}

// The next account on this device must not see the previous one's text.
window.addEventListener('lab-account-cleared', () => {
  for (const tool of TOOLS) aborts[tool]?.()
  state = freshState()
  documents = null
  document.getElementById('page-writing')?.replaceChildren()
})

const pageEl = () => document.getElementById('page-writing')
const part = selector => pageEl()?.querySelector(selector)

const paperMeta = item => [item.authors?.length > 1 ? `${item.authors[0]} et al.` : item.authors?.[0], item.year].filter(Boolean).join(', ')

const verdictLabel = verdict => `<span class="wr-verdict" data-verdict="${verdict}">${escapeHtml(VERDICTS[verdict]())}</span>`

const sourceButton = (docId, page) =>
  `<button type="button" class="wr-link" data-action="open" data-doc="${escapeHtml(docId)}" data-page-num="${page || ''}">${escapeHtml(page ? t('writing:action.openPage', { page }) : t('writing:action.open'))}</button>`

const passageHtml = (docId, passage) => `
  <blockquote class="wr-passage"><p>${escapeHtml(passage.text)}</p>${sourceButton(docId, passage.page)}</blockquote>`

const summaryHtml = text => `<summary>${icon('chevronRight', 14, 'aria-hidden="true"')}${escapeHtml(text)}</summary>`

// ── verdicts of the evidence and check tools ──

// What the verdicts mean, shown where the results will appear.
const legendHtml = () => `<div class="wr-legend"><h3>${escapeHtml(t('writing:meaning.title'))}</h3><dl>${Object.entries(MEANINGS).map(([verdict, meaning]) =>
  `<div><dt>${verdictLabel(verdict)}</dt><dd>${escapeHtml(meaning())}</dd></div>`).join('')}</dl></div>`

function verdictBody(result) {
  if (!result) return ''
  // The quote is marked where it stands in the paper, in the colour of its verdict.
  const quote = result.quote
    ? `<blockquote class="wr-excerpt">${escapeHtml(result.before)}<mark data-verdict="${result.verdict}">${escapeHtml(result.quote)}</mark>${escapeHtml(result.after)}</blockquote>` : ''
  const text = result.why ? REASONS[result.why]?.() : result.reason
  return quote + (text ? `<p class="wr-reason">${escapeHtml(text)}</p>` : '')
}

function evidenceCard(item, result, running) {
  const verdict = result?.verdict || (running ? 'pending' : 'unverified')
  const passages = item.passages.map(passage => passageHtml(item.doc_id, passage)).join('')
  return `<li class="wr-item">
    ${verdictLabel(verdict)}
    <div class="wr-item-body">
      <div><h3 class="wr-title">${escapeHtml(item.title)}</h3><p class="wr-meta">${escapeHtml(paperMeta(item))}</p></div>
      ${verdictBody(result)}
      <details class="wr-more" data-id="${escapeHtml(item.id)}"${verdict === 'unverified' ? ' open' : ''}>${summaryHtml(t('writing:action.showPassages', { count: item.passages.length }))}${passages}</details>
    </div>
    <div class="wr-item-actions">
      ${sourceButton(item.doc_id, result?.page || item.passages[0]?.page)}
      <button type="button" class="wr-link" data-action="cite" data-key="${escapeHtml(item.citekey)}">${copyActionIconHtml('copy', 12)}<span data-copy-label>${escapeHtml(t('library:citation.copyCite'))}</span></button>
    </div>
  </li>`
}

const VERDICT_ORDER = ['supports', 'contradicts', 'partial', 'unverified', undefined]

function evidenceResults(run) {
  if (!run.items) return run.error ? '' : legendHtml()
  if (!run.items.length) return `<p class="wr-empty">${escapeHtml(t('writing:evidence.empty'))}</p>`
  const verdictOf = item => run.verdicts[item.id]?.verdict
  const settled = run.items.filter(item => verdictOf(item) !== 'unrelated')
    .sort((a, b) => VERDICT_ORDER.indexOf(verdictOf(a)) - VERDICT_ORDER.indexOf(verdictOf(b)))
  const unrelated = run.items.filter(item => verdictOf(item) === 'unrelated')
  const card = item => evidenceCard(item, run.verdicts[item.id], run.running)
  return `${settled.length ? `<ul class="wr-items">${settled.map(card).join('')}</ul>` : `<p class="wr-empty">${escapeHtml(t('writing:evidence.noneSettles'))}</p>`}
    ${unrelated.length ? `<details class="wr-unrelated">${summaryHtml(t('writing:evidence.unrelated', { count: unrelated.length }))}<ul class="wr-items">${unrelated.map(card).join('')}</ul></details>` : ''}
    ${run.terms.length ? `<p class="wr-foot">${escapeHtml(t('writing:evidence.terms', { terms: run.terms.join(', ') }))}</p>` : ''}`
}

const CITATION_RE = /\\[a-z]*cite[a-z]*\*?(?:\[[^\]]*\]){0,2}\{[^}]*\}|\[-?@[^\]]+\]/gi

function checkResults(run) {
  if (!run.items) return run.error ? '' : legendHtml()
  if (!run.items.length) return `<p class="wr-empty">${escapeHtml(t('writing:check.none'))}</p>`
  const verdictOf = item => item.doc_id ? run.verdicts[item.id]?.verdict || (run.running ? 'pending' : 'unverified') : 'missing'
  const counts = new Map()
  for (const item of run.items) counts.set(verdictOf(item), (counts.get(verdictOf(item)) || 0) + 1)
  const summary = ['contradicts', 'unrelated', 'missing', 'partial', 'unverified', 'supports', 'pending'].filter(v => counts.has(v))
    .map(v => `<span class="wr-count">${verdictLabel(v)}${counts.get(v)}</span>`).join('')
  return `<div class="wr-summary">${summary}</div>
    ${run.skipped ? `<p class="wr-notice">${escapeHtml(t('writing:check.skipped', { shown: run.items.length, skipped: run.skipped }))}</p>` : ''}
    <ul class="wr-items">${run.items.map(item => {
      const result = run.verdicts[item.id]
      return `<li class="wr-item">
        ${verdictLabel(verdictOf(item))}
        <div class="wr-item-body">
          <p class="wr-sentence">${escapeHtml(item.sentence).replace(CITATION_RE, '<code>$&</code>')}</p>
          <p class="wr-meta"><code>${escapeHtml(item.key)}</code>${escapeHtml(item.title)}</p>
          ${item.doc_id ? verdictBody(result) : `<p class="wr-reason">${escapeHtml(t('writing:check.missing'))}</p>`}
        </div>
        ${item.doc_id ? `<div class="wr-item-actions">${sourceButton(item.doc_id, result?.page)}</div>` : ''}
      </li>`
    }).join('')}</ul>
    <p class="wr-foot">${escapeHtml(t('writing:check.limits'))}</p>`
}

// ── the draft ──

const ON_PAGE = { text: escapeHtml, cite: keys => ` <span class="wr-keys">[${escapeHtml(keys.join(', '))}]</span>` }
const citekeys = () => Object.fromEntries(Object.values(state.draft.papers).map(paper => [paper.doc_id, paper.citekey]))

function draftResults(run) {
  if (!run.sentences.length) return ''
  const active = run.sentences[run.active]
  const body = draftParagraphs(run.sentences.map((sentence, index) => ({ ...sentence, index }))).map(paragraph => `<p>${paragraph.map(sentence => {
    // A real button cannot wrap with the text around it, and the draft has to read as prose.
    return `<span role="button" tabindex="0" class="wr-draft-sentence${sentence.evidence.length ? '' : ' no-evidence'}" data-action="sentence" data-index="${sentence.index}" aria-pressed="${sentence.index === run.active}">${formatSentence(sentence, citekeys(), ON_PAGE)}</span>`
  }).join(' ')}</p>`).join('')
  const evidence = !active ? `<p class="wr-reason">${escapeHtml(t('writing:draft.evidenceHint'))}</p>`
    : active.evidence.length ? active.evidence.map(source => `<div class="wr-source"><h4 class="wr-title">${escapeHtml(run.papers[source.doc_id]?.title)}</h4>${passageHtml(source.doc_id, source)}</div>`).join('')
      : `<p class="wr-reason">${escapeHtml(t('writing:draft.noEvidence'))}</p>`
  const unused = run.running ? [] : Object.values(run.papers).filter(paper => !run.cited.includes(paper.doc_id))
  return `<div class="wr-draft-bar">
      <button type="button" class="btn btn-secondary" data-action="copy-draft" data-format="latex">${copyActionIconHtml('copy', 13)}<span data-copy-label>${escapeHtml(t('writing:draft.copyLatex'))}</span></button>
      <button type="button" class="btn btn-secondary" data-action="copy-draft" data-format="markdown">${copyActionIconHtml('copy', 13)}<span data-copy-label>${escapeHtml(t('writing:draft.copyMarkdown'))}</span></button>
      <button type="button" class="btn btn-secondary" data-action="bib"${run.bibtex ? '' : ' disabled'}>${escapeHtml(t('library:citation.downloadBib'))}</button>
      <button type="button" class="btn btn-secondary" data-action="verify-draft"${run.running ? ' disabled' : ''}>${escapeHtml(t('writing:draft.verify'))}</button>
    </div>
    <div class="wr-draft-layout">
      <div class="wr-draft-text" lang="${escapeHtml(run.writtenIn)}">${body}</div>
      <aside class="wr-draft-evidence" aria-live="polite"><h3>${escapeHtml(t('writing:draft.evidence'))}</h3>${evidence}</aside>
    </div>
    ${unused.length ? `<p class="wr-foot">${escapeHtml(t('writing:draft.unused', { titles: unused.map(paper => paper.title).join(' · ') }))}</p>` : ''}`
}

const RESULTS = { evidence: evidenceResults, check: checkResults, draft: draftResults }
const hasResults = (tool, run) => tool === 'draft' ? run.sentences.length > 0 : run.items !== null

function renderResults(tool) {
  const panel = part(`#wr-panel-${tool}`)
  if (!panel) return
  const run = state[tool]
  const stage = run.running ? (STAGES[run.stage?.stage] || STAGES.search)(run.stage || {}) : ''
  panel.querySelector('.wr-status').innerHTML = [
    stage && `<p class="wr-stage">${escapeHtml(stage)}</p>`,
    run.error && `<p class="wr-error" role="alert">${icon('alertTriangle', 15, 'aria-hidden="true"')}<span>${escapeHtml(run.error)}</span></p>`,
    ...run.notices.map(({ code, detail }) => `<p class="wr-notice">${escapeHtml(NOTICES[code]?.(detail))}</p>`),
  ].filter(Boolean).join('')
  // Verdicts arrive one batch at a time: passages the reader has opened stay open.
  const results = panel.querySelector('.wr-results')
  const opened = new Set([...results.querySelectorAll('.wr-more[open]')].map(details => details.dataset.id))
  results.innerHTML = run.running && !hasResults(tool, run) ? skeletonLines(stage) : RESULTS[tool](run)
  if (run.running) for (const details of results.querySelectorAll('.wr-more')) details.open ||= opened.has(details.dataset.id)
  updateRunButton(tool)
}

function updateRunButton(tool) {
  const button = part(`#wr-panel-${tool} .wr-run`)
  if (!button) return
  const run = state[tool]
  button.classList.toggle('btn-primary', !run.running)
  button.classList.toggle('btn-secondary', run.running)
  button.textContent = run.running ? t('writing:action.stop') : TOOL_COPY[tool]().run
  button.disabled = !run.running && (tool === 'draft' ? run.selected.size < MIN_PAPERS : !run.input.trim())
}

// ── running a tool ──

const REQUESTS = {
  evidence: run => ({ claim: run.input.trim() }),
  check: run => ({ text: run.input }),
  draft: run => ({ doc_ids: [...run.selected], focus: run.focus.trim(), language: run.language }),
}

function attachRunStream(tool, run, openStream) {
  const finish = (error = '') => {
    run.running = false
    run.error = error
    renderResults(tool)
  }
  let failure = ''
  const onEvent = (name, payload) => {
    if (name === 'status') run.stage = payload
    else if (name === 'notice') run.notices.push(payload)
    else if (name === 'candidates' || name === 'claims') Object.assign(run, { items: payload.items, terms: payload.terms, skipped: payload.skipped })
    else if (name === 'verdicts') for (const item of payload.items) run.verdicts[item.id] = item
    else if (name === 'papers') run.papers = Object.fromEntries(payload.items.map(paper => [paper.doc_id, paper]))
    else if (name === 'sentence') run.sentences.push(payload)
    else if (name === 'done') Object.assign(run, { bibtex: payload.bibtex || '', cited: payload.cited_doc_ids || [] })
    else if (name === 'error') failure = ERRORS[payload.code]?.() || payload.message
    if (name !== 'done' && name !== 'error') renderResults(tool)
  }
  const abort = openStream({
    onToken: () => {},
    onEvent,
    onJobId: jobId => { run.jobId = jobId },
    onDone: () => finish(),
    onError: error => finish(failure || error.message),
  })
  aborts[tool] = ({ cancelServer = true } = {}) => {
    abort?.({ cancelServer })
    if (run.running) finish()
  }
  renderResults(tool)
}

function start(tool) {
  const run = Object.assign(state[tool], freshRun(), { running: true })
  if (tool === 'evidence') run.terms = []
  if (tool === 'check') run.skipped = 0
  if (tool === 'draft') Object.assign(run, { papers: {}, sentences: [], active: null, bibtex: '', cited: [], writtenIn: run.language })
  attachRunStream(tool, run, handlers => streamEvents(`/writing/${tool}`, REQUESTS[tool](run), handlers))
}

export function getActiveWritingTool() {
  return state.tool
}

export function openWritingTool(tool, { jobId = null } = {}) {
  if (!TOOLS.includes(tool)) return
  if (part(`#wr-tab-${tool}`)) selectTool(tool)
  else state.tool = tool
  if (!jobId) return
  const current = state[tool]
  if (current.jobId === jobId && (current.running || hasResults(tool, current))) return
  aborts[tool]?.({ cancelServer: false })
  const run = Object.assign(state[tool], freshRun(), { running: true, jobId })
  if (tool === 'evidence') run.terms = []
  if (tool === 'check') run.skipped = 0
  if (tool === 'draft') Object.assign(run, { papers: {}, sentences: [], active: null, bibtex: '', cited: [], writtenIn: run.language })
  attachRunStream(tool, run, handlers => replayBackgroundJobEventsAPI(jobId, handlers))
}

// ── the page ──

function paperListHtml() {
  const run = state.draft
  if (!documents) return skeletonLines(t('writing:draft.loading'))
  if (!documents.length) return `<p class="wr-empty">${escapeHtml(t('writing:draft.noPapers'))}</p>`
  const needle = run.filter.trim().toLowerCase()
  const shown = documents.filter(doc => !needle || `${doc.title} ${doc.meta}`.toLowerCase().includes(needle))
  if (!shown.length) return `<p class="wr-empty">${escapeHtml(t('writing:draft.noMatch'))}</p>`
  return shown.map(doc => {
    const checked = run.selected.has(doc.id)
    return `<label class="wr-pick"><input type="checkbox" value="${escapeHtml(doc.id)}"${checked ? ' checked' : ''}${!checked && run.selected.size >= MAX_PAPERS ? ' disabled' : ''} />
      <span><strong>${escapeHtml(doc.title)}</strong><small>${escapeHtml(doc.meta)}</small></span></label>`
  }).join('')
}

function renderPaperList() {
  const list = part('.wr-picks')
  if (!list) return
  const focused = document.activeElement?.closest('.wr-pick') ? document.activeElement.value : null
  const top = list.scrollTop
  list.innerHTML = paperListHtml()
  list.scrollTop = top
  if (focused) list.querySelector(`input[value="${CSS.escape(focused)}"]`)?.focus()
  part('.wr-pick-count').textContent = `${state.draft.selected.size}/${MAX_PAPERS}`
  updateRunButton('draft')
}

const textField = (tool, label, placeholder, attributes) => `<div class="wr-field">
    <label for="wr-${tool}-text">${escapeHtml(label)}</label>
    <p class="wr-hint" id="wr-${tool}-hint">${escapeHtml(TOOL_COPY[tool]().hint)}</p>
    <textarea class="wr-input" id="wr-${tool}-text" aria-describedby="wr-${tool}-hint" ${attributes} data-field="input" placeholder="${escapeHtml(placeholder)}">${escapeHtml(state[tool].input)}</textarea></div>`

const FIELDS = {
  evidence: () => textField('evidence', t('writing:evidence.label'), t('writing:evidence.placeholder'), 'rows="3" maxlength="1000"'),
  check: () => textField('check', t('writing:check.label'), t('writing:check.placeholder'), 'rows="7" maxlength="40000" spellcheck="false"'),
  draft: () => `<p class="wr-hint">${escapeHtml(TOOL_COPY.draft().hint)}</p><div class="wr-draft-form">
    <fieldset class="wr-picker"><legend>${escapeHtml(t('writing:draft.papers'))} <span class="wr-pick-count"></span></legend>
      <input type="search" class="wr-input" data-field="filter" value="${escapeHtml(state.draft.filter)}" placeholder="${escapeHtml(t('writing:draft.search'))}" aria-label="${escapeHtml(t('writing:draft.search'))}" />
      <div class="wr-picks"></div></fieldset>
    <div class="wr-draft-options">
      <label class="wr-field"><span>${escapeHtml(t('writing:draft.focus'))}</span>
        <textarea class="wr-input" rows="4" maxlength="2000" data-field="focus" placeholder="${escapeHtml(t('writing:draft.focusPlaceholder'))}">${escapeHtml(state.draft.focus)}</textarea></label>
      <label class="wr-field"><span>${escapeHtml(t('writing:draft.language'))}</span>
        <select class="wr-input" data-field="language" aria-label="${escapeHtml(t('writing:draft.language'))}">${DRAFT_LANGUAGES.map(([code, name]) => `<option value="${code}"${code === state.draft.language ? ' selected' : ''}>${name}</option>`).join('')}</select></label>
    </div></div>`,
}

function shellHtml() {
  return `<div class="wr-page">
    <div class="wr-tabs" role="tablist" aria-label="${escapeHtml(t('writing:tool.label'))}">${TOOLS.map(tool =>
      `<button type="button" role="tab" id="wr-tab-${tool}" class="wr-tab" data-action="tool" data-tool="${tool}" aria-controls="wr-panel-${tool}">${escapeHtml(TOOL_COPY[tool]().name)}</button>`).join('')}</div>
    ${TOOLS.map(tool => `<section class="wr-panel" role="tabpanel" id="wr-panel-${tool}" aria-labelledby="wr-tab-${tool}" data-tool="${tool}">
      <form class="wr-form">${FIELDS[tool]()}
        <div class="wr-submit"><button type="submit" class="btn wr-run"></button><div class="wr-status" role="status"></div></div></form>
      <div class="wr-results"></div>
    </section>`).join('')}
  </div>`
}

function selectTool(tool, { focus = false, animate = false } = {}) {
  const prevTool = state.tool
  state.tool = tool
  for (const name of TOOLS) {
    const tab = part(`#wr-tab-${name}`)
    tab.setAttribute('aria-selected', String(name === tool))
    tab.tabIndex = name === tool ? 0 : -1
    part(`#wr-panel-${name}`).hidden = name !== tool
  }
  if (animate && prevTool && prevTool !== tool) {
    const prevIdx = TOOLS.indexOf(prevTool)
    const nextIdx = TOOLS.indexOf(tool)
    const direction = prevIdx >= 0 && nextIdx >= 0 ? Math.sign(nextIdx - prevIdx) : 0
    animateDirectionalReveal(part(`#wr-panel-${tool}`), { direction, axis: 'x', distance: 12, duration: 210 })
  }
  if (focus) part(`#wr-tab-${tool}`).focus()
}

const ACTIONS = {
  tool: button => selectTool(button.dataset.tool, { animate: true }),
  open: button => host.openDocumentPage?.(button.dataset.doc, button.dataset.pageNum),
  cite: button => copy(formatCiteCommand([button.dataset.key]), button),
  sentence: button => {
    state.draft.active = Number(button.dataset.index)
    renderResults('draft')
    part(`.wr-draft-sentence[data-index="${state.draft.active}"]`)?.focus()
  },
  'copy-draft': button => copy(draftText(button.dataset.format), button),
  bib: () => triggerBlobDownload(state.draft.bibtex, 'related-work.bib', 'application/x-bibtex;charset=utf-8'),
  'verify-draft': () => {
    aborts.check?.()
    state.check.input = draftText('latex')
    part('#wr-panel-check [data-field="input"]').value = state.check.input
    selectTool('check', { focus: true })
    start('check')
  },
}

const draftText = format => formatDraft(state.draft.sentences, citekeys(), format)

const copy = (text, button) => copyTextWithFeedback(text, {
  button, copiedLabel: t('library:citation.copied'), onError: () => host.showToast?.(t('library:citation.copyFailed'), 'error'),
})

function attachListeners(root) {
  root.addEventListener('click', event => {
    const button = event.target.closest('[data-action]')
    if (button) ACTIONS[button.dataset.action](button)
  })
  root.addEventListener('submit', event => {
    event.preventDefault()
    const { tool } = event.target.closest('.wr-panel').dataset
    if (state[tool].running) aborts[tool]?.()
    else start(tool)
  })
  const onField = event => {
    const tool = event.target.closest('.wr-panel')?.dataset.tool
    if (!tool) return
    const pick = event.target.closest('.wr-pick')
    if (pick) {
      if (event.type !== 'change') return
      state.draft.selected[event.target.checked ? 'add' : 'delete'](event.target.value)
      renderPaperList()
    } else if (event.target.dataset.field) {
      state[tool][event.target.dataset.field] = event.target.value
      if (event.target.dataset.field === 'filter') renderPaperList()
      else updateRunButton(tool)
    }
  }
  root.addEventListener('input', onField)
  root.addEventListener('change', onField)
  root.addEventListener('keydown', event => {
    if (event.target.matches('.wr-tab')) {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key]
      if (step) selectTool(TOOLS[(TOOLS.indexOf(state.tool) + step + TOOLS.length) % TOOLS.length], { focus: true })
    } else if (event.target.matches('.wr-draft-sentence') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      event.target.click()
    } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && event.target.matches('textarea')) {
      event.target.form.requestSubmit()
    }
  })
}

async function loadDocuments(root, generation) {
  try {
    const { documents: docs = [] } = await fetchLibrary({ documentMode: 'research' })
    documents = docs.map(doc => {
      const bib = doc.metadata?.bibliography || {}
      return { id: doc.id, title: bib.title || doc.metadata?.title || doc.filename, meta: paperMeta({ authors: bib.authors || [], year: bib.year }) }
    })
    const known = new Set(documents.map(doc => doc.id))
    for (const id of state.draft.selected) if (!known.has(id)) state.draft.selected.delete(id)
  } catch (error) {
    if (generation === renderGeneration) part('.wr-picks').innerHTML = `<p class="wr-error" role="alert">${escapeHtml(error.message)}</p>`
    return
  }
  if (generation === renderGeneration) renderPaperList()
}

export async function renderWritingPage(nextHost = {}) {
  const root = pageEl()
  if (!root) return
  host = nextHost
  const generation = ++renderGeneration
  if (!root.dataset.bound) {
    root.dataset.bound = 'true'
    attachListeners(root)
  }
  // Coming back keeps the text and results; only a new interface language rebuilds the page.
  if (!root.firstElementChild || root.dataset.locale !== getLocale()) {
    root.dataset.locale = getLocale()
    root.innerHTML = shellHtml()
    selectTool(state.tool)
    bindSlidingIndicator(part('.wr-tabs'), { itemSelector: '.wr-tab', variant: 'pill', duration: 0.24 })
    TOOLS.forEach(renderResults)
    renderPaperList()
  }
  await loadDocuments(root, generation)
}

document.addEventListener('easypaper:locale-changed', () => {
  if (pageEl()?.classList.contains('active')) void renderWritingPage(host)
})
