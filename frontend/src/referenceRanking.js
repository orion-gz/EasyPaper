import { extractCitationTitle } from './citationSearch.js'
import { setStatusState } from './statusState.js'
import { applyLanguageAttributes } from './i18n.js'
import { copyActionIconHtml } from './citationCopy.js'
import { icon } from './icons.js'

// The ranking of the open paper's references. The sidebar, the highlighted citations and the citation
// preview all read this one state, so they always show the same relevance.
const empty = () => ({ status: 'idle', top: [], items: {}, error: null, pendingKeys: new Set(), failedKeys: new Set() })

export function createReferenceRankingController({ fetchRanking, runRanking, analyzeItem, isAutomatic, onChange }) {
  let generation = 0
  let context = null
  let attempted = false
  let state = empty()
  const set = change => { state = { ...state, ...change }; onChange(state) }
  const accept = ({ status, top = [], items = {} }) => set({ status, top, items, error: null })
  // `error` is a server error code where there is one.
  const fail = error => set({ status: 'error', error: error.code || 'failed' })
  const change = (keys, key, present) => { const next = new Set(keys); next[present ? 'add' : 'delete'](key); return next }

  function close() {
    generation++
    context = null
    set(empty())
  }

  async function open(nextContext, { hasReferences }) {
    const token = ++generation
    context = nextContext
    attempted = false
    set({ ...empty(), status: hasReferences ? 'checking' : 'no_references' })
    if (!hasReferences) return
    try {
      const result = await fetchRanking(nextContext)
      if (token !== generation) return
      accept(result)
      schedule()
    } catch (error) {
      if (token === generation) fail(error)
    }
  }

  // `force` ranks again; the previous result stays visible until the new one arrives.
  async function run(force = false) {
    if (!context || ['checking', 'loading', 'no_references'].includes(state.status)) return
    const token = generation
    attempted = true
    set({ status: 'loading', error: null })
    try {
      const result = await runRanking(context, force)
      if (token === generation) accept(result)
    } catch (error) {
      if (token === generation) fail(error)
    }
  }

  // Automatic ranking happens at most once per opened paper, also when the switch is turned on later.
  function schedule() {
    if (state.status === 'not_analyzed' && !attempted && isAutomatic()) void run()
  }

  async function analyze(key) {
    if (!state.items[key]) return run()
    if (state.pendingKeys.has(key)) return
    const token = generation
    set({ pendingKeys: change(state.pendingKeys, key, true), failedKeys: change(state.failedKeys, key, false) })
    let item = null
    try {
      item = await analyzeItem(context, key)
    } catch { /* shown on the reference itself */ }
    if (token !== generation) return
    set({
      pendingKeys: change(state.pendingKeys, key, false),
      failedKeys: change(state.failedKeys, key, !item),
      items: item ? { ...state.items, [key]: item } : state.items,
    })
  }

  return { open, close, run, schedule, analyze, getState: () => state }
}

const node = (tag, className, text) => {
  const element = document.createElement(tag)
  if (className) element.className = className
  if (text) element.textContent = text
  return element
}

const actionButton = (label, run) => {
  const button = node('button', 'citation-tooltip-action-btn', label)
  button.type = 'button'
  button.addEventListener('click', run)
  return button
}

/** One entry of the citation preview's action bar: an icon over a short label, the full wording on hover. */
export function setCitationAction(button, iconName, label, title, iconAttributes = '') {
  button.innerHTML = icon(iconName, 16, `aria-hidden="true" ${iconAttributes}`)
  const text = node('span', '', label)
  text.dataset.copyLabel = ''
  button.append(text)
  button.title = title
}

export const relationLabel = (relation, t) => ({
  uses: t('viewer:referenceRanking.relation.uses'),
  extends: t('viewer:referenceRanking.relation.extends'),
  baseline: t('viewer:referenceRanking.relation.baseline'),
  contrasts: t('viewer:referenceRanking.relation.contrasts'),
  background: t('viewer:referenceRanking.relation.background'),
})[relation] || ''

export const relevanceLabel = (item, t) => Number.isFinite(item.score)
  ? t('viewer:referenceRanking.relevance', { score: item.score }) : t('viewer:referenceRanking.unranked')

export const rankingError = (error, t) => error === 'external_processing_blocked'
  ? t('viewer:referenceRanking.blocked') : t('viewer:referenceRanking.error')

// Why the paper cites a reference and what it is about, the same on every surface.
function explanation(item, t, targetLang = null) {
  const reason = node('p', '', item.reason)
  const concepts = node('p', 'reference-concepts', item.concepts.join(' · '))
  concepts.setAttribute('aria-label', `${t('viewer:referenceRanking.concepts')}: ${item.concepts.join(', ')}`)
  const lang = item?.target_lang || targetLang
  applyLanguageAttributes(reason, lang)
  applyLanguageAttributes(concepts, lang)
  return [node('span', 'reference-relation', relationLabel(item.relation, t)), reason, concepts]
}

// The part of the citation preview that shows the ranking of the cited references. `runButton` starts the
// ranking from the action bar and is hidden once there is a result.
export function renderReferenceCards(container, keys, state, { t, targetLang = null, runButton, onAnalyze, reposition }) {
  const ranked = keys.filter(key => state.items[key])
  // Unchanged cards stay in place so an update elsewhere does not take the keyboard focus.
  const signature = JSON.stringify([state.status, state.error, targetLang || '', keys.map(key =>
    [key, state.items[key], state.pendingKeys.has(key), state.failedKeys.has(key)])])
  if (container.dataset.signature === signature && container.childElementCount) return
  container.dataset.signature = signature
  const focused = container.contains(document.activeElement)
    ? document.activeElement.closest('.reference-analysis-card')?.dataset.refKey : undefined
  const runHadFocus = document.activeElement === runButton
  const card = (key, heading) => {
    const element = node('section', 'reference-analysis-card')
    element.dataset.refKey = key
    element.tabIndex = -1
    if (heading) element.append(node('strong', '', heading))
    container.append(element)
    return element
  }
  const status = (parent, message, kind) => {
    const element = node('p')
    setStatusState(element, message, kind)
    parent.append(element)
  }

  const busy = ['checking', 'loading'].includes(state.status)
  runButton.hidden = Boolean(ranked.length) || ['idle', 'no_references'].includes(state.status)
  // Still focusable while it works, so the keyboard position survives.
  runButton.setAttribute('aria-disabled', String(busy))
  setCitationAction(runButton, 'sparkles', state.status === 'error' ? t('viewer:referenceRanking.retry')
    : t('viewer:citationTooltip.analyzeValue'), t('viewer:referenceRanking.runFromPreview'))

  container.replaceChildren()
  if (ranked.length) {
    for (const key of ranked) {
      const item = state.items[key]
      const rank = item.rank ? `${t('viewer:referenceRanking.rank', { rank: item.rank })} · ` : ''
      const element = card(key, `${keys.length > 1 ? `[${key}] ` : ''}${rank}${relevanceLabel(item, t)}`)
      if (item.reason) element.append(...explanation(item, t, targetLang))
      else if (state.pendingKeys.has(key)) status(element, t('viewer:referenceRanking.explaining'), 'loading')
      else {
        if (state.failedKeys.has(key)) status(element, t('viewer:referenceRanking.explainError'), 'error')
        element.append(actionButton(t('viewer:referenceRanking.explain'), () => onAnalyze(key)))
      }
    }
    container.append(node('small', 'reference-disclaimer', t('viewer:referenceRanking.disclaimer')))
  } else if (state.status === 'error') status(card(''), rankingError(state.error, t), 'error')
  else if (busy) {
    status(card(''), t(state.status === 'checking' ? 'viewer:referenceRanking.checking' : 'viewer:referenceRanking.loading'), 'loading')
  }
  if (focused !== undefined) {
    const target = [...container.children].find(element => element.dataset.refKey === focused) || container.firstElementChild
    ;(target?.querySelector('button') || target)?.focus()
  } else if (runHadFocus && runButton.hidden) container.firstElementChild?.focus()
  reposition()
}

/** Authors and year of a bibliography entry; empty where the entry does not show them. */
export function citationSource(text, title) {
  const plain = text.replace(/\*\*/g, '')
  const year = plain.match(/\b(?:19|20)\d{2}(?![\d-])/)?.[0] || ''
  const authors = plain.slice(0, Math.max(0, plain.indexOf(title))).replace(/^\s*(?:\[[^\]]+\]|\d+[.)]?)\s*/, '')
    .replace(/\(?\b(?:19|20)\d{2}[a-z]?\b.*$/, '').replace(/[\s.,:;"“'(]+$/, '')
  // Initials keep their dot: "Lawhern, V. J."
  return { authors: /\b[A-Z]$/.test(authors) ? `${authors}.` : authors, year }
}

/**
 * Wire 1-click Copy BibTeX and Copy `\cite{}` buttons into the citation hover card's action bar
 * (placed after the existing resolve/scholar actions to preserve keyboard focus order).
 */
export function ensureCitationTooltipCopyActions(actionsContainer, { t, onCopyBibtex, onCopyCite }) {
  if (!actionsContainer) return
  const ensureBtn = (className, iconName, label, title, handler) => {
    let btn = actionsContainer.querySelector(`.${className}`)
    if (!btn) {
      btn = node('button', `citation-tooltip-action-btn ${className}`)
      btn.type = 'button'
      btn.addEventListener('click', event => {
        event.stopPropagation()
        btn._citationCopyHandler?.(btn)
      })
      actionsContainer.append(btn)
    }
    // A "Copied" label of the previous reference must not come back later.
    clearTimeout(Number(btn.dataset.copyTimer || 0))
    btn.classList.remove('is-copied')
    setCitationAction(btn, iconName, label, title)
    // Lies over the action's own icon and takes its place while the button is `is-copied`.
    btn.querySelector('svg').insertAdjacentHTML('afterend', icon('check', 16, 'class="citation-action-check" aria-hidden="true"'))
    btn._citationCopyHandler = handler
    return btn
  }
  if (onCopyBibtex) ensureBtn('citation-tooltip-copy-bibtex-btn', 'copy', 'BibTeX', t('viewer:citation.copyBibtex'), onCopyBibtex)
  if (onCopyCite) ensureBtn('citation-tooltip-copy-cite-btn', 'code', '\\cite{}', t('viewer:citation.copyCite'), onCopyCite)
}

/**
 * The "related work" tab of the reader sidebar. `links` holds the looked-up online links by reference:
 * 'loading', null (none found) or { url, title }.
 */
export function renderRelatedReferences(container, state, {
  t, targetLang = null, refMap, links, onRun, onJump, onOpenLibrary, onResolve, scholarUrl,
  onDownloadBib, onCopyBibtex, onCopyCite,
}) {
  const controls = () => [...container.querySelectorAll('button, a[href]')]
  const hadFocus = container.contains(document.activeElement)
  const focusIndex = controls().indexOf(document.activeElement)
  const busy = ['idle', 'checking', 'loading'].includes(state.status)
  const message = (text, kind, action) => {
    const element = node('div', 'related-references-status')
    setStatusState(element, text, kind, { action })
    return element
  }
  container.setAttribute('aria-busy', String(busy))
  container.replaceChildren()

  if (state.top.length) {
    const rerun = node('button', 'related-references-rerun', busy ? t('viewer:referenceRanking.loading') : t('viewer:referenceRanking.rerun'))
    rerun.type = 'button'
    // Still focusable while it works, so the keyboard position survives.
    rerun.setAttribute('aria-disabled', String(busy))
    rerun.addEventListener('click', () => onRun(true))
    const headerActions = node('div', 'related-references-header-actions')
    headerActions.append(rerun)
    if (onDownloadBib) {
      const downloadBib = node('button', 'related-references-download-bib-btn', t('viewer:referenceRanking.downloadBib'))
      downloadBib.type = 'button'
      downloadBib.addEventListener('click', () => onDownloadBib(downloadBib))
      headerActions.append(downloadBib)
    }
    container.append(node('p', 'related-references-note', t('viewer:referenceRanking.disclaimer')), headerActions)
    if (state.status === 'error') container.append(message(rankingError(state.error, t), 'error'))
    const list = node('ol', 'related-references-list')
    for (const key of state.top) list.append(relatedReference(key, state.items[key]))
    container.append(list)
  } else if (state.status === 'no_references') container.append(message(t('viewer:referenceRanking.noReferences')))
  else if (['idle', 'checking'].includes(state.status)) container.append(message(t('viewer:referenceRanking.checking'), 'loading'))
  else if (state.status === 'loading') container.append(message(t('viewer:referenceRanking.loading'), 'loading'))
  else if (state.status === 'error') {
    container.append(message(rankingError(state.error, t), 'error', { label: t('viewer:referenceRanking.retry'), run: () => onRun() }))
  } else if (state.status === 'not_analyzed') {
    const emptyActions = node('div', 'related-references-header-actions')
    emptyActions.append(actionButton(t('viewer:referenceRanking.run'), () => onRun()))
    if (onDownloadBib) {
      const downloadBib = actionButton(t('viewer:referenceRanking.downloadBib'), event => onDownloadBib(event.currentTarget))
      downloadBib.classList.add('related-references-download-bib-btn')
      emptyActions.append(downloadBib)
    }
    container.append(node('p', 'related-references-note', t('viewer:referenceRanking.empty')), emptyActions)
  }

  if (hadFocus) (controls()[Math.max(0, Math.min(focusIndex, controls().length - 1))] || container).focus({ preventScroll: true })

  function relatedReference(key, item) {
    const text = refMap[key] || item.text || ''
    const title = extractCitationTitle(text) || text
    const { authors, year } = citationSource(text, title)
    const element = node('li', 'related-reference')
    element.dataset.refKey = key

    const heading = node('div', 'related-reference-heading')
    const name = node(item.library_doc_id ? 'button' : 'span', 'related-reference-title', title)
    if (item.library_doc_id) {
      name.type = 'button'
      name.setAttribute('aria-label', t('viewer:referenceRanking.openInLibrary', { title }))
      name.addEventListener('click', () => onOpenLibrary(item.library_doc_id))
    }
    const score = node('span', 'related-reference-score', `${item.score}%`)
    score.title = relevanceLabel(item, t)
    score.setAttribute('role', 'img')
    score.setAttribute('aria-label', relevanceLabel(item, t))
    heading.append(name, score)

    const source = node('div', 'related-reference-source')
    source.title = text
    if (authors) source.append(node('span', 'related-reference-authors', authors))
    if (year) source.append(node('span', '', year))

    const pages = node('div', 'related-reference-pages')
    pages.setAttribute('role', 'group')
    pages.setAttribute('aria-label', t('viewer:referenceRanking.citedOn'))
    for (const page of item.pages) {
      const button = node('button', 'related-reference-page', `p.${page}`)
      button.type = 'button'
      button.setAttribute('aria-label', t('viewer:referenceRanking.jump', { page }))
      button.addEventListener('click', () => onJump(key, page))
      pages.append(button)
    }
    if (!item.pages.length) {
      pages.append(node('span', 'related-references-note', t('viewer:referenceRanking.notLocated')))
      if (item.entry_page) {
        const button = node('button', 'related-reference-page', t('viewer:referenceRanking.listPage', { page: item.entry_page }))
        button.type = 'button'
        button.addEventListener('click', () => onJump(key, item.entry_page))
        pages.append(button)
      }
    }

    const [relation, reason, concepts] = explanation(item, t, targetLang)
    const badges = node('div', 'related-reference-badges')
    badges.append(relation)
    if (item.library_doc_id) badges.append(node('span', 'reference-relation', t('viewer:referenceRanking.inLibrary')))
    element.append(heading, source, badges, reason, concepts, pages, actions(key, text, item))
    return element
  }

  function actions(key, text, item) {
    const row = node('div', 'related-reference-actions')
    const link = links.get(key)
    if (link?.url) {
      const anchor = node('a', 'related-reference-link', link.title || link.url)
      Object.assign(anchor, { href: link.url, target: '_blank', rel: 'noopener' })
      row.append(anchor)
    } else {
      const label = link === 'loading' ? t('viewer:referenceRanking.resolving') : t('viewer:referenceRanking.resolve')
      const button = node('button', '', label)
      button.type = 'button'
      button.addEventListener('click', () => { if (links.get(key) !== 'loading') onResolve(key) })
      row.append(button)
      if (link === null) row.append(node('span', 'related-references-note', t('viewer:referenceRanking.resolveNone')))
    }
    const scholar = node('a', 'related-reference-link', 'Scholar')
    Object.assign(scholar, { href: scholarUrl(text), target: '_blank', rel: 'noopener' })
    row.append(scholar)
    if (onCopyBibtex) {
      const bibBtn = node('button', 'related-reference-copy-bibtex-btn')
      bibBtn.type = 'button'
      bibBtn.innerHTML = copyActionIconHtml('copy', 12)
      const bibLabel = node('span', '', t('viewer:citation.copyBibtex'))
      bibLabel.dataset.copyLabel = ''
      bibBtn.append(bibLabel)
      bibBtn.addEventListener('click', () => onCopyBibtex(key, text, item, bibBtn))
      row.append(bibBtn)
    }
    if (onCopyCite) {
      const citeBtn = node('button', 'related-reference-copy-cite-btn')
      citeBtn.type = 'button'
      citeBtn.innerHTML = copyActionIconHtml('code', 12)
      const citeLabel = node('span', '', t('viewer:citation.copyCite'))
      citeLabel.dataset.copyLabel = ''
      citeBtn.append(citeLabel)
      citeBtn.addEventListener('click', () => onCopyCite(key, text, item, citeBtn))
      row.append(citeBtn)
    }
    return row
  }
}
