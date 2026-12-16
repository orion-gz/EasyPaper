import { setStatusState } from './statusState.js'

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

export const relationLabel = (relation, t) => ({
  uses: t('viewer:referenceRanking.relation.uses'),
  extends: t('viewer:referenceRanking.relation.extends'),
  baseline: t('viewer:referenceRanking.relation.baseline'),
  contrasts: t('viewer:referenceRanking.relation.contrasts'),
  background: t('viewer:referenceRanking.relation.background'),
})[relation] || ''

export const relevanceLabel = (item, t) => Number.isFinite(item.score)
  ? t('viewer:referenceRanking.relevance', { score: item.score }) : t('viewer:referenceRanking.unranked')

const rankingError = (error, t) => error === 'external_processing_blocked'
  ? t('viewer:referenceRanking.blocked') : t('viewer:referenceRanking.error')

// Why the paper cites a reference and what it is about, the same on every surface.
function explanation(item, t) {
  const concepts = node('p', 'reference-concepts', item.concepts.join(' · '))
  concepts.setAttribute('aria-label', `${t('viewer:referenceRanking.concepts')}: ${item.concepts.join(', ')}`)
  return [node('span', 'reference-relation', relationLabel(item.relation, t)), node('p', '', item.reason), concepts]
}

// The part of the citation preview that shows the ranking of the cited references.
export function renderReferenceCards(container, keys, state, { t, onRun, onAnalyze, reposition }) {
  const ranked = keys.filter(key => state.items[key])
  // Unchanged cards stay in place so an update elsewhere does not take the keyboard focus.
  const signature = JSON.stringify([state.status, state.error, keys.map(key =>
    [key, state.items[key], state.pendingKeys.has(key), state.failedKeys.has(key)])])
  if (container.dataset.signature === signature && container.childElementCount) return
  container.dataset.signature = signature
  const focused = container.contains(document.activeElement)
    ? document.activeElement.closest('.reference-analysis-card')?.dataset.refKey : undefined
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

  container.replaceChildren()
  if (ranked.length) {
    for (const key of ranked) {
      const item = state.items[key]
      const rank = item.rank ? `${t('viewer:referenceRanking.rank', { rank: item.rank })} · ` : ''
      const element = card(key, `${keys.length > 1 ? `[${key}] ` : ''}${rank}${relevanceLabel(item, t)}`)
      if (item.reason) element.append(...explanation(item, t))
      else if (state.pendingKeys.has(key)) status(element, t('viewer:referenceRanking.explaining'), 'loading')
      else {
        if (state.failedKeys.has(key)) status(element, t('viewer:referenceRanking.explainError'), 'error')
        element.append(actionButton(t('viewer:referenceRanking.explain'), () => onAnalyze(key)))
      }
    }
    container.append(node('small', 'reference-disclaimer', t('viewer:referenceRanking.disclaimer')))
  } else if (!['idle', 'no_references'].includes(state.status)) {
    const element = card('')
    if (state.status === 'checking') status(element, t('viewer:referenceRanking.checking'), 'loading')
    else if (state.status === 'loading') status(element, t('viewer:referenceRanking.loading'), 'loading')
    else {
      if (state.status === 'error') status(element, rankingError(state.error, t), 'error')
      element.append(actionButton(state.status === 'error' ? t('viewer:referenceRanking.retry')
        : t('viewer:referenceRanking.runFromPreview'), () => onRun()))
    }
  }
  if (focused !== undefined) {
    const target = [...container.children].find(element => element.dataset.refKey === focused) || container.firstElementChild
    ;(target?.querySelector('button') || target)?.focus()
  }
  reposition()
}
