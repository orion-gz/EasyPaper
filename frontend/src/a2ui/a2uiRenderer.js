/**
 * EasyPaper Vanilla DOM Renderer for A2UI v1.0 surfaces (Option B — Hybrid).
 * Renders all 25 atomic reader primitives (including declarative `ArchitectureDiagram`,
 * zero-eval `FormulaExplorer`, `AlgorithmStepper`, `LineScatterChart`, `MatrixHeatmap`,
 * `Timeline`, and `CompareDiff`) + isolated `SandboxVisual`, handles live `dataModel`
 * reactivity (`{{ /path }}`, `visibleWhen`, `reveal_answers`), incremental streaming
 * patches (`a2ui_patch`), and local / agent action dispatch.
 */

import '../styles/a2ui.css'
import { icon } from '../icons.js'
import {
  isValidSurfacePayload,
  createSurfaceStore,
  buildAgentActionPayload,
  normalizePointer,
} from './a2uiSurfaceStore.js'
import { createSandboxVisualElement } from './sandboxVisualHost.js'
import {
  computeArchitectureLayout,
  computeArchitectureSubgraph,
  visualTextUnits,
} from './architectureLayout.js'
import { applyLanguageAttributes } from '../i18n.js'
import { parseMathExpression, sampleCurvePoints } from './formulaMath.js'
import { computeLineScatterLayout, computeHeatmapScale, formatCompactTick } from './chartLayout.js'
import { compareTableCellValues } from './tableSort.js'

const LOCAL_ACTIONS = new Set([
  'jump_page', 'open_document', 'save_memo', 'copy_text',
  'compare_docs', 'set_state', 'toggle_state', 'reveal_answers',
])
const AGENT_ACTIONS = new Set(['submit_form', 'submit_quiz', 'ask_followup', 'deep_dive'])
const SVG_NS = 'http://www.w3.org/2000/svg'
const FORMULA_SERIES_TONES = ['accent', 'info', 'success', 'warning']
let svgUidSeq = 0

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null) node.setAttribute(k, String(v))
  }
  return node
}

function safeMarkdownHtml(text, formatMarkdown) {
  if (!text) return ''
  if (typeof formatMarkdown === 'function') return formatMarkdown(text)
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br>')
}

function stripOuterMathDelimiters(raw) {
  let s = String(raw || '').trim()
  if (s.startsWith('$$') && s.endsWith('$$') && s.length > 4) s = s.slice(2, -2).trim()
  else if (s.startsWith('$') && s.endsWith('$') && s.length > 2) s = s.slice(1, -1).trim()
  return s
}

function formatAxisTick(num) {
  if (!Number.isFinite(num)) return ''
  const abs = Math.abs(num)
  if (abs === 0) return '0'
  if (abs >= 10000 || abs < 0.01) return num.toExponential(1)
  if (Number.isInteger(num)) return String(num)
  return String(Number(num.toFixed(2)))
}

function ownCellValue(row, key) {
  if (!row || typeof row !== 'object' || !Object.prototype.hasOwnProperty.call(row, key)) return ''
  return String(row[key] ?? '')
}

function truncateSvgLabel(text, maxUnits) {
  const s = String(text || '').trim()
  if (!s) return ''
  const limit = Math.max(1, Number(maxUnits) || 1)
  if (visualTextUnits(s) <= limit) return s
  const budget = Math.max(1, limit - 1)
  let acc = ''
  let used = 0
  for (const ch of s) {
    const w = visualTextUnits(ch)
    if (acc && used + w > budget) break
    acc += ch
    used += w
  }
  return acc.trimEnd() + '…'
}

export function cleanupA2uiSurfaces(rootEl) {
  if (!rootEl) return
  if (typeof rootEl._a2uiCleanup === 'function') {
    try { rootEl._a2uiCleanup() } catch { /* ignore */ }
  }
  if (typeof rootEl.querySelectorAll !== 'function') return
  rootEl.querySelectorAll('.a2ui-surface').forEach((el) => {
    if (typeof el._a2uiCleanup === 'function') {
      try { el._a2uiCleanup() } catch { /* ignore */ }
    }
  })
}

export function createA2uiBuildingIndicator(t) {
  const el = document.createElement('div')
  el.className = 'a2ui-building-indicator'
  el.setAttribute('role', 'status')
  el.setAttribute('aria-live', 'polite')
  const label = typeof t === 'function' ? t('chat:a2ui.building') : 'Building interactive widget…'
  el.innerHTML = `<span class="a2ui-building-dot" aria-hidden="true"></span><span></span>`
  el.querySelector('span:last-child').textContent = label
  return el
}

export function renderA2uiSurface(surfacePayload, options = {}) {
  if (!isValidSurfacePayload(surfacePayload)) return null

  const {
    formatMarkdown,
    onRenderMath,
    onLocalAction,
    onAgentAction,
    disableAgentActions = false,
    artifactId = '',
    onOpenArtifact = null,
    hideExportToolbar = false,
    resolveDocTitle,
    allowSandboxVisual = true,
    sandboxBridgeContext = {},
    t: rawT,
    store: externalStore = null,
  } = options

  const t = (key, params) => (typeof rawT === 'function' ? rawT(key, params) : key)
  const resolveLabel = (val, key, fallback) => {
    const bare = key.includes(':') ? key.split(':').slice(1).join(':') : key
    return val && val !== key && val !== bare ? val : fallback
  }
  const effectiveOnAgentAction = disableAgentActions ? null : onAgentAction
  const resolvedArtifactId = String(artifactId || surfacePayload.artifactId || '').trim()
  const store = externalStore || createSurfaceStore(surfacePayload)
  const rootComp = store.getComponent(store.getRootId())
  const isPureSandboxRoot = rootComp?.type === 'SandboxVisual'
  const reactiveBindings = []
  const cleanups = []

  const renderMath = (targetEl) => {
    if (targetEl && typeof onRenderMath === 'function') {
      try { onRenderMath(targetEl) } catch { /* ignore */ }
    }
  }

  const dispatchAction = (rawAction, triggerButton = null) => {
    if (!rawAction || typeof rawAction !== 'object') return false
    const name = String(rawAction.name || rawAction.actionName || '').trim()
    const scope = String(rawAction.scope || '').toLowerCase() ||
      (LOCAL_ACTIONS.has(name) ? 'local' : (AGENT_ACTIONS.has(name) ? 'agent' : ''))

    if (scope === 'local') {
      if (!LOCAL_ACTIONS.has(name)) return false
      if (name === 'set_state') {
        store.setAtPath(rawAction.path, rawAction.value)
        return true
      }
      if (name === 'toggle_state') {
        store.toggleAtPath(rawAction.path)
        return true
      }
      if (name === 'reveal_answers') {
        store.setRevealed(true)
        return true
      }
      if (typeof onLocalAction === 'function') {
        onLocalAction({ ...rawAction, scope: 'local', name }, triggerButton)
        return true
      }
      return false
    }

    if (scope === 'agent') {
      if (!AGENT_ACTIONS.has(name)) return false
      if (typeof effectiveOnAgentAction === 'function') {
        const built = buildAgentActionPayload({ ...rawAction, scope: 'agent', name }, store)
        const dispatched = effectiveOnAgentAction(built)
        if (dispatched !== false && triggerButton && (name === 'submit_form' || name === 'submit_quiz')) {
          triggerButton.dataset.submitted = 'true'
          const labelSpan = triggerButton.querySelector(':scope > span')
          if (labelSpan) labelSpan.textContent = t('chat:a2ui.submitted')
          else triggerButton.textContent = t('chat:a2ui.submitted')
        }
        return dispatched !== false
      }
    }
    return false
  }

  const makePageBadge = (docId, pageNum, quote = '') => {
    if (!pageNum) return null
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'a2ui-page-pill'
    const docTitle = docId && typeof resolveDocTitle === 'function' ? resolveDocTitle(docId) : null
    const shortTitle = docTitle && docTitle.length > 22 ? docTitle.slice(0, 21) + '…' : docTitle
    btn.textContent = shortTitle ? `${shortTitle} · p.${pageNum}` : `p.${pageNum}`
    btn.title = t('chat:a2ui.jumpPageTitle', { page: pageNum })
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      dispatchAction({
        scope: 'local',
        name: 'jump_page',
        doc_id: docId || undefined,
        page_num: pageNum,
        quote: quote || undefined,
      }, btn)
    })
    return btn
  }

  const renderNode = (compId, depth = 0, ancestors = new Set()) => {
    if (!compId || depth > 7 || ancestors.has(compId)) return null
    const comp = store.getComponent(compId)
    if (!comp) return null

    const nextAnc = new Set(ancestors)
    nextAnc.add(compId)
    let el = null

    switch (comp.type) {
      case 'Column':
      case 'Row':
      case 'Grid': {
        el = document.createElement('div')
        const kindClass = comp.type === 'Column' ? 'a2ui-col' : comp.type === 'Row' ? 'a2ui-row' : 'a2ui-grid'
        el.className = `${kindClass} a2ui-gap-${comp.gap || 'sm'}`
        if (comp.type === 'Grid' && comp.columns) {
          el.dataset.columns = String(comp.columns)
        }
        if (comp.type === 'Row' && comp.wrap === false) {
          el.classList.add('a2ui-row--nowrap')
        }
        for (const chId of comp.children || []) {
          const childEl = renderNode(chId, depth + 1, nextAnc)
          if (childEl) el.appendChild(childEl)
        }
        break
      }

      case 'Card': {
        el = document.createElement('section')
        el.className = `a2ui-card a2ui-tone-${comp.tone || 'default'}`
        if (comp.title || comp.subtitle || comp.badge) {
          const head = document.createElement('div')
          head.className = 'a2ui-card-head'
          const titles = document.createElement('div')
          titles.className = 'a2ui-card-titles'
          if (comp.title) {
            const h = document.createElement('h4')
            h.className = 'a2ui-card-title'
            applyLanguageAttributes(h, null, { autoDir: true })
            h.textContent = comp.title
            titles.appendChild(h)
          }
          if (comp.subtitle) {
            const sub = document.createElement('div')
            sub.className = 'a2ui-card-subtitle'
            applyLanguageAttributes(sub, null, { autoDir: true })
            sub.textContent = comp.subtitle
            titles.appendChild(sub)
          }
          head.appendChild(titles)
          if (comp.badge) {
            const b = document.createElement('span')
            b.className = `a2ui-badge a2ui-badge--${comp.tone || 'neutral'}`
            b.textContent = comp.badge
            head.appendChild(b)
          }
          el.appendChild(head)
        }
        if ((comp.children || []).length) {
          const body = document.createElement('div')
          body.className = 'a2ui-card-body'
          for (const chId of comp.children) {
            const childEl = renderNode(chId, depth + 1, nextAnc)
            if (childEl) body.appendChild(childEl)
          }
          el.appendChild(body)
        }
        break
      }

      case 'Tabs': {
        el = document.createElement('div')
        el.className = 'a2ui-tabs'
        const tablist = document.createElement('div')
        tablist.className = 'a2ui-tablist'
        tablist.setAttribute('role', 'tablist')
        const panelsWrap = document.createElement('div')
        panelsWrap.className = 'a2ui-tabpanels'

        const tabs = comp.tabs || []
        const validIds = new Set(tabs.map(tab => tab.id))
        const bindPath = comp.bindPath ? normalizePointer(comp.bindPath) : null
        const resolveTabId = (candidate) => {
          if (candidate && validIds.has(candidate)) return candidate
          if (comp.defaultTabId && validIds.has(comp.defaultTabId)) return comp.defaultTabId
          return tabs[0]?.id
        }
        let activeTabId = resolveTabId(bindPath ? store.getAtPath(bindPath) : comp.defaultTabId)

        const tabButtons = []
        const tabPanels = new Map()

        const syncTabDom = (tid) => {
          const resolved = resolveTabId(tid)
          activeTabId = resolved
          tabButtons.forEach(btn => {
            const isActive = btn.dataset.tabId === resolved
            btn.setAttribute('aria-selected', isActive ? 'true' : 'false')
            btn.tabIndex = isActive ? 0 : -1
            btn.classList.toggle('active', isActive)
          })
          tabPanels.forEach((panel, pid) => {
            panel.hidden = pid !== resolved
          })
        }

        const selectTab = (tid) => {
          if (bindPath) store.setAtPath(bindPath, tid)
          else syncTabDom(tid)
        }

        const tabIdPrefix = `a2ui_tab_${store.getSurfaceId().replace(/[^a-zA-Z0-9_-]/g, '')}_${comp.id.replace(/[^a-zA-Z0-9_-]/g, '')}`

        tabs.forEach((tab, idx) => {
          const btnId = `${tabIdPrefix}_btn_${idx}`
          const panelId = `${tabIdPrefix}_panel_${idx}`
          const btn = document.createElement('button')
          btn.type = 'button'
          btn.id = btnId
          btn.className = 'a2ui-tab-btn'
          btn.setAttribute('role', 'tab')
          btn.setAttribute('aria-controls', panelId)
          btn.dataset.tabId = tab.id
          btn.textContent = tab.label
          btn.addEventListener('click', () => selectTab(tab.id))
          btn.addEventListener('keydown', (ev) => {
            if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
              ev.preventDefault()
              const dir = ev.key === 'ArrowRight' ? 1 : -1
              const nextIdx = (idx + dir + tabs.length) % tabs.length
              selectTab(tabs[nextIdx].id)
              tabButtons[nextIdx].focus()
            } else if (ev.key === 'Home') {
              ev.preventDefault()
              selectTab(tabs[0].id)
              tabButtons[0].focus()
            } else if (ev.key === 'End') {
              ev.preventDefault()
              const lastIdx = tabs.length - 1
              selectTab(tabs[lastIdx].id)
              tabButtons[lastIdx].focus()
            }
          })
          tablist.appendChild(btn)
          tabButtons.push(btn)

          const panel = document.createElement('div')
          panel.id = panelId
          panel.className = 'a2ui-tabpanel'
          panel.setAttribute('role', 'tabpanel')
          panel.setAttribute('aria-labelledby', btnId)
          const childEl = renderNode(tab.childId, depth + 1, nextAnc)
          if (childEl) panel.appendChild(childEl)
          panelsWrap.appendChild(panel)
          tabPanels.set(tab.id, panel)
        })

        syncTabDom(activeTabId)
        if (bindPath) {
          reactiveBindings.push(() => {
            syncTabDom(store.getAtPath(bindPath))
          })
        }
        el.append(tablist, panelsWrap)
        break
      }

      case 'Collapsible': {
        el = document.createElement('details')
        el.className = 'a2ui-collapsible'
        if (comp.defaultOpen) el.open = true
        const summary = document.createElement('summary')
        summary.className = 'a2ui-collapsible-summary'
        const titleSpan = document.createElement('span')
        titleSpan.className = 'a2ui-collapsible-title'
        titleSpan.textContent = comp.title
        summary.appendChild(titleSpan)
        const meta = document.createElement('span')
        meta.className = 'a2ui-collapsible-meta'
        if (comp.badge) {
          const b = document.createElement('span')
          b.className = 'a2ui-badge a2ui-badge--neutral'
          b.textContent = comp.badge
          meta.appendChild(b)
        }
        const pgBadge = makePageBadge(comp.doc_id, comp.page_num)
        if (pgBadge) meta.appendChild(pgBadge)
        summary.appendChild(meta)
        el.appendChild(summary)

        const content = document.createElement('div')
        content.className = 'a2ui-collapsible-body'
        for (const chId of comp.children || []) {
          const childEl = renderNode(chId, depth + 1, nextAnc)
          if (childEl) content.appendChild(childEl)
        }
        el.appendChild(content)
        break
      }

      case 'Text': {
        el = document.createElement('div')
        el.className = `a2ui-text a2ui-text--${comp.variant || 'body'}`
        applyLanguageAttributes(el, null, { autoDir: true })
        const updateText = (shouldRenderMath = false) => {
          const raw = comp.bindPath
            ? String(store.getAtPath(comp.bindPath) ?? comp.text ?? '')
            : store.interpolateTemplate(comp.text || '')
          el.innerHTML = safeMarkdownHtml(raw, formatMarkdown)
          if (shouldRenderMath) renderMath(el)
        }
        updateText(false)
        if (comp.bindPath || /\{\{/.test(comp.text || '')) {
          reactiveBindings.push(() => updateText(true))
        }
        break
      }

      case 'Badge': {
        el = document.createElement('span')
        el.className = `a2ui-badge a2ui-badge--${comp.tone || 'neutral'}`
        el.textContent = comp.label
        break
      }

      case 'Metric': {
        el = document.createElement('div')
        el.className = 'a2ui-metric'
        const top = document.createElement('div')
        top.className = 'a2ui-metric-top'
        const lbl = document.createElement('span')
        lbl.className = 'a2ui-metric-label'
        lbl.textContent = comp.label
        top.appendChild(lbl)
        const pgBadge = makePageBadge(comp.doc_id, comp.page_num, comp.quote)
        if (pgBadge) top.appendChild(pgBadge)
        el.appendChild(top)

        const valRow = document.createElement('div')
        valRow.className = 'a2ui-metric-value-row'
        const valEl = document.createElement('span')
        valEl.className = 'a2ui-metric-value'
        valEl.textContent = comp.value
        valRow.appendChild(valEl)
        if (comp.delta) {
          const dEl = document.createElement('span')
          const inferredTone = comp.deltaTone || (String(comp.delta).startsWith('+') ? 'success' : String(comp.delta).startsWith('-') ? 'warning' : 'neutral')
          dEl.className = `a2ui-metric-delta a2ui-metric-delta--${inferredTone}`
          dEl.textContent = comp.delta
          valRow.appendChild(dEl)
        }
        el.appendChild(valRow)
        if (comp.note) {
          const noteEl = document.createElement('div')
          noteEl.className = 'a2ui-metric-note'
          applyLanguageAttributes(noteEl, null, { autoDir: true })
          noteEl.textContent = comp.note
          el.appendChild(noteEl)
        }
        break
      }

      case 'Progress': {
        el = document.createElement('div')
        el.className = 'a2ui-progress'
        const head = document.createElement('div')
        head.className = 'a2ui-progress-head'
        const lbl = document.createElement('span')
        lbl.className = 'a2ui-progress-label'
        lbl.textContent = comp.label || ''
        const valText = document.createElement('span')
        valText.className = 'a2ui-progress-value'
        head.append(lbl, valText)
        const track = document.createElement('div')
        track.className = 'a2ui-progress-track'
        const fill = document.createElement('div')
        fill.className = 'a2ui-progress-fill'
        track.appendChild(fill)
        el.append(head, track)
        if (comp.caption) {
          const cap = document.createElement('div')
          cap.className = 'a2ui-progress-caption'
          cap.textContent = comp.caption
          el.appendChild(cap)
        }
        const updateProgress = () => {
          const raw = comp.bindPath ? Number(store.getAtPath(comp.bindPath)) : Number(comp.value)
          const max = Number(comp.max) || 100
          const val = Number.isFinite(raw) ? Math.max(0, Math.min(max, raw)) : 0
          const pct = Math.round((val / max) * 100)
          fill.style.width = `${pct}%`
          valText.textContent = max === 100 ? `${pct}%` : `${val} / ${max}`
        }
        updateProgress()
        if (comp.bindPath) reactiveBindings.push(updateProgress)
        break
      }

      case 'Table': {
        el = document.createElement('div')
        el.className = 'a2ui-table-card'
        const cols = comp.columns || []
        const allRows = comp.rows || []
        let filterQuery = ''
        let sortKey = null
        let sortDir = 1

        if (comp.title || comp.searchable) {
          const bar = document.createElement('div')
          bar.className = 'a2ui-table-toolbar'
          if (comp.title) {
            const title = document.createElement('span')
            title.className = 'a2ui-table-title'
            title.textContent = comp.title
            bar.appendChild(title)
          }
          if (comp.searchable) {
            const input = document.createElement('input')
            input.type = 'search'
            input.className = 'a2ui-table-search'
            input.placeholder = t('chat:a2ui.tableSearchPlaceholder')
            input.addEventListener('input', () => {
              filterQuery = input.value.trim().toLowerCase()
              renderBody(true)
            })
            bar.appendChild(input)
          }
          el.appendChild(bar)
        }

        const scrollWrap = document.createElement('div')
        scrollWrap.className = 'a2ui-table-scroll'
        const table = document.createElement('table')
        table.className = 'a2ui-table'
        const thead = document.createElement('thead')
        const headTr = document.createElement('tr')
        const hasAnyPage = allRows.some(r => r._page_num)

        cols.forEach(col => {
          const th = document.createElement('th')
          if (col.align) th.style.textAlign = col.align
          if (comp.sortable) {
            const sortBtn = document.createElement('button')
            sortBtn.type = 'button'
            sortBtn.className = 'a2ui-sort-header'
            sortBtn.textContent = col.label
            sortBtn.addEventListener('click', () => {
              if (sortKey === col.key) sortDir *= -1
              else { sortKey = col.key; sortDir = 1 }
              headTr.querySelectorAll('.a2ui-sort-header').forEach(b => {
                b.dataset.sortDir = ''
              })
              sortBtn.dataset.sortDir = sortDir > 0 ? 'asc' : 'desc'
              renderBody(true)
            })
            th.appendChild(sortBtn)
          } else {
            th.textContent = col.label
          }
          headTr.appendChild(th)
        })
        if (hasAnyPage) {
          const thSrc = document.createElement('th')
          thSrc.textContent = t('chat:a2ui.sourceColumn')
          headTr.appendChild(thSrc)
        }
        thead.appendChild(headTr)
        table.appendChild(thead)

        const tbody = document.createElement('tbody')
        table.appendChild(tbody)
        scrollWrap.appendChild(table)
        el.appendChild(scrollWrap)

        const renderBody = (shouldRenderMath = false) => {
          tbody.innerHTML = ''
          let rows = allRows.map((row, origIdx) => ({ row, origIdx }))
          if (filterQuery) {
            rows = rows.filter(({ row }) =>
              cols.some(c => ownCellValue(row, c.key).toLowerCase().includes(filterQuery)),
            )
          }
          if (sortKey) {
            rows.sort((a, b) => compareTableCellValues(ownCellValue(a.row, sortKey), ownCellValue(b.row, sortKey), sortDir))
          }
          rows.forEach(({ row, origIdx }) => {
            const trEl = document.createElement('tr')
            if (comp.highlightRow === origIdx) trEl.classList.add('is-highlighted')
            cols.forEach(col => {
              const td = document.createElement('td')
              if (col.align) td.style.textAlign = col.align
              applyLanguageAttributes(td, null, { autoDir: true })
              td.innerHTML = safeMarkdownHtml(ownCellValue(row, col.key), formatMarkdown)
              trEl.appendChild(td)
            })
            if (hasAnyPage) {
              const tdSrc = document.createElement('td')
              const badge = makePageBadge(row._doc_id, row._page_num)
              if (badge) tdSrc.appendChild(badge)
              trEl.appendChild(tdSrc)
            }
            tbody.appendChild(trEl)
          })
          if (shouldRenderMath) renderMath(tbody)
        }
        renderBody(false)
        break
      }

      case 'BarChart': {
        el = document.createElement('div')
        el.className = 'a2ui-barchart'
        if (comp.title) {
          const h = document.createElement('div')
          h.className = 'a2ui-barchart-title'
          h.textContent = comp.title
          el.appendChild(h)
        }
        const items = comp.items || []
        const maxVal = comp.max || Math.max(...items.map(i => Math.abs(Number(i.value) || 0)), 1)
        const list = document.createElement('div')
        list.className = 'a2ui-barchart-list'
        items.forEach(item => {
          const row = document.createElement('div')
          row.className = 'a2ui-barchart-row'
          const head = document.createElement('div')
          head.className = 'a2ui-barchart-head'
          const lbl = document.createElement('span')
          lbl.className = 'a2ui-barchart-label'
          lbl.textContent = item.label
          const val = document.createElement('span')
          val.className = 'a2ui-barchart-val'
          val.textContent = item.displayValue || `${item.value}${comp.unit ? ` ${comp.unit}` : ''}`
          head.append(lbl, val)
          const track = document.createElement('div')
          track.className = 'a2ui-barchart-track'
          const bar = document.createElement('div')
          bar.className = `a2ui-barchart-bar a2ui-tone-${item.tone || 'accent'}`
          const pct = Math.max(2, Math.min(100, (Math.abs(Number(item.value) || 0) / maxVal) * 100))
          bar.style.width = `${pct}%`
          track.appendChild(bar)
          row.append(head, track)
          if (item.note) {
            const n = document.createElement('div')
            n.className = 'a2ui-barchart-note'
            n.textContent = item.note
            row.appendChild(n)
          }
          list.appendChild(row)
        })
        el.appendChild(list)
        break
      }

      case 'ArchitectureDiagram': {
        const layout = computeArchitectureLayout(comp.nodes, comp.edges, comp.direction)
        const nodeById = new Map(layout.nodes.map(n => [n.id, n]))
        const kindGlyphPath = (kind) => {
          switch (kind) {
            case 'input': return 'M 1.5 8.5 L 4.5 4 L 7.5 7.5 L 10.5 2.5'
            case 'attention': return 'M 2 3 C 5.5 3 6.5 9 10 9 M 2 9 C 5.5 9 6.5 3 10 3'
            case 'data': return 'M 2 2 H 5.2 V 5.2 H 2 Z M 6.8 2 H 10 V 5.2 H 6.8 Z M 2 6.8 H 5.2 V 10 H 2 Z M 6.8 6.8 H 10 V 10 H 6.8 Z'
            case 'loss': return 'M 6 1.8 A 4.2 4.2 0 1 0 6 10.2 A 4.2 4.2 0 1 0 6 1.8 Z M 6 4.4 A 1.6 1.6 0 1 0 6 7.6 A 1.6 1.6 0 1 0 6 4.4 Z'
            case 'output': return 'M 2.5 9.5 V 6 M 6 9.5 V 2.5 M 9.5 9.5 V 4.8'
            default: return 'M 6 1.5 L 10.8 4 L 6 6.5 L 1.2 4 Z M 1.5 6.8 L 6 9.2 L 10.5 6.8'
          }
        }

        const buildArchInstance = ({ isModal = false, initial3D = false, initialStep = -1, onExpandClick = null, onCloseModal = null } = {}) => {
          const rootEl = document.createElement('section')
          rootEl.className = `a2ui-arch${isModal ? ' a2ui-arch--modal' : ''}${initial3D ? ' is-3d' : ''}`

          const instanceCleanups = []
          const totalLayers = layout.layers.length
          let view3D = Boolean(initial3D)
          let activeStep = initialStep
          let playing = false
          let playTimer = null
          let selectedNodeId = null
          let hoveredNodeId = null
          let hoveredEdgeIdx = -1
          let zoomLevel = 1
          let tiltX = 24
          let tiltZ = -7

          // Header with title + interactive toolbar (Play, Step, 2D/3D, Zoom in modal, Expand/Close)
          const head = document.createElement('div')
          head.className = 'a2ui-arch-head'

          const titleWrapHead = document.createElement('div')
          titleWrapHead.className = 'a2ui-arch-title-wrap'
          const h = document.createElement(isModal ? 'h3' : 'h4')
          h.className = 'a2ui-arch-title'
          h.textContent = comp.title || t('chat:a2ui.sandboxBadge')
          titleWrapHead.appendChild(h)

          const stepBadge = document.createElement('span')
          stepBadge.className = 'a2ui-arch-step-badge hidden'
          titleWrapHead.appendChild(stepBadge)
          head.appendChild(titleWrapHead)

          const controls = document.createElement('div')
          controls.className = 'a2ui-arch-controls'

          const playBtn = document.createElement('button')
          playBtn.type = 'button'
          playBtn.className = 'a2ui-arch-ctrl-btn a2ui-arch-play-btn'
          playBtn.setAttribute('aria-pressed', 'false')

          const prevStepBtn = document.createElement('button')
          prevStepBtn.type = 'button'
          prevStepBtn.className = 'a2ui-arch-ctrl-btn a2ui-arch-step-btn'
          prevStepBtn.textContent = '‹'
          prevStepBtn.setAttribute('aria-label', t('chat:a2ui.algoPrev'))
          prevStepBtn.title = t('chat:a2ui.algoPrev')

          const nextStepBtn = document.createElement('button')
          nextStepBtn.type = 'button'
          nextStepBtn.className = 'a2ui-arch-ctrl-btn a2ui-arch-step-btn'
          nextStepBtn.textContent = '›'
          nextStepBtn.setAttribute('aria-label', t('chat:a2ui.algoNext'))
          nextStepBtn.title = t('chat:a2ui.algoNext')

          if (totalLayers > 1) {
            controls.append(playBtn, prevStepBtn, nextStepBtn)
          }

          const viewToggle = document.createElement('div')
          viewToggle.className = 'a2ui-arch-segmented'
          viewToggle.setAttribute('role', 'group')

          const btn2d = document.createElement('button')
          btn2d.type = 'button'
          btn2d.className = `a2ui-arch-seg-btn${view3D ? '' : ' is-active'}`
          btn2d.dataset.view = '2d'
          btn2d.textContent = t('chat:a2ui.archView2d')
          btn2d.setAttribute('aria-pressed', String(!view3D))

          const btn3d = document.createElement('button')
          btn3d.type = 'button'
          btn3d.className = `a2ui-arch-seg-btn${view3D ? ' is-active' : ''}`
          btn3d.dataset.view = '3d'
          btn3d.textContent = t('chat:a2ui.archView3d')
          btn3d.setAttribute('aria-pressed', String(view3D))

          viewToggle.append(btn2d, btn3d)
          controls.appendChild(viewToggle)

          let zoomLabelEl = null
          if (isModal) {
            const zoomOutBtn = document.createElement('button')
            zoomOutBtn.type = 'button'
            zoomOutBtn.className = 'a2ui-arch-ctrl-btn a2ui-arch-zoom-btn'
            zoomOutBtn.textContent = '−'
            zoomOutBtn.setAttribute('aria-label', 'Zoom out')

            zoomLabelEl = document.createElement('span')
            zoomLabelEl.className = 'a2ui-arch-zoom-readout'
            zoomLabelEl.textContent = '100%'

            const zoomInBtn = document.createElement('button')
            zoomInBtn.type = 'button'
            zoomInBtn.className = 'a2ui-arch-ctrl-btn a2ui-arch-zoom-btn'
            zoomInBtn.textContent = '+'
            zoomInBtn.setAttribute('aria-label', 'Zoom in')

            zoomOutBtn.addEventListener('click', () => setZoom(zoomLevel - 0.15))
            zoomInBtn.addEventListener('click', () => setZoom(zoomLevel + 0.15))
            controls.append(zoomOutBtn, zoomLabelEl, zoomInBtn)
          }

          let actionExpandBtn = null
          if (!isModal && typeof onExpandClick === 'function') {
            actionExpandBtn = document.createElement('button')
            actionExpandBtn.type = 'button'
            actionExpandBtn.className = 'a2ui-arch-ctrl-btn a2ui-arch-expand-btn'
            actionExpandBtn.setAttribute('aria-expanded', 'false')
            actionExpandBtn.textContent = t('chat:a2ui.sandboxExpand')
            actionExpandBtn.addEventListener('click', () => onExpandClick({ view3D, activeStep }))
            controls.appendChild(actionExpandBtn)
          } else if (isModal && typeof onCloseModal === 'function') {
            const closeBtn = document.createElement('button')
            closeBtn.type = 'button'
            closeBtn.className = 'a2ui-arch-ctrl-btn a2ui-expand-close-btn'
            closeBtn.textContent = t('chat:a2ui.sandboxCollapse')
            closeBtn.addEventListener('click', () => onCloseModal())
            controls.appendChild(closeBtn)
          }

          head.appendChild(controls)
          rootEl.appendChild(head)

          const canvas = document.createElement('div')
          canvas.className = 'a2ui-arch-canvas'
          const stage = document.createElement('div')
          stage.className = 'a2ui-arch-stage'
          stage.style.setProperty('--arch-rx', `${tiltX}deg`)
          stage.style.setProperty('--arch-rz', `${tiltZ}deg`)

          const markerPrefix = `a2ui_m_${store.getSurfaceId().replace(/[^a-zA-Z0-9_-]/g, '')}_${comp.id.replace(/[^a-zA-Z0-9_-]/g, '')}_${++svgUidSeq}`

          const svg = svgEl('svg', {
            class: 'a2ui-arch-svg',
            viewBox: `0 0 ${layout.width} ${layout.height}`,
            width: layout.width,
            height: layout.height,
            role: 'img',
            'aria-label': comp.title || 'Architecture diagram',
          })

          const defs = svgEl('defs')
          const makeMarker = (id, cls) => {
            const m = svgEl('marker', {
              id,
              viewBox: '0 0 10 10',
              refX: '8.5',
              refY: '5',
              markerWidth: '6',
              markerHeight: '6',
              orient: 'auto-start-reverse',
            })
            m.appendChild(svgEl('path', { d: 'M 1 1.5 L 8.5 5 L 1 8.5 z', class: cls }))
            return m
          }
          defs.appendChild(makeMarker(`${markerPrefix}_solid`, 'a2ui-arch-arrow-fill'))
          defs.appendChild(makeMarker(`${markerPrefix}_skip`, 'a2ui-arch-arrow-skip-fill'))
          defs.appendChild(makeMarker(`${markerPrefix}_stack`, 'a2ui-arch-arrow-stack-fill'))
          defs.appendChild(makeMarker(`${markerPrefix}_active`, 'a2ui-arch-arrow-active-fill'))

          const pulseGlow = svgEl('filter', {
            id: `${markerPrefix}_glow`,
            x: '-60%',
            y: '-60%',
            width: '220%',
            height: '220%',
          })
          pulseGlow.appendChild(svgEl('feGaussianBlur', { stdDeviation: '2.2', result: 'blur' }))
          const merge = svgEl('feMerge')
          merge.appendChild(svgEl('feMergeNode', { in: 'blur' }))
          merge.appendChild(svgEl('feMergeNode', { in: 'SourceGraphic' }))
          pulseGlow.appendChild(merge)
          defs.appendChild(pulseGlow)
          svg.appendChild(defs)

          // Edges layer (ghost 2.5D depth edges + structural edge + animated flow overlay + signal pulse + label pill)
          const edgesGroup = svgEl('g', { class: 'a2ui-arch-edges' })
          const portsGroup = svgEl('g', { class: 'a2ui-arch-ports', 'aria-hidden': 'true' })
          const pulsesGroup = svgEl('g', { class: 'a2ui-arch-pulses', 'aria-hidden': 'true' })
          const edgeRecords = []

          layout.edges.forEach((edge, edgeIdx) => {
            const isDashed = edge.style === 'dashed' || edge.isSkip
            const edgeG = svgEl('g', {
              class: `a2ui-arch-edge-group${isDashed ? ' is-skip' : ''}`,
              'data-edge-index': edgeIdx,
              'data-from': edge.from,
              'data-to': edge.to,
            })

            if (Array.isArray(edge.ghostEdges) && edge.ghostEdges.length) {
              edge.ghostEdges.forEach((ge) => {
                const gAttrs = {
                  d: ge.pathD,
                  class: `a2ui-arch-edge a2ui-arch-edge--stack a2ui-arch-edge--stack-${ge.depth}`,
                  'aria-hidden': 'true',
                }
                if (ge.showArrow) {
                  gAttrs['marker-end'] = `url(#${markerPrefix}_stack)`
                }
                edgeG.appendChild(svgEl('path', gAttrs))
              })
            }

            const basePath = svgEl('path', {
              d: edge.pathD,
              class: `a2ui-arch-edge${isDashed ? ' is-skip' : ''}`,
              'marker-end': `url(#${markerPrefix}_${isDashed ? 'skip' : 'solid'})`,
            })
            edgeG.appendChild(basePath)

            const flowPath = svgEl('path', {
              d: edge.pathD,
              class: `a2ui-arch-edge-flow${isDashed ? ' is-skip' : ''}`,
              'aria-hidden': 'true',
            })
            edgeG.appendChild(flowPath)

            // Wide transparent hit corridor so hovering edges feels effortless
            const hitPath = svgEl('path', {
              d: edge.pathD,
              class: 'a2ui-arch-edge-hit',
            })
            hitPath.addEventListener('mouseenter', () => {
              hoveredEdgeIdx = edgeIdx
              syncVisualState()
            })
            hitPath.addEventListener('mouseleave', () => {
              if (hoveredEdgeIdx === edgeIdx) {
                hoveredEdgeIdx = -1
                syncVisualState()
              }
            })
            edgeG.appendChild(hitPath)

            if (edge.label) {
              const txt = truncateSvgLabel(edge.label, 20)
              const pillW = edge.labelWidth || Math.max(24, Math.ceil(visualTextUnits(txt) * 6 + 12))
              const anchor = edge.labelAnchor || 'middle'
              const pillX = anchor === 'start' ? edge.labelX - 5 : (anchor === 'end' ? edge.labelX - pillW + 5 : edge.labelX - pillW / 2)
              edgeG.appendChild(svgEl('rect', {
                x: pillX,
                y: edge.labelY - 10.5,
                width: pillW,
                height: 15,
                rx: 4,
                class: `a2ui-arch-edge-label-bg${isDashed ? ' is-skip' : ''}`,
                'aria-hidden': 'true',
              }))
              const lbl = svgEl('text', {
                x: edge.labelX,
                y: edge.labelY,
                'text-anchor': anchor,
                class: `a2ui-arch-edge-label${isDashed ? ' is-skip' : ''}`,
              })
              lbl.textContent = txt
              edgeG.appendChild(lbl)
            }

            if (edge.startPoint) {
              portsGroup.appendChild(svgEl('circle', {
                cx: edge.startPoint.x,
                cy: edge.startPoint.y,
                r: 2.5,
                class: `a2ui-arch-port a2ui-arch-port--out${isDashed ? ' is-skip' : ''}`,
                'data-node': edge.from,
                'data-edge-index': edgeIdx,
              }))
            }
            if (edge.endPoint) {
              portsGroup.appendChild(svgEl('circle', {
                cx: edge.endPoint.x,
                cy: edge.endPoint.y,
                r: 2.5,
                class: `a2ui-arch-port a2ui-arch-port--in${isDashed ? ' is-skip' : ''}`,
                'data-node': edge.to,
                'data-edge-index': edgeIdx,
              }))
            }

            const pulseDot = svgEl('circle', {
              cx: edge.startPoint ? edge.startPoint.x : 0,
              cy: edge.startPoint ? edge.startPoint.y : 0,
              r: isDashed ? 2.6 : 2.9,
              class: `a2ui-arch-pulse${isDashed ? ' is-skip' : ''}`,
              filter: `url(#${markerPrefix}_glow)`,
            })
            pulsesGroup.appendChild(pulseDot)

            edgesGroup.appendChild(edgeG)
            edgeRecords.push({
              idx: edgeIdx,
              edge,
              isDashed,
              group: edgeG,
              basePath,
              pulseDot,
              phaseOffset: (edgeIdx * 0.27) % 1,
            })
          })
          svg.appendChild(edgesGroup)

          // Inspector panel (below SVG)
          const inspector = document.createElement('div')
          inspector.className = 'a2ui-arch-inspector'
          const hintEl = document.createElement('div')
          hintEl.className = 'a2ui-arch-hint'
          hintEl.textContent = t('chat:a2ui.archHint')
          inspector.appendChild(hintEl)

          const renderInspectorForNode = (nodeData) => {
            inspector.innerHTML = ''
            if (!nodeData) {
              inspector.appendChild(hintEl)
              return
            }
            const detailBox = document.createElement('div')
            detailBox.className = 'a2ui-arch-detail'

            const top = document.createElement('div')
            top.className = 'a2ui-arch-detail-head'
            const titleWrap = document.createElement('div')
            titleWrap.className = 'a2ui-arch-detail-title-wrap'
            const nameEl = document.createElement('strong')
            nameEl.className = 'a2ui-arch-detail-name'
            nameEl.textContent = nodeData.label
            titleWrap.appendChild(nameEl)
            if (nodeData.shape) {
              const shapeEl = document.createElement('code')
              shapeEl.className = 'a2ui-arch-detail-shape'
              shapeEl.textContent = nodeData.shape
              titleWrap.appendChild(shapeEl)
            }
            if (nodeData.stackLabel) {
              const stackEl = document.createElement('span')
              stackEl.className = 'a2ui-arch-detail-stack'
              stackEl.textContent = nodeData.stackLabel
              titleWrap.appendChild(stackEl)
            }
            top.appendChild(titleWrap)

            const actions = document.createElement('div')
            actions.className = 'a2ui-arch-detail-actions'
            const pgBadge = makePageBadge(nodeData.doc_id, nodeData.page_num)
            if (pgBadge) {
              if (isModal && typeof onCloseModal === 'function') {
                pgBadge.addEventListener('click', () => onCloseModal())
              }
              actions.appendChild(pgBadge)
            }
            if (typeof effectiveOnAgentAction === 'function') {
              const askBtn = document.createElement('button')
              askBtn.type = 'button'
              askBtn.className = 'a2ui-btn a2ui-btn--ghost a2ui-btn--compact'
              askBtn.textContent = t('chat:a2ui.archAskDeepDive')
              askBtn.addEventListener('click', () => {
                if (isModal && typeof onCloseModal === 'function') onCloseModal()
                dispatchAction({
                  scope: 'agent',
                  name: 'deep_dive',
                  prompt: t('chat:a2ui.archDeepDivePrompt', { label: nodeData.label }),
                  context: { moduleId: nodeData.id, moduleLabel: nodeData.label, shape: nodeData.shape || '' },
                }, askBtn)
              })
              actions.appendChild(askBtn)
            }
            top.appendChild(actions)
            detailBox.appendChild(top)

            if (nodeData.detail) {
              const body = document.createElement('div')
              body.className = 'a2ui-arch-detail-body'
              applyLanguageAttributes(body, null, { autoDir: true })
              body.innerHTML = safeMarkdownHtml(nodeData.detail, formatMarkdown)
              renderMath(body)
              detailBox.appendChild(body)
            }
            inspector.appendChild(detailBox)
          }

          // Nodes layer
          const nodeGroupEls = new Map()
          const nodesGroup = svgEl('g', { class: 'a2ui-arch-nodes' })
          layout.nodes.forEach((n) => {
            const ariaParts = [n.label]
            if (n.stackLabel) ariaParts.push(n.stackLabel)
            if (n.shape) ariaParts.push(`(${n.shape})`)
            const g = svgEl('g', {
              class: `a2ui-arch-node a2ui-arch-node--${n.kind || 'module'}${n.isStacked ? ' is-stacked' : ''}`,
              transform: `translate(${n.x}, ${n.y})`,
              role: 'button',
              tabindex: '0',
              'data-node-id': n.id,
              'data-layer': n.layer,
              'aria-label': ariaParts.join(' '),
            })
            const tip = svgEl('title')
            tip.textContent = n.detail ? `${n.label} — ${n.detail}` : n.label
            g.appendChild(tip)

            // 3D prism extrusion shadow/depth face (revealed smoothly in 3D view mode)
            g.appendChild(svgEl('rect', {
              x: 5,
              y: 6,
              width: n.width,
              height: n.height,
              rx: 7,
              class: 'a2ui-arch-node-depth',
              'aria-hidden': 'true',
            }))

            if (n.isStacked && n.stackDepth > 0) {
              for (let d = n.stackDepth; d >= 1; d -= 1) {
                g.appendChild(svgEl('rect', {
                  x: d * n.stackStepX,
                  y: -d * n.stackStepY,
                  width: n.width,
                  height: n.height,
                  rx: 7,
                  class: `a2ui-arch-node-stack a2ui-arch-node-stack--${d}`,
                  'aria-hidden': 'true',
                }))
              }
            }

            g.appendChild(svgEl('rect', {
              x: 0,
              y: 0,
              width: n.width,
              height: n.height,
              rx: 7,
              class: 'a2ui-arch-node-rect',
            }))

            // Kind glyph medallion on left side when node has enough room
            const showGlyph = n.width >= 110
            const textCenterX = showGlyph ? (24 + (n.width - 28) / 2) : (n.width / 2)
            const textAvailW = showGlyph ? (n.width - 36) : (n.width - 18)

            if (showGlyph) {
              g.appendChild(svgEl('rect', {
                x: 8,
                y: Math.round((n.height - 20) / 2),
                width: 20,
                height: 20,
                rx: 5,
                class: 'a2ui-arch-node-icon-bg',
                'aria-hidden': 'true',
              }))
              const glyphG = svgEl('g', {
                transform: `translate(12, ${Math.round((n.height - 12) / 2)})`,
                class: 'a2ui-arch-node-icon',
                'aria-hidden': 'true',
              })
              glyphG.appendChild(svgEl('path', {
                d: kindGlyphPath(n.kind),
                fill: 'none',
                stroke: 'currentColor',
                'stroke-width': '1.35',
                'stroke-linecap': 'round',
                'stroke-linejoin': 'round',
              }))
              g.appendChild(glyphG)
            }

            const hasShape = Boolean(n.shape)
            const labelY = hasShape ? 22 : 31
            const maxLabelUnits = Math.max(8, Math.floor(textAvailW / 6.8))
            const labelEl = svgEl('text', {
              x: textCenterX,
              y: labelY,
              'text-anchor': 'middle',
              class: 'a2ui-arch-node-label',
            })
            labelEl.textContent = truncateSvgLabel(n.label, maxLabelUnits)
            g.appendChild(labelEl)

            if (hasShape) {
              const maxShapeUnits = Math.max(10, Math.floor(textAvailW / 6.2))
              const shapeStr = truncateSvgLabel(n.shape, maxShapeUnits)
              const shapePillW = Math.min(textAvailW, Math.max(36, Math.ceil(visualTextUnits(shapeStr) * 6.0 + 12)))
              g.appendChild(svgEl('rect', {
                x: textCenterX - shapePillW / 2,
                y: 29,
                width: shapePillW,
                height: 16,
                rx: 4,
                class: 'a2ui-arch-node-shape-bg',
                'aria-hidden': 'true',
              }))
              const shapeText = svgEl('text', {
                x: textCenterX,
                y: 40.5,
                'text-anchor': 'middle',
                class: 'a2ui-arch-node-shape',
              })
              shapeText.textContent = shapeStr
              g.appendChild(shapeText)
            }

            if (n.badge) {
              const badgeText = truncateSvgLabel(n.badge, 10)
              const bw = Math.max(26, Math.ceil(visualTextUnits(badgeText) * 6.5 + 10))
              const bx = n.isStacked ? 6 : n.width - bw - 5
              g.appendChild(svgEl('rect', {
                x: bx,
                y: -8,
                width: bw,
                height: 16,
                rx: 4,
                class: 'a2ui-arch-node-badge-bg',
              }))
              const bt = svgEl('text', {
                x: bx + bw / 2,
                y: 3,
                'text-anchor': 'middle',
                class: 'a2ui-arch-node-badge-text',
              })
              bt.textContent = badgeText
              g.appendChild(bt)
            }

            if (n.brace && n.stackLabel) {
              g.appendChild(svgEl('path', {
                d: n.brace.pathD,
                class: 'a2ui-arch-stack-brace',
                'aria-hidden': 'true',
              }))
              const braceLbl = svgEl('text', {
                x: n.brace.labelX,
                y: n.brace.labelY,
                'text-anchor': n.brace.labelAnchor || 'start',
                class: 'a2ui-arch-stack-label',
              })
              braceLbl.textContent = n.stackLabel
              g.appendChild(braceLbl)
            }

            g.addEventListener('mouseenter', () => {
              hoveredNodeId = n.id
              syncVisualState()
            })
            g.addEventListener('mouseleave', () => {
              if (hoveredNodeId === n.id) {
                hoveredNodeId = null
                syncVisualState()
              }
            })
            g.addEventListener('click', () => {
              stopPlayback()
              activeStep = -1
              if (selectedNodeId === n.id) {
                selectedNodeId = null
                renderInspectorForNode(null)
              } else {
                selectedNodeId = n.id
                renderInspectorForNode(n)
              }
              syncVisualState()
            })
            g.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault()
                g.dispatchEvent(new MouseEvent('click'))
              }
            })
            nodesGroup.appendChild(g)
            nodeGroupEls.set(n.id, g)
          })
          svg.appendChild(nodesGroup)
          svg.appendChild(portsGroup)
          svg.appendChild(pulsesGroup)

          const syncPlayButton = () => {
            playBtn.textContent = playing ? `❚❚ ${t('chat:a2ui.archPause')}` : `▶ ${t('chat:a2ui.archPlay')}`
            playBtn.setAttribute('aria-pressed', String(playing))
            playBtn.classList.toggle('is-active', playing)
          }

          const syncVisualState = () => {
            const focusNode = hoveredNodeId || selectedNodeId
            const focusSub = focusNode ? computeArchitectureSubgraph(layout.edges, focusNode) : null
            const hoveredEdge = hoveredEdgeIdx >= 0 ? layout.edges[hoveredEdgeIdx] : null
            const activeLayerNodes = activeStep >= 0 && activeStep < totalLayers
              ? new Set(layout.layers[activeStep])
              : null

            if (activeLayerNodes) {
              stepBadge.textContent = `${activeStep + 1} / ${totalLayers}`
              stepBadge.classList.remove('hidden')
            } else {
              stepBadge.classList.add('hidden')
            }

            nodeGroupEls.forEach((g, nid) => {
              const nd = nodeById.get(nid)
              const isSelected = nid === selectedNodeId
              const isActiveStep = Boolean(activeLayerNodes?.has(nid))
              const isVisited = Boolean(activeLayerNodes && nd && nd.layer < activeStep)
              let isConnected = false
              let isDimmed = false

              if (hoveredEdge) {
                isConnected = nid === hoveredEdge.from || nid === hoveredEdge.to
                isDimmed = !isConnected
              } else if (focusSub) {
                isConnected = focusSub.nodeIds.has(nid)
                isDimmed = !isConnected
              } else if (activeLayerNodes) {
                isDimmed = !isActiveStep && !isVisited
              }

              g.classList.toggle('is-selected', isSelected)
              g.classList.toggle('is-active-step', isActiveStep)
              g.classList.toggle('is-visited-step', isVisited)
              g.classList.toggle('is-connected', isConnected)
              g.classList.toggle('is-dimmed', isDimmed)
            })

            edgeRecords.forEach((rec) => {
              let isActiveEdge = false
              let isConnected = false
              let isDimmed = false

              if (hoveredEdge) {
                isActiveEdge = rec.idx === hoveredEdgeIdx
                isDimmed = !isActiveEdge
              } else if (focusSub) {
                isConnected = focusSub.edgeIndices.has(rec.idx)
                isDimmed = !isConnected
              } else if (activeLayerNodes) {
                isActiveEdge = activeLayerNodes.has(rec.edge.from)
                const srcLayer = nodeById.get(rec.edge.from)?.layer ?? 0
                isConnected = srcLayer < activeStep
                isDimmed = !isActiveEdge && !isConnected
              }

              rec.group.classList.toggle('is-edge-active', isActiveEdge)
              rec.group.classList.toggle('is-edge-connected', isConnected)
              rec.group.classList.toggle('is-dimmed', isDimmed)
              rec.pulseDot.classList.toggle('is-active', isActiveEdge || isConnected)
              rec.pulseDot.classList.toggle('is-dimmed', isDimmed)
              const markerKey = (isActiveEdge || isConnected)
                ? `${markerPrefix}_active`
                : `${markerPrefix}_${rec.isDashed ? 'skip' : 'solid'}`
              rec.basePath.setAttribute('marker-end', `url(#${markerKey})`)
            })
          }

          const stopPlayback = () => {
            playing = false
            if (playTimer !== null) {
              clearInterval(playTimer)
              playTimer = null
            }
            syncPlayButton()
          }

          const applyStep = (stepIdx) => {
            if (totalLayers <= 0) return
            const wrapped = ((stepIdx % totalLayers) + totalLayers) % totalLayers
            activeStep = wrapped
            selectedNodeId = null
            const firstId = layout.layers[wrapped]?.[0]
            renderInspectorForNode(firstId ? nodeById.get(firstId) : null)
            syncVisualState()
          }

          playBtn.addEventListener('click', () => {
            if (playing) {
              stopPlayback()
              return
            }
            playing = true
            syncPlayButton()
            applyStep(activeStep < 0 ? 0 : activeStep + 1)
            playTimer = setInterval(() => {
              if (!rootEl.isConnected) {
                stopPlayback()
                return
              }
              applyStep(activeStep + 1)
            }, 1350)
          })

          prevStepBtn.addEventListener('click', () => {
            stopPlayback()
            applyStep(activeStep <= 0 ? totalLayers - 1 : activeStep - 1)
          })

          nextStepBtn.addEventListener('click', () => {
            stopPlayback()
            applyStep(activeStep < 0 ? 0 : activeStep + 1)
          })

          const setView3D = (enabled) => {
            view3D = Boolean(enabled)
            rootEl.classList.toggle('is-3d', view3D)
            btn2d.classList.toggle('is-active', !view3D)
            btn3d.classList.toggle('is-active', view3D)
            btn2d.setAttribute('aria-pressed', String(!view3D))
            btn3d.setAttribute('aria-pressed', String(view3D))
            if (!view3D) {
              tiltX = 24
              tiltZ = -7
              stage.style.setProperty('--arch-rx', `${tiltX}deg`)
              stage.style.setProperty('--arch-rz', `${tiltZ}deg`)
            }
          }

          btn2d.addEventListener('click', () => setView3D(false))
          btn3d.addEventListener('click', () => setView3D(true))

          const setZoom = (nextZoom) => {
            zoomLevel = Math.max(0.65, Math.min(2.2, Number(nextZoom) || 1))
            stage.style.setProperty('--arch-zoom', String(zoomLevel))
            if (zoomLabelEl) zoomLabelEl.textContent = `${Math.round(zoomLevel * 100)}%`
          }

          // Interactive drag-to-tilt camera in 3D mode (double-click resets tilt)
          let dragging3D = false
          let dragStartX = 0
          let dragStartY = 0
          let dragBaseRx = tiltX
          let dragBaseRz = tiltZ
          canvas.addEventListener('pointerdown', (ev) => {
            if (!view3D || ev.button !== 0 || ev.target?.closest?.('.a2ui-arch-node')) return
            dragging3D = true
            dragStartX = ev.clientX
            dragStartY = ev.clientY
            dragBaseRx = tiltX
            dragBaseRz = tiltZ
            canvas.classList.add('is-dragging')
            try { canvas.setPointerCapture(ev.pointerId) } catch { /* ignore */ }
          })
          canvas.addEventListener('pointermove', (ev) => {
            if (!dragging3D) return
            const dx = ev.clientX - dragStartX
            const dy = ev.clientY - dragStartY
            tiltZ = Math.max(-34, Math.min(34, dragBaseRz + dx * 0.22))
            tiltX = Math.max(4, Math.min(48, dragBaseRx - dy * 0.22))
            stage.style.setProperty('--arch-rx', `${tiltX.toFixed(1)}deg`)
            stage.style.setProperty('--arch-rz', `${tiltZ.toFixed(1)}deg`)
          })
          const endDrag3D = () => {
            if (!dragging3D) return
            dragging3D = false
            canvas.classList.remove('is-dragging')
          }
          canvas.addEventListener('pointerup', endDrag3D)
          canvas.addEventListener('pointercancel', endDrag3D)
          canvas.addEventListener('dblclick', () => {
            if (!view3D) return
            tiltX = 24
            tiltZ = -7
            stage.style.setProperty('--arch-rx', `${tiltX}deg`)
            stage.style.setProperty('--arch-rz', `${tiltZ}deg`)
          })

          // Animated glowing signal pulses along directed edges (prefers-reduced-motion safe)
          let rafId = null
          const reducedMotion = typeof window !== 'undefined'
            && typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches

          if (!reducedMotion && edgeRecords.length && typeof requestAnimationFrame === 'function') {
            let startTs = 0
            const tick = (ts) => {
              if (!svg.isConnected) {
                rafId = null
                return
              }
              if (!startTs) startTs = ts
              const sec = (ts - startTs) / 1000
              if (!document.hidden) {
                for (const rec of edgeRecords) {
                  if (typeof rec.basePath.getTotalLength !== 'function') continue
                  const len = rec.basePath.getTotalLength()
                  if (!len || !Number.isFinite(len)) continue
                  const speed = rec.pulseDot.classList.contains('is-active') ? 0.58 : 0.30
                  const frac = (sec * speed + rec.phaseOffset) % 1
                  const pt = rec.basePath.getPointAtLength(frac * len)
                  rec.pulseDot.setAttribute('cx', pt.x.toFixed(1))
                  rec.pulseDot.setAttribute('cy', pt.y.toFixed(1))
                }
              }
              rafId = requestAnimationFrame(tick)
            }
            rafId = requestAnimationFrame(tick)
            instanceCleanups.push(() => {
              if (rafId !== null && typeof cancelAnimationFrame === 'function') {
                cancelAnimationFrame(rafId)
                rafId = null
              }
            })
          }

          instanceCleanups.push(stopPlayback)

          stage.appendChild(svg)
          canvas.appendChild(stage)
          rootEl.append(canvas, inspector)

          if (comp.caption) {
            const cap = document.createElement('div')
            cap.className = 'a2ui-arch-caption'
            applyLanguageAttributes(cap, null, { autoDir: true })
            cap.textContent = comp.caption
            rootEl.appendChild(cap)
          }

          syncPlayButton()
          if (activeStep >= 0) applyStep(activeStep)
          else syncVisualState()

          return {
            el: rootEl,
            expandBtn: actionExpandBtn,
            cleanup: () => {
              instanceCleanups.forEach((fn) => { try { fn() } catch { /* ignore */ } })
            },
          }
        }

        let activeArchModal = null
        let inlineArch = null

        const closeArchModal = ({ restoreFocus = true } = {}) => {
          if (!activeArchModal) return
          const modal = activeArchModal
          activeArchModal = null
          document.removeEventListener('keydown', modal.onKeyDown, true)
          modal.instance.cleanup()
          modal.overlay.remove()
          if (inlineArch?.expandBtn) {
            inlineArch.expandBtn.setAttribute('aria-expanded', 'false')
            inlineArch.expandBtn.textContent = t('chat:a2ui.sandboxExpand')
            if (restoreFocus && inlineArch.expandBtn.isConnected && typeof inlineArch.expandBtn.focus === 'function') {
              inlineArch.expandBtn.focus()
            }
          }
        }

        const openArchModal = ({ view3D = false, activeStep = -1 } = {}) => {
          if (activeArchModal || !document.body) return
          const overlay = document.createElement('div')
          overlay.className = 'modal-overlay is-visible a2ui-arch-modal-overlay'
          overlay.setAttribute('role', 'dialog')
          overlay.setAttribute('aria-modal', 'true')
          overlay.setAttribute('aria-label', comp.title || 'Architecture diagram')

          const modalInstance = buildArchInstance({
            isModal: true,
            initial3D: view3D,
            initialStep: activeStep,
            onCloseModal: () => closeArchModal({ restoreFocus: true }),
          })
          overlay.appendChild(modalInstance.el)
          document.body.appendChild(overlay)

          overlay.addEventListener('click', (ev) => {
            if (ev.target === overlay) closeArchModal({ restoreFocus: true })
          })
          const onKeyDown = (ev) => {
            if (ev.key === 'Escape') {
              ev.preventDefault()
              if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation()
              else if (typeof ev.stopPropagation === 'function') ev.stopPropagation()
              closeArchModal({ restoreFocus: true })
            }
          }
          document.addEventListener('keydown', onKeyDown, true)

          activeArchModal = { overlay, instance: modalInstance, onKeyDown }
          if (inlineArch?.expandBtn) {
            inlineArch.expandBtn.setAttribute('aria-expanded', 'true')
            inlineArch.expandBtn.textContent = t('chat:a2ui.sandboxCollapse')
          }
        }

        inlineArch = buildArchInstance({
          isModal: false,
          onExpandClick: (stateSnap) => {
            if (activeArchModal) closeArchModal({ restoreFocus: true })
            else openArchModal(stateSnap)
          },
        })
        el = inlineArch.el
        cleanups.push(() => {
          closeArchModal({ restoreFocus: false })
          inlineArch.cleanup()
        })
        break
      }

      case 'FormulaExplorer': {
        el = document.createElement('section')
        el.className = 'a2ui-formula'

        if (comp.title || comp.page_num) {
          const head = document.createElement('div')
          head.className = 'a2ui-formula-head'
          if (comp.title) {
            const h = document.createElement('h4')
            h.className = 'a2ui-formula-title'
            h.textContent = comp.title
            head.appendChild(h)
          }
          const pgBadge = makePageBadge(comp.doc_id, comp.page_num)
          if (pgBadge) head.appendChild(pgBadge)
          el.appendChild(head)
        }

        // Display KaTeX equation stage via formatMarkdown (extracts $$...$$ before marked & runs KaTeX)
        const stage = document.createElement('div')
        stage.className = 'a2ui-formula-stage'
        stage.innerHTML = safeMarkdownHtml(`$$${stripOuterMathDelimiters(comp.latex)}$$`, formatMarkdown)
        el.appendChild(stage)

        // Symbol / term breakdown
        const terms = Array.isArray(comp.terms) ? comp.terms : []
        if (terms.length) {
          const termsWrap = document.createElement('div')
          termsWrap.className = 'a2ui-formula-section'
          const secTitle = document.createElement('div')
          secTitle.className = 'a2ui-formula-sec-title'
          secTitle.textContent = t('chat:a2ui.formulaTermsTitle')
          termsWrap.appendChild(secTitle)

          const list = document.createElement('div')
          list.className = 'a2ui-formula-terms'
          terms.forEach((term, idx) => {
            const tone = term.color || FORMULA_SERIES_TONES[idx % FORMULA_SERIES_TONES.length]
            const item = document.createElement('div')
            item.className = 'a2ui-formula-term'

            const rowTop = document.createElement('div')
            rowTop.className = 'a2ui-formula-term-top'

            const symGroup = document.createElement('div')
            symGroup.className = 'a2ui-formula-term-left'
            const dot = document.createElement('span')
            dot.className = `a2ui-formula-dot a2ui-formula-dot--${tone}`
            dot.setAttribute('aria-hidden', 'true')
            const sym = document.createElement('span')
            sym.className = 'a2ui-formula-sym'
            sym.innerHTML = safeMarkdownHtml(`$${stripOuterMathDelimiters(term.symbol)}$`, formatMarkdown)
            const nameEl = document.createElement('span')
            nameEl.className = 'a2ui-formula-term-name'
            nameEl.textContent = term.name
            symGroup.append(dot, sym, nameEl)
            rowTop.appendChild(symGroup)

            const rightActs = document.createElement('div')
            rightActs.className = 'a2ui-formula-term-actions'
            const pgBadge = makePageBadge(term.doc_id, term.page_num)
            if (pgBadge) rightActs.appendChild(pgBadge)
            if (typeof effectiveOnAgentAction === 'function') {
              const askBtn = document.createElement('button')
              askBtn.type = 'button'
              askBtn.className = 'a2ui-formula-ask-btn'
              askBtn.textContent = t('chat:a2ui.formulaAskTerm')
              askBtn.addEventListener('click', (ev) => {
                ev.stopPropagation()
                dispatchAction({
                  scope: 'agent',
                  name: 'ask_followup',
                  prompt: t('chat:a2ui.formulaTermPrompt', { symbol: term.symbol, name: term.name }),
                }, askBtn)
              })
              rightActs.appendChild(askBtn)
            }
            rowTop.appendChild(rightActs)
            item.appendChild(rowTop)

            if (term.role) {
              const roleEl = document.createElement('div')
              roleEl.className = 'a2ui-formula-term-role'
              applyLanguageAttributes(roleEl, null, { autoDir: true })
              roleEl.textContent = term.role
              item.appendChild(roleEl)
            }

            list.appendChild(item)
          })
          termsWrap.appendChild(list)
          el.appendChild(termsWrap)
        }

        // Live zero-eval interactive SVG curve plotter
        const rawCurves = Array.isArray(comp.curves) ? comp.curves : []
        const compiledCurves = rawCurves
          .map((cv, idx) => ({
            ...cv,
            ast: parseMathExpression(cv.expr),
            tone: cv.color || FORMULA_SERIES_TONES[idx % FORMULA_SERIES_TONES.length],
          }))
          .filter(cv => cv.ast !== null)

        if (compiledCurves.length) {
          const plotWrap = document.createElement('div')
          plotWrap.className = 'a2ui-formula-section'
          const plotHead = document.createElement('div')
          plotHead.className = 'a2ui-formula-sec-title'
          plotHead.textContent = t('chat:a2ui.formulaPlotTitle')
          plotWrap.appendChild(plotHead)

          const paramState = Object.create(null)
          const params = Array.isArray(comp.params) ? comp.params : []
          if (params.length) {
            const controls = document.createElement('div')
            controls.className = 'a2ui-formula-controls'
            params.forEach((p) => {
              paramState[p.name] = Number(p.defaultValue ?? p.min ?? 0)
              const row = document.createElement('label')
              row.className = 'a2ui-slider a2ui-formula-slider'
              const head = document.createElement('span')
              head.className = 'a2ui-slider-head'
              const lbl = document.createElement('span')
              lbl.className = 'a2ui-slider-label'
              lbl.textContent = p.label || p.name
              const out = document.createElement('span')
              out.className = 'a2ui-slider-value'
              const formatVal = (v) => `${formatAxisTick(v)}${p.unit ? ` ${p.unit}` : ''}`
              out.textContent = formatVal(paramState[p.name])
              head.append(lbl, out)

              const input = document.createElement('input')
              input.type = 'range'
              input.min = String(p.min)
              input.max = String(p.max)
              input.step = String(p.step || 0.05)
              input.value = String(paramState[p.name])
              input.addEventListener('input', () => {
                const nextV = Number(input.value)
                paramState[p.name] = nextV
                out.textContent = formatVal(nextV)
                redrawPlot()
              })
              row.append(head, input)
              controls.appendChild(row)
            })
            plotWrap.appendChild(controls)
          }

          const W = 360
          const H = 192
          const padL = 42
          const padR = 14
          const padT = 14
          const padB = comp.xLabel ? 36 : 24
          const plotW = W - padL - padR
          const plotH = H - padT - padB
          const rawXr = Array.isArray(comp.xRange) && comp.xRange.length === 2 ? comp.xRange : [-4, 4]
          const parsedMin = Number(rawXr[0])
          const parsedMax = Number(rawXr[1])
          const xMin = Number.isFinite(parsedMin) && Number.isFinite(parsedMax) && parsedMax > parsedMin ? parsedMin : -4
          const xMax = Number.isFinite(parsedMin) && Number.isFinite(parsedMax) && parsedMax > parsedMin ? parsedMax : 4

          const clipId = `a2ui_plot_clip_${store.getSurfaceId().replace(/[^a-zA-Z0-9_-]/g, '')}_${comp.id.replace(/[^a-zA-Z0-9_-]/g, '')}_${++svgUidSeq}`
          const svg = svgEl('svg', {
            class: 'a2ui-formula-svg',
            viewBox: `0 0 ${W} ${H}`,
            role: 'img',
            'aria-label': comp.title || 'Formula curve plot',
          })
          const plotDefs = svgEl('defs')
          const clipPath = svgEl('clipPath', { id: clipId })
          clipPath.appendChild(svgEl('rect', { x: padL, y: padT, width: plotW, height: plotH }))
          plotDefs.appendChild(clipPath)
          const gridLayer = svgEl('g', { class: 'a2ui-plot-grid-layer' })
          const curveLayer = svgEl('g', { class: 'a2ui-plot-curve-layer', 'clip-path': `url(#${clipId})` })
          const labelLayer = svgEl('g', { class: 'a2ui-plot-label-layer' })
          svg.append(plotDefs, gridLayer, curveLayer, labelLayer)

          const redrawPlot = () => {
            gridLayer.innerHTML = ''
            curveLayer.innerHTML = ''
            labelLayer.innerHTML = ''

            const sampled = compiledCurves.map(cv => ({
              cv,
              data: sampleCurvePoints(cv.ast, [xMin, xMax], paramState, 96),
            }))

            let yMin = Infinity
            let yMax = -Infinity
            for (const s of sampled) {
              if (!s.data.segments.length) continue
              if (s.data.yMin < yMin) yMin = s.data.yMin
              if (s.data.yMax > yMax) yMax = s.data.yMax
            }
            if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax <= yMin) {
              yMin = -1
              yMax = 1
            } else {
              const pad = (yMax - yMin) * 0.1
              yMin -= pad
              yMax += pad
            }

            const mapX = (x) => padL + ((x - xMin) / (xMax - xMin)) * plotW
            const mapY = (y) => padT + plotH - ((y - yMin) / (yMax - yMin)) * plotH

            // Subtle horizontal gridlines + y tick labels
            const yTicks = [yMin, (yMin + yMax) / 2, yMax]
            yTicks.forEach((yv) => {
              const py = mapY(yv)
              gridLayer.appendChild(svgEl('line', {
                x1: padL, y1: py, x2: padL + plotW, y2: py,
                class: 'a2ui-plot-gridline',
              }))
              const txt = svgEl('text', {
                x: padL - 6, y: py + 3.5, 'text-anchor': 'end', class: 'a2ui-plot-tick',
              })
              txt.textContent = formatAxisTick(yv)
              labelLayer.appendChild(txt)
            })

            // Subtle vertical gridlines + x tick labels
            const xTicks = [xMin, (xMin + xMax) / 2, xMax]
            xTicks.forEach((xv) => {
              const px = mapX(xv)
              gridLayer.appendChild(svgEl('line', {
                x1: px, y1: padT, x2: px, y2: padT + plotH,
                class: 'a2ui-plot-gridline',
              }))
              const txt = svgEl('text', {
                x: px, y: padT + plotH + 14, 'text-anchor': 'middle', class: 'a2ui-plot-tick',
              })
              txt.textContent = formatAxisTick(xv)
              labelLayer.appendChild(txt)
            })

            // Zero axes when inside viewport
            if (xMin < 0 && xMax > 0) {
              const zx = mapX(0)
              gridLayer.appendChild(svgEl('line', {
                x1: zx, y1: padT, x2: zx, y2: padT + plotH, class: 'a2ui-plot-axis',
              }))
            }
            if (yMin < 0 && yMax > 0) {
              const zy = mapY(0)
              gridLayer.appendChild(svgEl('line', {
                x1: padL, y1: zy, x2: padL + plotW, y2: zy, class: 'a2ui-plot-axis',
              }))
            }

            // Plot border frame
            gridLayer.appendChild(svgEl('rect', {
              x: padL, y: padT, width: plotW, height: plotH, class: 'a2ui-plot-frame',
            }))

            // Curves
            sampled.forEach(({ cv, data }) => {
              data.segments.forEach((seg) => {
                if (seg.length < 2) return
                const d = seg
                  .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${mapX(pt.x).toFixed(1)} ${mapY(pt.y).toFixed(1)}`)
                  .join(' ')
                curveLayer.appendChild(svgEl('path', {
                  d,
                  class: `a2ui-plot-curve a2ui-plot-curve--${cv.tone}${cv.dashed ? ' is-dashed' : ''}`,
                }))
              })
            })

            if (comp.xLabel) {
              const xl = svgEl('text', {
                x: padL + plotW / 2, y: H - 5, 'text-anchor': 'middle', class: 'a2ui-plot-axis-label',
              })
              xl.textContent = comp.xLabel
              labelLayer.appendChild(xl)
            }
            if (comp.yLabel) {
              const yl = svgEl('text', {
                x: 11, y: padT + plotH / 2,
                'text-anchor': 'middle',
                transform: `rotate(-90 11 ${padT + plotH / 2})`,
                class: 'a2ui-plot-axis-label',
              })
              yl.textContent = comp.yLabel
              labelLayer.appendChild(yl)
            }
          }

          redrawPlot()
          plotWrap.appendChild(svg)

          // Legend
          const legend = document.createElement('div')
          legend.className = 'a2ui-formula-legend'
          compiledCurves.forEach((cv) => {
            const item = document.createElement('span')
            item.className = 'a2ui-formula-legend-item'
            const swatch = document.createElement('span')
            swatch.className = `a2ui-formula-swatch a2ui-formula-swatch--${cv.tone}${cv.dashed ? ' is-dashed' : ''}`
            const lbl = document.createElement('span')
            lbl.textContent = cv.label
            item.append(swatch, lbl)
            legend.appendChild(item)
          })
          plotWrap.appendChild(legend)
          el.appendChild(plotWrap)
        }

        if (comp.caption) {
          const cap = document.createElement('div')
          cap.className = 'a2ui-formula-caption'
          cap.textContent = comp.caption
          el.appendChild(cap)
        }
        break
      }

      case 'AlgorithmStepper': {
        const steps = (Array.isArray(comp.steps) ? comp.steps : []).filter(st => st && typeof st === 'object' && st.title)
        if (!steps.length) return null
        el = document.createElement('section')
        el.className = 'a2ui-algo'

        let activeIdx = 0
        const algoUid = `a2ui_algo_${store.getSurfaceId().replace(/[^a-zA-Z0-9_-]/g, '')}_${comp.id.replace(/[^a-zA-Z0-9_-]/g, '')}_${++svgUidSeq}`
        const panelId = `${algoUid}_panel`

        const head = document.createElement('div')
        head.className = 'a2ui-algo-head'
        if (comp.title) {
          const h = document.createElement('h4')
          h.className = 'a2ui-widget-title'
          h.textContent = comp.title
          head.appendChild(h)
        }

        const nav = document.createElement('div')
        nav.className = 'a2ui-algo-nav'
        const counterEl = document.createElement('span')
        counterEl.className = 'a2ui-algo-counter'
        const prevBtn = document.createElement('button')
        prevBtn.type = 'button'
        prevBtn.className = 'a2ui-algo-nav-btn'
        prevBtn.dataset.dir = 'prev'
        prevBtn.textContent = t('chat:a2ui.algoPrev')
        const nextBtn = document.createElement('button')
        nextBtn.type = 'button'
        nextBtn.className = 'a2ui-algo-nav-btn'
        nextBtn.dataset.dir = 'next'
        nextBtn.textContent = t('chat:a2ui.algoNext')
        nav.append(counterEl, prevBtn, nextBtn)
        head.appendChild(nav)
        el.appendChild(head)

        const railButtons = []
        if (steps.length > 1) {
          const rail = document.createElement('div')
          rail.className = 'a2ui-algo-rail'
          rail.setAttribute('role', 'tablist')
          rail.setAttribute('aria-label', comp.title || 'Steps')
          steps.forEach((st, idx) => {
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.id = `${algoUid}_tab_${idx}`
            btn.className = 'a2ui-algo-step-pill'
            btn.setAttribute('role', 'tab')
            btn.setAttribute('aria-controls', panelId)
            btn.setAttribute('aria-label', `${idx + 1}. ${st.title}`)
            btn.dataset.stepIndex = String(idx)
            btn.title = st.title
            btn.textContent = String(idx + 1)
            btn.addEventListener('click', () => setStep(idx, true))
            btn.addEventListener('keydown', (ev) => {
              if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
                ev.preventDefault()
                const delta = ev.key === 'ArrowRight' ? 1 : -1
                const next = Math.max(0, Math.min(steps.length - 1, idx + delta))
                setStep(next, true)
                railButtons[next]?.focus()
              } else if (ev.key === 'Home') {
                ev.preventDefault()
                setStep(0, true)
                railButtons[0]?.focus()
              } else if (ev.key === 'End') {
                ev.preventDefault()
                const last = steps.length - 1
                setStep(last, true)
                railButtons[last]?.focus()
              }
            })
            rail.appendChild(btn)
            railButtons.push(btn)
          })
          el.appendChild(rail)
        }

        const body = document.createElement('div')
        body.id = panelId
        body.className = 'a2ui-algo-body'
        body.setAttribute('role', 'tabpanel')
        body.setAttribute('aria-live', 'polite')
        el.appendChild(body)

        const setStep = (idx, shouldRenderMath = false) => {
          activeIdx = Math.max(0, Math.min(steps.length - 1, idx))
          const st = steps[activeIdx]
          counterEl.textContent = `${activeIdx + 1} / ${steps.length}`
          prevBtn.disabled = activeIdx <= 0
          nextBtn.disabled = activeIdx >= steps.length - 1
          railButtons.forEach((b, i) => {
            const isAct = i === activeIdx
            b.classList.toggle('is-active', isAct)
            b.setAttribute('aria-selected', isAct ? 'true' : 'false')
            b.tabIndex = isAct ? 0 : -1
          })
          if (railButtons[activeIdx]) {
            body.setAttribute('aria-labelledby', railButtons[activeIdx].id)
          }

          body.innerHTML = ''
          const stepHead = document.createElement('div')
          stepHead.className = 'a2ui-algo-step-head'

          const titleWrap = document.createElement('div')
          titleWrap.className = 'a2ui-algo-step-title-wrap'
          const numTag = document.createElement('span')
          numTag.className = 'a2ui-algo-step-num'
          numTag.textContent = String(activeIdx + 1)
          const titleEl = document.createElement('div')
          titleEl.className = 'a2ui-algo-step-title'
          titleEl.innerHTML = safeMarkdownHtml(st.title, formatMarkdown)
          titleWrap.append(numTag, titleEl)
          stepHead.appendChild(titleWrap)

          const actions = document.createElement('div')
          actions.className = 'a2ui-algo-step-actions'
          const pgBadge = makePageBadge(st.doc_id, st.page_num)
          if (pgBadge) actions.appendChild(pgBadge)
          if (typeof effectiveOnAgentAction === 'function') {
            const askBtn = document.createElement('button')
            askBtn.type = 'button'
            askBtn.className = 'a2ui-formula-ask-btn'
            askBtn.textContent = t('chat:a2ui.algoAskStep')
            askBtn.addEventListener('click', (ev) => {
              ev.stopPropagation()
              dispatchAction({
                scope: 'agent',
                name: 'deep_dive',
                prompt: t('chat:a2ui.algoStepPrompt', { title: st.title }),
                context: {
                  stepIndex: activeIdx + 1,
                  stepTitle: st.title,
                  stepCode: st.code || '',
                },
              }, askBtn)
            })
            actions.appendChild(askBtn)
          }
          if (actions.childElementCount > 0) stepHead.appendChild(actions)
          body.appendChild(stepHead)

          if (st.code) {
            const pre = document.createElement('pre')
            pre.className = 'a2ui-algo-code'
            const codeEl = document.createElement('code')
            codeEl.textContent = st.code
            pre.appendChild(codeEl)
            body.appendChild(pre)
          }

          if (st.detail) {
            const det = document.createElement('div')
            det.className = 'a2ui-algo-detail'
            applyLanguageAttributes(det, null, { autoDir: true })
            det.innerHTML = safeMarkdownHtml(st.detail, formatMarkdown)
            body.appendChild(det)
          }

          const stateList = (Array.isArray(st.state) ? st.state : []).filter(sv => sv && typeof sv === 'object' && sv.name && sv.value)
          if (stateList.length) {
            const stateRow = document.createElement('div')
            stateRow.className = 'a2ui-algo-state'
            stateList.forEach((sv) => {
              const chip = document.createElement('span')
              chip.className = 'a2ui-algo-state-chip'
              const kEl = document.createElement('span')
              kEl.className = 'a2ui-algo-state-key'
              kEl.textContent = sv.name
              const eqEl = document.createElement('span')
              eqEl.className = 'a2ui-algo-state-eq'
              eqEl.textContent = '='
              const vEl = document.createElement('span')
              vEl.className = 'a2ui-algo-state-val'
              vEl.textContent = sv.value
              chip.append(kEl, eqEl, vEl)
              stateRow.appendChild(chip)
            })
            body.appendChild(stateRow)
          }

          if (shouldRenderMath) renderMath(body)
        }

        prevBtn.addEventListener('click', () => setStep(activeIdx - 1, true))
        nextBtn.addEventListener('click', () => setStep(activeIdx + 1, true))
        setStep(0, false)

        if (comp.caption) {
          const cap = document.createElement('div')
          cap.className = 'a2ui-widget-caption'
          cap.textContent = comp.caption
          el.appendChild(cap)
        }
        break
      }

      case 'LineScatterChart': {
        const layout = computeLineScatterLayout(comp.series, {
          xScale: comp.xScale,
          width: 380,
          height: 204,
          hasXLabel: Boolean(comp.xLabel),
          hasYLabel: Boolean(comp.yLabel),
        })
        if (!layout.series.length) return null

        el = document.createElement('section')
        el.className = 'a2ui-chart'

        if (comp.title || comp.xScale === 'log') {
          const head = document.createElement('div')
          head.className = 'a2ui-widget-head'
          if (comp.title) {
            const h = document.createElement('h4')
            h.className = 'a2ui-widget-title'
            h.textContent = comp.title
            head.appendChild(h)
          }
          if (comp.xScale === 'log') {
            const badge = document.createElement('span')
            badge.className = 'a2ui-badge a2ui-badge--neutral'
            badge.textContent = 'log x'
            head.appendChild(badge)
          }
          el.appendChild(head)
        }

        const plotBody = document.createElement('div')
        plotBody.className = 'a2ui-chart-body'

        const idPrefix = `a2ui_ls_${store.getSurfaceId().replace(/[^a-zA-Z0-9_-]/g, '')}_${comp.id.replace(/[^a-zA-Z0-9_-]/g, '')}_${++svgUidSeq}`
        const svg = svgEl('svg', {
          class: 'a2ui-chart-svg',
          viewBox: `0 0 ${layout.width} ${layout.height}`,
          role: 'group',
          'aria-label': comp.title || 'Data chart',
        })

        const defs = svgEl('defs')
        const lineClip = svgEl('clipPath', { id: `${idPrefix}_line` })
        lineClip.appendChild(svgEl('rect', {
          x: layout.padL,
          y: layout.padT,
          width: layout.plotW,
          height: layout.plotH,
        }))
        const ptClip = svgEl('clipPath', { id: `${idPrefix}_pts` })
        ptClip.appendChild(svgEl('rect', {
          x: layout.padL - 8,
          y: layout.padT - 8,
          width: layout.plotW + 16,
          height: layout.plotH + 16,
        }))
        defs.append(lineClip, ptClip)

        const gridLayer = svgEl('g', { class: 'a2ui-plot-grid-layer' })
        const curveLayer = svgEl('g', { class: 'a2ui-plot-curve-layer', 'clip-path': `url(#${idPrefix}_line)` })
        const pointLayer = svgEl('g', { class: 'a2ui-plot-point-layer', 'clip-path': `url(#${idPrefix}_pts)` })
        const labelLayer = svgEl('g', { class: 'a2ui-plot-label-layer' })

        layout.yTicks.forEach((tk) => {
          gridLayer.appendChild(svgEl('line', {
            x1: layout.padL, y1: tk.pos, x2: layout.padL + layout.plotW, y2: tk.pos,
            class: 'a2ui-plot-gridline',
          }))
          const txt = svgEl('text', {
            x: layout.padL - 6, y: tk.pos + 3.5, 'text-anchor': 'end', class: 'a2ui-plot-tick',
          })
          txt.textContent = tk.label
          labelLayer.appendChild(txt)
        })

        layout.xTicks.forEach((tk) => {
          gridLayer.appendChild(svgEl('line', {
            x1: tk.pos, y1: layout.padT, x2: tk.pos, y2: layout.padT + layout.plotH,
            class: 'a2ui-plot-gridline',
          }))
          const txt = svgEl('text', {
            x: tk.pos, y: layout.padT + layout.plotH + 14, 'text-anchor': 'middle', class: 'a2ui-plot-tick',
          })
          txt.textContent = tk.label
          labelLayer.appendChild(txt)
        })

        if (layout.zeroX !== null) {
          gridLayer.appendChild(svgEl('line', {
            x1: layout.zeroX, y1: layout.padT, x2: layout.zeroX, y2: layout.padT + layout.plotH,
            class: 'a2ui-plot-axis',
          }))
        }
        if (layout.zeroY !== null) {
          gridLayer.appendChild(svgEl('line', {
            x1: layout.padL, y1: layout.zeroY, x2: layout.padL + layout.plotW, y2: layout.zeroY,
            class: 'a2ui-plot-axis',
          }))
        }
        gridLayer.appendChild(svgEl('rect', {
          x: layout.padL, y: layout.padT, width: layout.plotW, height: layout.plotH,
          class: 'a2ui-plot-frame',
        }))

        const readout = document.createElement('div')
        readout.className = 'a2ui-chart-readout'
        readout.setAttribute('aria-live', 'polite')
        const renderHint = () => {
          readout.innerHTML = ''
          const hint = document.createElement('span')
          hint.className = 'a2ui-chart-readout-hint'
          hint.textContent = t('chat:a2ui.plotPointHint')
          readout.appendChild(hint)
        }
        renderHint()

        let selectedKey = null
        const pointGroups = new Map()

        const selectPoint = (ptKey, ser, tone, pt) => {
          if (selectedKey === ptKey) {
            selectedKey = null
            pointGroups.forEach((g) => {
              g.classList.remove('is-selected')
              g.setAttribute('aria-pressed', 'false')
            })
            renderHint()
            return
          }
          selectedKey = ptKey
          pointGroups.forEach((g, k) => {
            const sel = k === ptKey
            g.classList.toggle('is-selected', sel)
            g.setAttribute('aria-pressed', sel ? 'true' : 'false')
          })

          readout.innerHTML = ''
          const left = document.createElement('div')
          left.className = 'a2ui-chart-readout-main'
          const dot = document.createElement('span')
          dot.className = `a2ui-formula-dot a2ui-formula-dot--${tone}`
          dot.setAttribute('aria-hidden', 'true')
          const serEl = document.createElement('strong')
          serEl.className = 'a2ui-chart-readout-series'
          serEl.textContent = ser.label
          left.append(dot, serEl)

          if (pt.label) {
            const pLbl = document.createElement('span')
            pLbl.className = 'a2ui-chart-readout-label'
            pLbl.textContent = pt.label
            left.appendChild(pLbl)
          }

          const coords = document.createElement('code')
          coords.className = 'a2ui-chart-readout-coords'
          coords.textContent = `(${formatCompactTick(pt.x)}, ${formatCompactTick(pt.y)})`
          left.appendChild(coords)
          readout.appendChild(left)

          const pgBadge = makePageBadge(pt.doc_id, pt.page_num)
          if (pgBadge) readout.appendChild(pgBadge)
        }

        const mode = comp.mode || 'line'
        layout.series.forEach((ser, sIdx) => {
          const tone = ser.color || FORMULA_SERIES_TONES[sIdx % FORMULA_SERIES_TONES.length]
          if (mode !== 'scatter' && ser.pathD) {
            curveLayer.appendChild(svgEl('path', {
              d: ser.pathD,
              class: `a2ui-plot-curve a2ui-plot-curve--${tone}${ser.dashed ? ' is-dashed' : ''}`,
            }))
          }

          const denseLine = mode === 'line' && ser.points.length > 16
          ser.points.forEach((pt, pIdx) => {
            const ptKey = `${sIdx}:${pIdx}`
            const baseR = pt.highlight ? 4.4 : (mode === 'line' ? (denseLine ? 2.4 : 3.2) : 4.0)
            const g = svgEl('g', {
              class: `a2ui-plot-point a2ui-plot-point--${tone}${pt.highlight ? ' is-highlight' : ''}`,
              role: 'button',
              tabindex: '0',
              'aria-pressed': 'false',
              'aria-label': `${ser.label}${pt.label ? ` ${pt.label}` : ''}: (${formatCompactTick(pt.x)}, ${formatCompactTick(pt.y)})`,
            })
            const tip = svgEl('title')
            tip.textContent = `${ser.label}${pt.label ? ` · ${pt.label}` : ''} (${formatCompactTick(pt.x)}, ${formatCompactTick(pt.y)})`
            g.appendChild(tip)

            g.appendChild(svgEl('circle', { cx: pt.cx, cy: pt.cy, r: 9.5, class: 'a2ui-plot-hit' }))
            g.appendChild(svgEl('circle', { cx: pt.cx, cy: pt.cy, r: baseR + 3.4, class: 'a2ui-plot-point-halo' }))
            g.appendChild(svgEl('circle', { cx: pt.cx, cy: pt.cy, r: baseR, class: 'a2ui-plot-point-dot' }))

            g.addEventListener('click', () => selectPoint(ptKey, ser, tone, pt))
            g.addEventListener('keydown', (ev) => {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault()
                selectPoint(ptKey, ser, tone, pt)
              }
            })
            pointLayer.appendChild(g)
            pointGroups.set(ptKey, g)
          })
        })

        if (comp.xLabel) {
          const xl = svgEl('text', {
            x: layout.padL + layout.plotW / 2, y: layout.height - 5, 'text-anchor': 'middle', class: 'a2ui-plot-axis-label',
          })
          xl.textContent = comp.xLabel
          labelLayer.appendChild(xl)
        }
        if (comp.yLabel) {
          const yl = svgEl('text', {
            x: 12, y: layout.padT + layout.plotH / 2,
            'text-anchor': 'middle',
            transform: `rotate(-90 12 ${layout.padT + layout.plotH / 2})`,
            class: 'a2ui-plot-axis-label',
          })
          yl.textContent = comp.yLabel
          labelLayer.appendChild(yl)
        }

        svg.append(defs, gridLayer, curveLayer, pointLayer, labelLayer)
        plotBody.appendChild(svg)

        // Legend
        const legend = document.createElement('div')
        legend.className = 'a2ui-formula-legend'
        layout.series.forEach((ser, sIdx) => {
          const tone = ser.color || FORMULA_SERIES_TONES[sIdx % FORMULA_SERIES_TONES.length]
          const item = document.createElement('span')
          item.className = 'a2ui-formula-legend-item'
          if (mode === 'scatter') {
            const dot = document.createElement('span')
            dot.className = `a2ui-formula-dot a2ui-formula-dot--${tone}`
            item.appendChild(dot)
          } else {
            const swatch = document.createElement('span')
            swatch.className = `a2ui-formula-swatch a2ui-formula-swatch--${tone}${ser.dashed ? ' is-dashed' : ''}`
            item.appendChild(swatch)
          }
          const lbl = document.createElement('span')
          lbl.textContent = ser.label
          item.appendChild(lbl)
          legend.appendChild(item)
        })
        plotBody.appendChild(legend)
        el.append(plotBody, readout)

        if (comp.caption) {
          const cap = document.createElement('div')
          cap.className = 'a2ui-widget-caption'
          cap.textContent = comp.caption
          el.appendChild(cap)
        }
        break
      }

      case 'MatrixHeatmap': {
        const rows = Array.isArray(comp.rows) ? comp.rows : []
        const cols = Array.isArray(comp.cols) ? comp.cols : []
        const values = Array.isArray(comp.values) ? comp.values : []
        if (!rows.length || !cols.length || values.length < rows.length) return null

        const tone = comp.tone || 'accent'
        const scale = computeHeatmapScale(values, comp.min ?? null, comp.max ?? null)
        const unitSuffix = comp.unit ? ` ${comp.unit}` : ''

        el = document.createElement('section')
        el.className = `a2ui-heatmap a2ui-heatmap--${tone}`

        if (comp.title || comp.page_num) {
          const head = document.createElement('div')
          head.className = 'a2ui-widget-head'
          if (comp.title) {
            const h = document.createElement('h4')
            h.className = 'a2ui-widget-title'
            h.textContent = comp.title
            head.appendChild(h)
          }
          const pgBadge = makePageBadge(comp.doc_id, comp.page_num)
          if (pgBadge) head.appendChild(pgBadge)
          el.appendChild(head)
        }

        const scrollWrap = document.createElement('div')
        scrollWrap.className = 'a2ui-heatmap-scroll'
        const table = document.createElement('table')
        table.className = 'a2ui-heatmap-table'

        const thead = document.createElement('thead')
        const headTr = document.createElement('tr')
        const corner = document.createElement('th')
        corner.className = 'a2ui-heatmap-corner'
        headTr.appendChild(corner)
        cols.forEach((colLabel) => {
          const th = document.createElement('th')
          th.scope = 'col'
          th.className = 'a2ui-heatmap-col-head'
          th.textContent = colLabel
          headTr.appendChild(th)
        })
        thead.appendChild(headTr)
        table.appendChild(thead)

        const readout = document.createElement('span')
        readout.className = 'a2ui-heatmap-readout'
        readout.setAttribute('aria-live', 'polite')

        let lockedCell = null
        const cellButtons = new Map()

        const showCellInfo = (info) => {
          readout.innerHTML = ''
          if (!info) {
            const hint = document.createElement('span')
            hint.className = 'a2ui-heatmap-hint'
            hint.textContent = t('chat:a2ui.heatmapCellHint')
            readout.appendChild(hint)
            return
          }
          const pair = document.createElement('span')
          pair.className = 'a2ui-heatmap-readout-pair'
          pair.textContent = `${info.row} × ${info.col}`
          const eq = document.createElement('span')
          eq.className = 'a2ui-heatmap-readout-eq'
          eq.textContent = '='
          const valEl = document.createElement('strong')
          valEl.className = 'a2ui-heatmap-readout-val'
          valEl.textContent = `${formatCompactTick(info.val)}${unitSuffix}`
          readout.append(pair, eq, valEl)
        }
        showCellInfo(null)

        const tbody = document.createElement('tbody')
        rows.forEach((rowLabel, rIdx) => {
          const tr = document.createElement('tr')
          const rowTh = document.createElement('th')
          rowTh.scope = 'row'
          rowTh.className = 'a2ui-heatmap-row-head'
          rowTh.textContent = rowLabel
          tr.appendChild(rowTh)

          const rowVals = Array.isArray(values[rIdx]) ? values[rIdx] : []
          cols.forEach((colLabel, cIdx) => {
            const rawVal = Number(rowVals[cIdx])
            const val = Number.isFinite(rawVal) ? rawVal : 0
            const norm = scale.normalize(val)
            const pct = Math.round(6 + norm * 88)
            const cellKey = `${rIdx}:${cIdx}`
            const info = { key: cellKey, row: rowLabel, col: colLabel, val }

            const td = document.createElement('td')
            td.className = 'a2ui-heatmap-td'
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = `a2ui-heatmap-cell${norm >= 0.68 ? ' is-high' : ''}`
            btn.style.setProperty('--hm-pct', `${pct}%`)
            btn.dataset.rowIndex = String(rIdx)
            btn.dataset.colIndex = String(cIdx)
            btn.setAttribute('aria-pressed', 'false')
            const formatted = formatCompactTick(val)
            btn.setAttribute('aria-label', `${rowLabel}, ${colLabel}: ${formatted}${unitSuffix}`)
            btn.title = `${rowLabel} × ${colLabel}: ${formatted}${unitSuffix}`
            if (comp.showValues !== false) btn.textContent = formatted

            btn.addEventListener('mouseenter', () => showCellInfo(info))
            btn.addEventListener('focus', () => showCellInfo(info))
            btn.addEventListener('click', () => {
              if (lockedCell && lockedCell.key === cellKey) {
                lockedCell = null
                btn.classList.remove('is-selected')
                btn.setAttribute('aria-pressed', 'false')
                showCellInfo(null)
              } else {
                lockedCell = info
                cellButtons.forEach((b, k) => {
                  const sel = k === cellKey
                  b.classList.toggle('is-selected', sel)
                  b.setAttribute('aria-pressed', sel ? 'true' : 'false')
                })
                showCellInfo(info)
              }
            })

            cellButtons.set(cellKey, btn)
            td.appendChild(btn)
            tr.appendChild(td)
          })
          tbody.appendChild(tr)
        })

        table.addEventListener('mouseleave', () => showCellInfo(lockedCell))
        table.addEventListener('focusout', (ev) => {
          if (!table.contains(ev.relatedTarget)) showCellInfo(lockedCell)
        })
        table.appendChild(tbody)
        scrollWrap.appendChild(table)
        el.appendChild(scrollWrap)

        const footer = document.createElement('div')
        footer.className = 'a2ui-heatmap-footer'
        const scaleWrap = document.createElement('div')
        scaleWrap.className = 'a2ui-heatmap-scale'
        const minLbl = document.createElement('span')
        minLbl.textContent = `${formatCompactTick(scale.min)}${unitSuffix}`
        const gradBar = document.createElement('span')
        gradBar.className = 'a2ui-heatmap-gradient'
        gradBar.setAttribute('aria-hidden', 'true')
        const maxLbl = document.createElement('span')
        maxLbl.textContent = `${formatCompactTick(scale.max)}${unitSuffix}`
        scaleWrap.append(minLbl, gradBar, maxLbl)
        footer.append(readout, scaleWrap)
        el.appendChild(footer)

        if (comp.caption) {
          const cap = document.createElement('div')
          cap.className = 'a2ui-widget-caption'
          cap.textContent = comp.caption
          el.appendChild(cap)
        }
        break
      }

      case 'Timeline': {
        const events = (Array.isArray(comp.events) ? comp.events : []).filter(ev => ev && typeof ev === 'object' && ev.date && ev.title)
        if (!events.length) return null

        el = document.createElement('section')
        el.className = 'a2ui-timeline'

        if (comp.title) {
          const head = document.createElement('div')
          head.className = 'a2ui-widget-head'
          const h = document.createElement('h4')
          h.className = 'a2ui-widget-title'
          h.textContent = comp.title
          head.appendChild(h)
          el.appendChild(head)
        }

        const list = document.createElement('ol')
        list.className = 'a2ui-timeline-list'
        events.forEach((ev) => {
          const li = document.createElement('li')
          li.className = `a2ui-timeline-item${ev.highlight ? ' is-highlight' : ''}`

          const marker = document.createElement('span')
          marker.className = 'a2ui-timeline-marker'
          marker.setAttribute('aria-hidden', 'true')
          li.appendChild(marker)

          const content = document.createElement('div')
          content.className = 'a2ui-timeline-content'

          const meta = document.createElement('div')
          meta.className = 'a2ui-timeline-meta'
          const metaLeft = document.createElement('div')
          metaLeft.className = 'a2ui-timeline-meta-left'
          const dateEl = document.createElement('span')
          dateEl.className = 'a2ui-timeline-date'
          dateEl.textContent = ev.date
          metaLeft.appendChild(dateEl)
          if (ev.badge) {
            const b = document.createElement('span')
            b.className = `a2ui-badge a2ui-badge--${ev.highlight ? 'accent' : 'neutral'}`
            b.textContent = ev.badge
            metaLeft.appendChild(b)
          }
          meta.appendChild(metaLeft)

          if (ev.page_num) {
            const pgBadge = makePageBadge(ev.doc_id, ev.page_num)
            if (pgBadge) meta.appendChild(pgBadge)
          } else if (ev.doc_id) {
            const docBtn = document.createElement('button')
            docBtn.type = 'button'
            docBtn.className = 'a2ui-page-pill'
            const docTitle = typeof resolveDocTitle === 'function' ? resolveDocTitle(ev.doc_id) : null
            const shortTitle = docTitle && docTitle.length > 24 ? `${docTitle.slice(0, 23)}…` : docTitle
            docBtn.textContent = shortTitle || t('chat:a2ui.openPaper')
            docBtn.title = docTitle || t('chat:a2ui.openPaper')
            docBtn.addEventListener('click', (e) => {
              e.stopPropagation()
              dispatchAction({
                scope: 'local',
                name: 'open_document',
                doc_id: ev.doc_id,
              }, docBtn)
            })
            meta.appendChild(docBtn)
          }
          content.appendChild(meta)

          const titleEl = document.createElement('div')
          titleEl.className = 'a2ui-timeline-title'
          titleEl.textContent = ev.title
          content.appendChild(titleEl)

          if (ev.summary) {
            const sumEl = document.createElement('div')
            sumEl.className = 'a2ui-timeline-summary'
            applyLanguageAttributes(sumEl, null, { autoDir: true })
            sumEl.innerHTML = safeMarkdownHtml(ev.summary, formatMarkdown)
            content.appendChild(sumEl)
          }

          li.appendChild(content)
          list.appendChild(li)
        })
        el.appendChild(list)

        if (comp.caption) {
          const cap = document.createElement('div')
          cap.className = 'a2ui-widget-caption'
          cap.textContent = comp.caption
          el.appendChild(cap)
        }
        break
      }

      case 'CompareDiff': {
        const items = (Array.isArray(comp.items) ? comp.items : []).filter(it => it && typeof it === 'object' && it.aspect)
        if (!items.length || !comp.leftTitle || !comp.rightTitle) return null

        el = document.createElement('section')
        el.className = 'a2ui-diff'

        if (comp.title) {
          const head = document.createElement('div')
          head.className = 'a2ui-widget-head'
          const h = document.createElement('h4')
          h.className = 'a2ui-widget-title'
          h.textContent = comp.title
          head.appendChild(h)
          el.appendChild(head)
        }

        const leftTone = comp.leftTone || 'neutral'
        const rightTone = comp.rightTone || 'accent'

        const colBar = document.createElement('div')
        colBar.className = 'a2ui-diff-cols'
        const makeColHead = (label, tone) => {
          const wrap = document.createElement('div')
          wrap.className = 'a2ui-diff-col-head'
          const dot = document.createElement('span')
          dot.className = `a2ui-formula-dot a2ui-formula-dot--${tone}`
          dot.setAttribute('aria-hidden', 'true')
          const span = document.createElement('span')
          span.textContent = label
          wrap.append(dot, span)
          return wrap
        }
        colBar.append(makeColHead(comp.leftTitle, leftTone), makeColHead(comp.rightTitle, rightTone))
        el.appendChild(colBar)

        const rowsWrap = document.createElement('div')
        rowsWrap.className = 'a2ui-diff-rows'
        items.forEach((it) => {
          const row = document.createElement('div')
          row.className = 'a2ui-diff-row'

          const aspect = document.createElement('div')
          aspect.className = 'a2ui-diff-aspect'
          aspect.textContent = it.aspect
          row.appendChild(aspect)

          const pair = document.createElement('div')
          pair.className = 'a2ui-diff-pair'

          const makeSide = (sideCls, colTitle, tone, bodyText, docId, pageNum) => {
            const cell = document.createElement('div')
            cell.className = `a2ui-diff-cell a2ui-diff-cell--${sideCls}`

            const mobileLbl = document.createElement('div')
            mobileLbl.className = 'a2ui-diff-mobile-label'
            const mDot = document.createElement('span')
            mDot.className = `a2ui-formula-dot a2ui-formula-dot--${tone}`
            mDot.setAttribute('aria-hidden', 'true')
            const mTxt = document.createElement('span')
            mTxt.textContent = colTitle
            mobileLbl.append(mDot, mTxt)
            cell.appendChild(mobileLbl)

            const txt = document.createElement('div')
            txt.className = 'a2ui-diff-text'
            applyLanguageAttributes(txt, null, { autoDir: true })
            txt.innerHTML = safeMarkdownHtml(bodyText, formatMarkdown)
            cell.appendChild(txt)

            const pgBadge = makePageBadge(docId, pageNum)
            if (pgBadge) {
              const foot = document.createElement('div')
              foot.className = 'a2ui-diff-cell-foot'
              foot.appendChild(pgBadge)
              cell.appendChild(foot)
            }
            return cell
          }

          pair.append(
            makeSide('left', comp.leftTitle, leftTone, it.left, it.left_doc_id, it.left_page_num),
            makeSide('right', comp.rightTitle, rightTone, it.right, it.right_doc_id, it.right_page_num),
          )
          row.appendChild(pair)
          rowsWrap.appendChild(row)
        })
        el.appendChild(rowsWrap)

        if (comp.caption) {
          const cap = document.createElement('div')
          cap.className = 'a2ui-widget-caption'
          cap.textContent = comp.caption
          el.appendChild(cap)
        }
        break
      }

      case 'CheckBox': {
        el = document.createElement('label')
        el.className = 'a2ui-checkbox'
        const input = document.createElement('input')
        input.type = 'checkbox'
        input.checked = Boolean(store.getAtPath(comp.bindPath))
        input.addEventListener('change', () => {
          store.setAtPath(comp.bindPath, input.checked)
        })
        const body = document.createElement('span')
        body.className = 'a2ui-checkbox-body'
        const lbl = document.createElement('span')
        lbl.className = 'a2ui-checkbox-label'
        lbl.textContent = comp.label
        body.appendChild(lbl)
        if (comp.detail) {
          const det = document.createElement('span')
          det.className = 'a2ui-checkbox-detail'
          det.textContent = comp.detail
          body.appendChild(det)
        }
        el.append(input, body)
        const pgBadge = makePageBadge(comp.doc_id, comp.page_num)
        if (pgBadge) el.appendChild(pgBadge)
        reactiveBindings.push(() => {
          const checked = Boolean(store.getAtPath(comp.bindPath))
          input.checked = checked
          el.classList.toggle('is-checked', checked)
        })
        el.classList.toggle('is-checked', input.checked)
        break
      }

      case 'ChoiceGroup': {
        el = document.createElement('fieldset')
        el.className = 'a2ui-choice-group'
        const legend = document.createElement('legend')
        legend.className = 'a2ui-choice-legend'
        legend.textContent = comp.label
        el.appendChild(legend)

        const opts = comp.options || []
        const groupName = `a2ui_${store.getSurfaceId()}_${comp.id}`
        const feedbackEl = document.createElement('div')
        feedbackEl.className = 'a2ui-choice-feedback hidden'

        const optionEls = new Map()
        const inputEls = new Map()
        let selectEl = null

        if (comp.kind === 'select') {
          selectEl = document.createElement('select')
          selectEl.className = 'a2ui-select'
          opts.forEach(opt => {
            const o = document.createElement('option')
            o.value = opt.id
            o.textContent = opt.label
            selectEl.appendChild(o)
          })
          const cur = store.getAtPath(comp.bindPath)
          if (cur !== undefined) selectEl.value = String(cur)
          selectEl.addEventListener('change', () => store.setAtPath(comp.bindPath, selectEl.value))
          el.appendChild(selectEl)
          reactiveBindings.push(() => {
            const nextVal = store.getAtPath(comp.bindPath)
            if (nextVal !== undefined && selectEl.value !== String(nextVal)) {
              selectEl.value = String(nextVal)
            }
          })
        } else {
          const list = document.createElement('div')
          list.className = 'a2ui-choice-list'
          opts.forEach(opt => {
            const row = document.createElement('label')
            row.className = 'a2ui-choice-option'
            const inp = document.createElement('input')
            inp.type = comp.kind === 'checkbox' ? 'checkbox' : 'radio'
            inp.name = groupName
            inp.value = opt.id

            const cur = store.getAtPath(comp.bindPath)
            if (comp.kind === 'checkbox') {
              inp.checked = Array.isArray(cur) && cur.includes(opt.id)
              inp.addEventListener('change', () => {
                const prev = Array.isArray(store.getAtPath(comp.bindPath)) ? [...store.getAtPath(comp.bindPath)] : []
                const next = inp.checked ? [...new Set([...prev, opt.id])] : prev.filter(x => x !== opt.id)
                store.setAtPath(comp.bindPath, next)
              })
            } else {
              inp.checked = cur === opt.id
              inp.addEventListener('change', () => {
                if (inp.checked) store.setAtPath(comp.bindPath, opt.id)
              })
            }

            const textWrap = document.createElement('span')
            textWrap.className = 'a2ui-choice-text'
            const main = document.createElement('span')
            main.className = 'a2ui-choice-label'
            main.textContent = opt.label
            textWrap.appendChild(main)
            if (opt.detail) {
              const det = document.createElement('span')
              det.className = 'a2ui-choice-detail'
              det.textContent = opt.detail
              textWrap.appendChild(det)
            }
            row.append(inp, textWrap)
            list.appendChild(row)
            optionEls.set(opt.id, row)
            inputEls.set(opt.id, inp)
          })
          el.appendChild(list)

          reactiveBindings.push(() => {
            const cur = store.getAtPath(comp.bindPath)
            inputEls.forEach((inp, oid) => {
              inp.checked = comp.kind === 'checkbox'
                ? (Array.isArray(cur) && cur.includes(oid))
                : (cur === oid)
            })
          })
        }

        if (comp.correctOptionId) {
          const updateQuizReveal = () => {
            const isRevealed = store.isRevealed()
            const selected = store.getAtPath(comp.bindPath)
            let isRight = false
            let hasSelection = false

            if (comp.kind === 'checkbox') {
              const selArr = Array.isArray(selected) ? selected : []
              hasSelection = selArr.length > 0
              isRight = selArr.length === 1 && selArr[0] === comp.correctOptionId
              optionEls.forEach((row, oid) => {
                row.classList.toggle('is-correct', isRevealed && oid === comp.correctOptionId)
                row.classList.toggle('is-wrong', isRevealed && selArr.includes(oid) && oid !== comp.correctOptionId)
              })
            } else {
              hasSelection = selected !== undefined && selected !== null && selected !== ''
              isRight = selected === comp.correctOptionId
              if (selectEl) {
                selectEl.classList.toggle('is-correct', isRevealed && isRight)
                selectEl.classList.toggle('is-wrong', isRevealed && hasSelection && !isRight)
              }
              optionEls.forEach((row, oid) => {
                row.classList.toggle('is-correct', isRevealed && oid === comp.correctOptionId)
                row.classList.toggle('is-wrong', isRevealed && selected === oid && oid !== comp.correctOptionId)
              })
            }

            if (isRevealed) {
              const status = hasSelection
                ? (isRight ? t('chat:a2ui.quizCorrect') : t('chat:a2ui.quizIncorrect'))
                : t('chat:a2ui.quizAnswerRevealed')
              feedbackEl.className = `a2ui-choice-feedback ${isRight ? 'is-correct' : 'is-info'}`
              feedbackEl.textContent = comp.explanation ? `${status} — ${comp.explanation}` : status
            } else {
              feedbackEl.className = 'a2ui-choice-feedback hidden'
            }
          }
          reactiveBindings.push(updateQuizReveal)
          updateQuizReveal()
        }

        el.appendChild(feedbackEl)
        break
      }

      case 'TextField': {
        el = document.createElement('label')
        el.className = 'a2ui-field'
        const lbl = document.createElement('span')
        lbl.className = 'a2ui-field-label'
        lbl.textContent = comp.label
        const input = comp.multiline ? document.createElement('textarea') : document.createElement('input')
        if (!comp.multiline) input.type = 'text'
        else input.rows = 3
        input.className = 'a2ui-input'
        if (comp.placeholder) input.placeholder = comp.placeholder
        const cur = store.getAtPath(comp.bindPath)
        if (cur !== undefined && cur !== null) input.value = String(cur)
        input.addEventListener('input', () => store.setAtPath(comp.bindPath, input.value))
        reactiveBindings.push(() => {
          const nextVal = store.getAtPath(comp.bindPath)
          const strVal = nextVal === undefined || nextVal === null ? '' : String(nextVal)
          if (input.value !== strVal) input.value = strVal
        })
        el.append(lbl, input)
        break
      }

      case 'Slider': {
        el = document.createElement('label')
        el.className = 'a2ui-slider'
        const head = document.createElement('span')
        head.className = 'a2ui-slider-head'
        const lbl = document.createElement('span')
        lbl.className = 'a2ui-slider-label'
        lbl.textContent = comp.label
        const valOut = document.createElement('span')
        valOut.className = 'a2ui-slider-value'
        head.append(lbl, valOut)

        const input = document.createElement('input')
        input.type = 'range'
        input.min = String(comp.min)
        input.max = String(comp.max)
        input.step = String(comp.step || 1)
        const initial = store.getAtPath(comp.bindPath) ?? comp.defaultValue ?? comp.min
        input.value = String(initial)
        const syncVal = () => {
          const v = store.getAtPath(comp.bindPath) ?? input.value
          input.value = String(v)
          valOut.textContent = comp.unit ? `${v} ${comp.unit}` : String(v)
        }
        syncVal()
        input.addEventListener('input', () => {
          store.setAtPath(comp.bindPath, Number(input.value))
        })
        reactiveBindings.push(syncVal)
        el.append(head, input)
        break
      }

      case 'CitationChip': {
        el = document.createElement('div')
        el.className = 'a2ui-citation-chip'
        const jumpBtn = document.createElement('button')
        jumpBtn.type = 'button'
        jumpBtn.className = 'a2ui-citation-jump'
        const docTitle = comp.doc_id && typeof resolveDocTitle === 'function' ? resolveDocTitle(comp.doc_id) : null
        const titlePrefix = docTitle && docTitle.length > 26 ? `${docTitle.slice(0, 25)}… · ` : (docTitle ? `${docTitle} · ` : '')
        jumpBtn.innerHTML = `${icon('bookOpen', 13, 'aria-hidden="true"')}<span></span>`
        jumpBtn.querySelector('span').textContent = `${titlePrefix}${comp.label || `p.${comp.page_num}`}`
        jumpBtn.addEventListener('click', () => {
          dispatchAction({
            scope: 'local',
            name: 'jump_page',
            doc_id: comp.doc_id,
            page_num: comp.page_num,
            quote: comp.quote,
            evidence_id: comp.evidence_id,
          }, jumpBtn)
        })
        el.appendChild(jumpBtn)

        if (comp.quote) {
          const quoteEl = document.createElement('div')
          quoteEl.className = 'a2ui-citation-quote'
          applyLanguageAttributes(quoteEl, null, { autoDir: true })
          quoteEl.textContent = comp.quote
          el.appendChild(quoteEl)
        }

        if (comp.saveMemoAvailable !== false) {
          const memoBtn = document.createElement('button')
          memoBtn.type = 'button'
          memoBtn.className = 'a2ui-citation-memo-btn'
          memoBtn.innerHTML = `${icon('stickyNote', 12, 'aria-hidden="true"')}<span></span>`
          memoBtn.querySelector('span').textContent = t('chat:a2ui.saveMemo')
          memoBtn.addEventListener('click', () => {
            dispatchAction({
              scope: 'local',
              name: 'save_memo',
              doc_id: comp.doc_id,
              page_num: comp.page_num,
              title: comp.label || `p.${comp.page_num}`,
              quote: comp.quote || '',
              content: comp.quote || comp.label || `p.${comp.page_num}`,
            }, memoBtn)
          })
          el.appendChild(memoBtn)
        }
        break
      }

      case 'Button': {
        el = document.createElement('button')
        el.type = 'button'
        el.className = `a2ui-btn a2ui-btn--${comp.variant || 'secondary'}`
        const iconSvg = comp.icon ? icon(comp.icon, 13, 'aria-hidden="true"') : ''
        if (iconSvg) {
          el.innerHTML = `${iconSvg}<span></span>`
          el.querySelector('span').textContent = comp.label
        } else {
          el.textContent = comp.label
        }
        const actName = String(comp.action?.name || comp.action?.actionName || '').trim()
        const actScope = String(comp.action?.scope || '').toLowerCase() ||
          (LOCAL_ACTIONS.has(actName) ? 'local' : (AGENT_ACTIONS.has(actName) ? 'agent' : ''))
        if (disableAgentActions && actScope === 'agent') {
          el.disabled = true
          el.setAttribute('aria-disabled', 'true')
        } else {
          el.addEventListener('click', () => dispatchAction(comp.action, el))
        }
        break
      }

      case 'SandboxVisual': {
        if (allowSandboxVisual === false) {
          el = document.createElement('div')
          el.className = 'a2ui-sandbox-disabled'
          el.textContent = comp.fallbackText || t('chat:a2ui.sandboxDisabledFallback')
        } else {
          el = createSandboxVisualElement(comp, {
            surfaceId: store.getSurfaceId(),
            bridgeContext: sandboxBridgeContext,
            artifactId: resolvedArtifactId,
            surfacePayload: isPureSandboxRoot ? surfacePayload : null,
            onOpenArtifact,
            showExportControls: isPureSandboxRoot,
            onAction: (act) => dispatchAction(act),
            t,
          })
          if (typeof el._a2uiCleanup === 'function') cleanups.push(el._a2uiCleanup)
        }
        break
      }

      default:
        return null
    }

    if (el) {
      el.dataset.a2uiId = comp.id
      if (comp.visibleWhen) {
        const updateVis = () => {
          el.hidden = !store.evaluateVisibility(comp.visibleWhen)
        }
        updateVis()
        reactiveBindings.push(updateVis)
      }
    }
    return el
  }

  const rootWrap = document.createElement('div')
  rootWrap.className = 'a2ui-surface'
  rootWrap.dataset.surfaceId = store.getSurfaceId()
  applyLanguageAttributes(rootWrap, null, { autoDir: true })
  const renderedRoot = renderNode(store.getRootId(), 0)
  if (!renderedRoot) return null
  rootWrap.appendChild(renderedRoot)

  if (!isPureSandboxRoot && !hideExportToolbar) {
    const strip = document.createElement('div')
    strip.className = 'a2ui-export-strip'
    const exportTitle = String(rootComp?.title || '').trim() || resolveLabel(t('chat:a2ui.sandboxBadge'), 'chat:a2ui.sandboxBadge', 'Interactive Visual')
    const makeBtn = (label, onClick) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'a2ui-sandbox-export-btn'
      btn.textContent = label
      btn.addEventListener('click', async () => {
        if (btn.disabled) return
        btn.disabled = true
        try {
          await onClick()
        } catch (err) {
          console.error('Artifact export action failed:', err)
        } finally {
          btn.disabled = false
        }
      })
      return btn
    }
    strip.append(
      makeBtn(resolveLabel(t('chat:artifacts.exportPng'), 'chat:artifacts.exportPng', 'PNG'), async () => {
        const { exportArtifactPng } = await import('./artifactExport.js')
        await exportArtifactPng({ surface: surfacePayload, title: exportTitle, rootEl: rootWrap })
      }),
      makeBtn(resolveLabel(t('chat:artifacts.exportHtml'), 'chat:artifacts.exportHtml', 'HTML'), async () => {
        const { exportArtifactHtml } = await import('./artifactExport.js')
        await exportArtifactHtml({ surface: surfacePayload, title: exportTitle, rootEl: rootWrap })
      }),
    )
    if (resolvedArtifactId && onOpenArtifact !== false) {
      strip.append(
        makeBtn(resolveLabel(t('chat:artifacts.openInVault'), 'chat:artifacts.openInVault', 'Artifacts'), () => {
          if (typeof onOpenArtifact === 'function') {
            return onOpenArtifact(resolvedArtifactId)
          }
          if (typeof window !== 'undefined' && window.location) {
            window.location.hash = `#chats?artifact=${encodeURIComponent(resolvedArtifactId)}`
          }
          return undefined
        }),
      )
    }
    rootWrap.appendChild(strip)
  }

  const unsub = store.subscribe(() => {
    for (const fn of reactiveBindings) {
      try { fn() } catch { /* keep reactive loop resilient */ }
    }
  })
  cleanups.push(unsub)

  rootWrap._a2uiStore = store
  rootWrap._a2uiCleanup = () => {
    cleanups.forEach(fn => {
      try { fn() } catch { /* ignore */ }
    })
  }
  return rootWrap
}

export function mountOrUpdateA2uiHost(containerEl, surfacePayload, options = {}) {
  if (!containerEl || !isValidSurfacePayload(surfacePayload)) return null
  let host = containerEl.querySelector(':scope > .chat-a2ui-host')
  if (!host) {
    host = document.createElement('div')
    host.className = 'chat-a2ui-host'
    containerEl.appendChild(host)
  }

  const existingSurface = host.querySelector(':scope > .a2ui-surface')
  let reuseStore = null
  if (existingSurface?._a2uiStore) {
    reuseStore = existingSurface._a2uiStore
    reuseStore.applyPatch(surfacePayload)
  }
  if (typeof existingSurface?._a2uiCleanup === 'function') {
    existingSurface._a2uiCleanup()
  }

  const nextSurface = renderA2uiSurface(surfacePayload, { ...options, store: reuseStore })
  if (!nextSurface) return null
  host.innerHTML = ''
  host.appendChild(nextSurface)
  return nextSurface
}
