/**
 * Dedicated modals for Research Whiteboard power tools:
 * - Page Quick Look side-by-side lightbox (high-res PDF + EasyPaper translation)
 * - Keyboard Shortcut Cheatsheet (?)
 * - Research Board Templates Picker
 * - Paper Page Range Filter modal
 */

import { icon } from '../icons.js'
import { skeletonLines } from '../statusState.js'
import { t } from '../i18n.js'
import { renderMemoMarkdownHtml } from '../memoMarkdown.js'
import { enqueuePdfPageRender } from './whiteboardPdfPool.js'
import { parsePageRangeSpec } from './whiteboardModel.js'

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function isMacPlatform() {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '')
}

// ── 1. Page Quick Look Side-by-Side Lightbox ───────────────────────────────

export function openQuickLookModal({
  docId,
  docTitle,
  pageNum = 1,
  totalPages = 1,
  onLoadTranslation,
  onOpenInViewer,
}) {
  let currentPage = Math.max(1, Math.min(Math.max(1, totalPages), Number(pageNum) || 1))
  const maxPages = Math.max(currentPage, Number(totalPages) || 1)
  let activeAbort = null

  const overlay = document.createElement('div')
  overlay.className = 'wb-modal-overlay'
  overlay.innerHTML = `
    <div class="wb-quicklook-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('whiteboard:quicklook.title'))}">
      <div class="wb-picker-header">
        <div class="wb-quicklook-title-wrap">
          <span class="wb-quicklook-doc-title">${escapeHtml(docTitle || docId)}</span>
          <span class="wb-quicklook-page-pill">p.${currentPage} / ${maxPages}</span>
        </div>
        <div class="wb-quicklook-header-actions">
          <button type="button" class="wb-btn-outline wb-ql-prev-btn" ${currentPage <= 1 ? 'disabled' : ''}>${icon('chevronLeft', 14)}<span>${escapeHtml(t('whiteboard:quicklook.prev'))}</span></button>
          <button type="button" class="wb-btn-outline wb-ql-next-btn" ${currentPage >= maxPages ? 'disabled' : ''}><span>${escapeHtml(t('whiteboard:quicklook.next'))}</span>${icon('chevronRight', 14)}</button>
          <button type="button" class="wb-btn-primary wb-ql-open-viewer-btn">${icon('externalLink', 13)}<span>${escapeHtml(t('whiteboard:page.openInViewer'))}</span></button>
          <button type="button" class="wb-icon-btn wb-picker-close" aria-label="${escapeHtml(t('whiteboard:common.close'))}">${icon('x', 14)}</button>
        </div>
      </div>
      <div class="wb-quicklook-body">
        <div class="wb-quicklook-pdf-pane">
          <div class="wb-quicklook-pane-label">${escapeHtml(t('whiteboard:quicklook.pdfPane'))}</div>
          <div class="wb-quicklook-canvas-scroll">
            <canvas class="wb-quicklook-canvas"></canvas>
          </div>
        </div>
        <div class="wb-quicklook-trans-pane">
          <div class="wb-quicklook-pane-label">${icon('languages', 13)}<span>${escapeHtml(t('whiteboard:quicklook.translationPane'))}</span></div>
          <div class="wb-quicklook-trans-content"></div>
        </div>
      </div>
    </div>
  `

  const pagePill = overlay.querySelector('.wb-quicklook-page-pill')
  const prevBtn = overlay.querySelector('.wb-ql-prev-btn')
  const nextBtn = overlay.querySelector('.wb-ql-next-btn')
  const canvasEl = overlay.querySelector('.wb-quicklook-canvas')
  const transEl = overlay.querySelector('.wb-quicklook-trans-content')

  async function renderCurrentPage() {
    if (activeAbort) activeAbort.abort()
    activeAbort = new AbortController()
    const signal = activeAbort.signal
    const pageToLoad = currentPage

    pagePill.textContent = `p.${pageToLoad} / ${maxPages}`
    prevBtn.disabled = pageToLoad <= 1
    nextBtn.disabled = pageToLoad >= maxPages

    enqueuePdfPageRender({
      docId,
      pageNum: pageToLoad,
      canvas: canvasEl,
      worldWidth: 760,
      zoom: 1.8,
      signal,
    })

    transEl.innerHTML = skeletonLines(t('whiteboard:page.loadingTranslation'), ['100%', '92%', '97%', '86%', '94%', '58%'])
    try {
      const text = await Promise.resolve(onLoadTranslation?.(docId, pageToLoad))
      if (signal.aborted || !transEl.isConnected) return
      transEl.innerHTML = text
        ? `<div class="wb-translation-prose">${renderMemoMarkdownHtml(text)}</div>`
        : `<div class="wb-translation-empty">${escapeHtml(t('whiteboard:page.noTranslation'))}</div>`
    } catch {
      if (signal.aborted || !transEl.isConnected) return
      transEl.innerHTML = `<div class="wb-translation-empty">${escapeHtml(t('whiteboard:page.noTranslation'))}</div>`
    }
  }

  const close = () => {
    if (activeAbort) activeAbort.abort()
    window.removeEventListener('keydown', onKey, true)
    overlay.remove()
  }

  const onKey = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (event.key === 'ArrowLeft' && currentPage > 1) {
      event.preventDefault()
      event.stopPropagation()
      currentPage -= 1
      renderCurrentPage()
    } else if (event.key === 'ArrowRight' && currentPage < maxPages) {
      event.preventDefault()
      event.stopPropagation()
      currentPage += 1
      renderCurrentPage()
    }
  }
  window.addEventListener('keydown', onKey, true)

  prevBtn.addEventListener('click', () => {
    if (currentPage <= 1) return
    currentPage -= 1
    renderCurrentPage()
  })
  nextBtn.addEventListener('click', () => {
    if (currentPage >= maxPages) return
    currentPage += 1
    renderCurrentPage()
  })
  overlay.querySelector('.wb-ql-open-viewer-btn').addEventListener('click', () => {
    const p = currentPage
    close()
    onOpenInViewer?.(docId, p)
  })
  overlay.querySelector('.wb-picker-close').addEventListener('click', close)
  overlay.addEventListener('click', e => { if (e.target === overlay) close() })

  document.body.appendChild(overlay)
  renderCurrentPage()
}

// ── 2. Keyboard Shortcut Cheatsheet Modal ──────────────────────────────────

export function openShortcutsModal() {
  const mod = isMacPlatform() ? '⌘' : 'Ctrl'
  const groups = [
    {
      title: t('whiteboard:shortcuts.groupTools'),
      rows: [
        ['V', t('whiteboard:tools.select')],
        ['H / Space', t('whiteboard:tools.hand')],
        ['C', t('whiteboard:tools.connector')],
        ['N', t('whiteboard:tools.sticky')],
        ['M', t('whiteboard:tools.markdown')],
        ['T', t('whiteboard:tools.text')],
        ['R', t('whiteboard:tools.shape')],
        ['F', t('whiteboard:tools.frame')],
        ['B', t('whiteboard:tools.matrix')],
        ['S', t('whiteboard:tools.crop')],
        ['P', t('whiteboard:tools.pen')],
        ['G', t('whiteboard:tools.highlighter')],
        ['E', t('whiteboard:tools.eraser')],
        ['L', t('whiteboard:tools.laser')],
      ],
    },
    {
      title: t('whiteboard:shortcuts.groupEditing'),
      rows: [
        ['Backspace / Del', t('whiteboard:shortcuts.delete')],
        [`${mod}+C / ${mod}+V`, t('whiteboard:shortcuts.copyPaste')],
        [`${mod}+D`, t('whiteboard:shortcuts.duplicate')],
        [`${mod}+A`, t('whiteboard:shortcuts.selectAll')],
        [`${mod}+Z / ${mod}+Shift+Z`, t('whiteboard:shortcuts.undoRedo')],
        [`${mod}+G`, t('whiteboard:selection.wrapFrame')],
        [`${mod}+L`, t('whiteboard:shortcuts.toggleLock')],
        [`${mod}+] / ${mod}+[`, t('whiteboard:shortcuts.layerOrder')],
        ['↑ ↓ ← → (Shift ×4)', t('whiteboard:shortcuts.nudge')],
        ['Alt + Drag', t('whiteboard:shortcuts.disableSnap')],
        ['Esc', t('whiteboard:shortcuts.escape')],
      ],
    },
    {
      title: t('whiteboard:shortcuts.groupNavigation'),
      rows: [
        [`${mod}+F`, t('whiteboard:shortcuts.searchBoard')],
        ['Shift+1 / Shift+2', t('whiteboard:shortcuts.fitViews')],
        [`${mod}+0 / + / -`, t('whiteboard:shortcuts.zoomControls')],
        ['[ / ]', t('whiteboard:shortcuts.togglePanels')],
        ['O', t('whiteboard:shortcuts.quickLook')],
        ['?', t('whiteboard:shortcuts.openHelp')],
      ],
    },
  ]

  const overlay = document.createElement('div')
  overlay.className = 'wb-modal-overlay'
  overlay.innerHTML = `
    <div class="wb-shortcuts-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('whiteboard:shortcuts.title'))}">
      <div class="wb-picker-header">
        <h3>${icon('keyboard', 16)}<span>${escapeHtml(t('whiteboard:shortcuts.title'))}</span></h3>
        <button type="button" class="wb-icon-btn wb-picker-close" aria-label="${escapeHtml(t('whiteboard:common.close'))}">${icon('x', 14)}</button>
      </div>
      <div class="wb-shortcuts-grid">
        ${groups.map(grp => `
          <div class="wb-shortcuts-col">
            <h4>${escapeHtml(grp.title)}</h4>
            <div class="wb-shortcuts-list">
              ${grp.rows.map(([keys, desc]) => `
                <div class="wb-shortcut-row">
                  <span class="wb-shortcut-desc">${escapeHtml(desc)}</span>
                  <kbd class="wb-shortcut-kbd">${escapeHtml(keys)}</kbd>
                </div>
              `).join('')}
            </div>
          </div>
        `).join('')}
      </div>
    </div>
  `

  const close = () => {
    window.removeEventListener('keydown', onKey, true)
    overlay.remove()
  }
  const onKey = event => {
    if (event.key === 'Escape' || event.key === '?') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  window.addEventListener('keydown', onKey, true)
  overlay.querySelector('.wb-picker-close').addEventListener('click', close)
  overlay.addEventListener('click', e => { if (e.target === overlay) close() })
  document.body.appendChild(overlay)
}

// ── 3. Research Templates Picker Modal ─────────────────────────────────────

export function openTemplatesModal({ onApplyTemplate, onOpenGuide }) {
  const templates = [
    {
      key: 'lit-review',
      title: t('whiteboard:templates.litReviewTitle'),
      desc: t('whiteboard:templates.litReviewDesc'),
      tags: [t('whiteboard:templates.zoneProblem'), t('whiteboard:templates.zoneApproach'), t('whiteboard:templates.zoneGaps')],
      accent: 'blue',
    },
    {
      key: 'method-compare',
      title: t('whiteboard:templates.methodCompareTitle'),
      desc: t('whiteboard:templates.methodCompareDesc'),
      tags: [t('whiteboard:templates.zoneBaseline'), t('whiteboard:templates.zoneProposed'), t('whiteboard:tools.matrix')],
      accent: 'emerald',
    },
    {
      key: 'experiment-ablation',
      title: t('whiteboard:templates.ablationTitle'),
      desc: t('whiteboard:templates.ablationDesc'),
      tags: [t('whiteboard:templates.zoneSetup'), t('whiteboard:templates.zoneResults'), t('whiteboard:templates.zoneAblation')],
      accent: 'amber',
    },
    {
      key: 'paper-rebuttal',
      title: t('whiteboard:templates.rebuttalTitle'),
      desc: t('whiteboard:templates.rebuttalDesc'),
      tags: [t('whiteboard:templates.zoneReviewer'), t('whiteboard:templates.zoneEvidence'), t('whiteboard:templates.zoneAction')],
      accent: 'rose',
    },
  ]

  const overlay = document.createElement('div')
  overlay.className = 'wb-modal-overlay'
  overlay.innerHTML = `
    <div class="wb-templates-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('whiteboard:templates.modalTitle'))}">
      <div class="wb-picker-header">
        <h3>${icon('layoutTemplate', 16)}<span>${escapeHtml(t('whiteboard:templates.modalTitle'))}</span></h3>
        <div class="wb-picker-header-actions">
          ${onOpenGuide ? `<button type="button" class="wb-btn-outline wb-tpl-guide-btn">${icon('bookOpen', 13)}<span>${escapeHtml(t('whiteboard:guide.openGuideBtn'))}</span></button>` : ''}
          <button type="button" class="wb-icon-btn wb-picker-close" aria-label="${escapeHtml(t('whiteboard:common.close'))}">${icon('x', 14)}</button>
        </div>
      </div>
      <div class="wb-template-featured-wrap">
        <button type="button" class="wb-template-card wb-template-featured" data-template-key="example-guide">
          <div class="wb-template-card-head">
            <span class="wb-template-badge">${escapeHtml(t('whiteboard:templates.exampleBadge'))}</span>
            <strong>${escapeHtml(t('whiteboard:templates.exampleTitle'))}</strong>
          </div>
          <p>${escapeHtml(t('whiteboard:templates.exampleDesc'))}</p>
          <div class="wb-template-tags">
            <span>Attention Is All You Need (2017)</span>
            <span>FlashAttention (2022)</span>
            <span>Mamba (2023)</span>
            <span>${escapeHtml(t('whiteboard:tools.connector'))} · ${escapeHtml(t('whiteboard:tools.matrix'))}</span>
          </div>
        </button>
      </div>
      <div class="wb-templates-grid">
        ${templates.map(tpl => `
          <button type="button" class="wb-template-card wb-accent-${tpl.accent}" data-template-key="${tpl.key}">
            <div class="wb-template-card-head">
              <span class="wb-template-dot"></span>
              <strong>${escapeHtml(tpl.title)}</strong>
            </div>
            <p>${escapeHtml(tpl.desc)}</p>
            <div class="wb-template-tags">
              ${tpl.tags.map(tag => `<span>${escapeHtml(tag)}</span>`).join('')}
            </div>
          </button>
        `).join('')}
      </div>
    </div>
  `

  const close = () => {
    window.removeEventListener('keydown', onKey, true)
    overlay.remove()
  }
  const onKey = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  window.addEventListener('keydown', onKey, true)
  overlay.querySelector('.wb-picker-close').addEventListener('click', close)
  overlay.querySelector('.wb-tpl-guide-btn')?.addEventListener('click', () => {
    close()
    onOpenGuide?.()
  })
  overlay.addEventListener('click', e => { if (e.target === overlay) close() })
  overlay.querySelectorAll('.wb-template-card').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.templateKey
      close()
      onApplyTemplate?.(key)
    })
  })
  document.body.appendChild(overlay)
}

// ── 3b. Whiteboard Usage Guide Modal (Real-Paper Worked Example) ───────────

export function openWhiteboardGuideModal({ onApplyExample, onOpenShortcuts }) {
  const steps = [
    {
      num: '01',
      iconName: 'bookOpen',
      accent: 'blue',
      title: t('whiteboard:guide.step1Title'),
      desc: t('whiteboard:guide.step1Desc'),
      example: t('whiteboard:guide.step1Example'),
    },
    {
      num: '02',
      iconName: 'frame',
      accent: 'violet',
      title: t('whiteboard:guide.step2Title'),
      desc: t('whiteboard:guide.step2Desc'),
      example: t('whiteboard:guide.step2Example'),
    },
    {
      num: '03',
      iconName: 'crop',
      accent: 'amber',
      title: t('whiteboard:guide.step3Title'),
      desc: t('whiteboard:guide.step3Desc'),
      example: t('whiteboard:guide.step3Example'),
    },
    {
      num: '04',
      iconName: 'gitBranch',
      accent: 'emerald',
      title: t('whiteboard:guide.step4Title'),
      desc: t('whiteboard:guide.step4Desc'),
      example: t('whiteboard:guide.step4Example'),
    },
    {
      num: '05',
      iconName: 'layoutGrid',
      accent: 'rose',
      title: t('whiteboard:guide.step5Title'),
      desc: t('whiteboard:guide.step5Desc'),
      example: t('whiteboard:guide.step5Example'),
    },
  ]

  const overlay = document.createElement('div')
  overlay.className = 'wb-modal-overlay'
  overlay.innerHTML = `
    <div class="wb-guide-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('whiteboard:guide.modalTitle'))}">
      <div class="wb-picker-header">
        <h3>${icon('bookOpen', 16)}<span>${escapeHtml(t('whiteboard:guide.modalTitle'))}</span></h3>
        <button type="button" class="wb-icon-btn wb-picker-close" aria-label="${escapeHtml(t('whiteboard:common.close'))}">${icon('x', 14)}</button>
      </div>
      <div class="wb-guide-body">
        <div class="wb-guide-hero">
          <div class="wb-guide-hero-text">
            <span class="wb-template-badge">${escapeHtml(t('whiteboard:guide.scenarioBadge'))}</span>
            <h4>${escapeHtml(t('whiteboard:guide.scenarioTitle'))}</h4>
            <p>${escapeHtml(t('whiteboard:guide.scenarioDesc'))}</p>
          </div>
          <div class="wb-guide-flow-diagram" aria-hidden="true">
            <div class="wb-guide-flow-node wb-accent-blue">
              <small>${escapeHtml(t('whiteboard:guide.flowZone1'))}</small>
              <strong>Attention Is All You Need</strong>
              <span>Vaswani et al., 2017 · O(N²)</span>
            </div>
            <span class="wb-guide-flow-arrow">${icon('arrowRight', 15)}</span>
            <div class="wb-guide-flow-node wb-accent-violet">
              <small>${escapeHtml(t('whiteboard:guide.flowZone2'))}</small>
              <strong>FlashAttention · Mamba</strong>
              <span>Dao 2022 · Gu &amp; Dao 2023</span>
            </div>
            <span class="wb-guide-flow-arrow">${icon('arrowRight', 15)}</span>
            <div class="wb-guide-flow-node wb-accent-emerald">
              <small>${escapeHtml(t('whiteboard:guide.flowZone3'))}</small>
              <strong>${escapeHtml(t('whiteboard:guide.flowZone3Paper'))}</strong>
              <span>${escapeHtml(t('whiteboard:guide.flowZone3Meta'))}</span>
            </div>
          </div>
        </div>

        <div class="wb-guide-steps">
          ${steps.map(step => `
            <div class="wb-guide-step wb-accent-${step.accent}">
              <div class="wb-guide-step-num">${step.num}</div>
              <div class="wb-guide-step-content">
                <div class="wb-guide-step-head">
                  ${icon(step.iconName, 14)}
                  <strong>${escapeHtml(step.title)}</strong>
                </div>
                <p>${escapeHtml(step.desc)}</p>
                <div class="wb-guide-step-example">${escapeHtml(step.example)}</div>
              </div>
            </div>
          `).join('')}
        </div>

        <div class="wb-guide-shortcuts-strip">
          <span><strong>Space + Drag</strong> ${escapeHtml(t('whiteboard:guide.tipPan'))}</span>
          <span><strong>Ctrl + Scroll</strong> ${escapeHtml(t('whiteboard:guide.tipZoom'))}</span>
          <span><strong>Shift + 1</strong> ${escapeHtml(t('whiteboard:guide.tipFit'))}</span>
          <span><strong>Delete</strong> ${escapeHtml(t('whiteboard:guide.tipDelete'))}</span>
        </div>
      </div>
      <div class="wb-picker-footer wb-guide-footer">
        <button type="button" class="wb-btn-outline wb-guide-shortcuts-btn">${icon('keyboard', 13)}<span>${escapeHtml(t('whiteboard:shortcuts.title'))}</span></button>
        <div class="wb-guide-footer-right">
          <button type="button" class="wb-btn-outline wb-picker-cancel">${escapeHtml(t('whiteboard:common.close'))}</button>
          <button type="button" class="wb-btn-primary wb-guide-apply-btn">${icon('layoutTemplate', 14)}<span>${escapeHtml(t('whiteboard:guide.loadExampleBtn'))}</span></button>
        </div>
      </div>
    </div>
  `

  const close = () => {
    window.removeEventListener('keydown', onKey, true)
    overlay.remove()
  }
  const onKey = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  window.addEventListener('keydown', onKey, true)
  overlay.querySelector('.wb-picker-close').addEventListener('click', close)
  overlay.querySelector('.wb-picker-cancel').addEventListener('click', close)
  overlay.addEventListener('click', e => { if (e.target === overlay) close() })
  overlay.querySelector('.wb-guide-shortcuts-btn').addEventListener('click', () => {
    close()
    onOpenShortcuts?.()
  })
  overlay.querySelector('.wb-guide-apply-btn').addEventListener('click', () => {
    close()
    onApplyExample?.()
  })
  document.body.appendChild(overlay)
}

// ── 4. Paper Page Range Filter Modal ───────────────────────────────────────

export function openPageFilterModal({ groupTitle, totalPages = 1, currentPages = null, onApply }) {
  const maxPages = Math.max(1, Number(totalPages) || 1)
  const selected = new Set(
    Array.isArray(currentPages) && currentPages.length > 0
      ? currentPages
      : Array.from({ length: maxPages }, (_, i) => i + 1)
  )

  const overlay = document.createElement('div')
  overlay.className = 'wb-modal-overlay'
  overlay.innerHTML = `
    <div class="wb-pagefilter-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('whiteboard:pageFilter.title'))}">
      <div class="wb-picker-header">
        <h3>${icon('filter', 15)}<span>${escapeHtml(t('whiteboard:pageFilter.title'))} — ${escapeHtml(groupTitle)}</span></h3>
        <button type="button" class="wb-icon-btn wb-picker-close" aria-label="${escapeHtml(t('whiteboard:common.close'))}">${icon('x', 14)}</button>
      </div>
      <div class="wb-pagefilter-body">
        <div class="wb-pagefilter-input-row">
          <input type="text" class="wb-pagefilter-spec-input" placeholder="${escapeHtml(t('whiteboard:pageFilter.placeholder'))}" />
          <button type="button" class="wb-btn-outline wb-pf-all-btn">${escapeHtml(t('whiteboard:pageFilter.selectAll'))}</button>
          <button type="button" class="wb-btn-outline wb-pf-cover-btn">${escapeHtml(t('whiteboard:pageFilter.coverOnly'))}</button>
        </div>
        <div class="wb-pagefilter-pills">
          ${Array.from({ length: maxPages }, (_, idx) => {
            const p = idx + 1
            return `<button type="button" class="wb-pf-pill${selected.has(p) ? ' active' : ''}" data-page="${p}">p.${p}</button>`
          }).join('')}
        </div>
      </div>
      <div class="wb-picker-footer">
        <button type="button" class="wb-btn-outline wb-picker-cancel">${escapeHtml(t('whiteboard:common.cancel'))}</button>
        <button type="button" class="wb-btn-primary wb-picker-confirm">${escapeHtml(t('whiteboard:pageFilter.apply'))}</button>
      </div>
    </div>
  `

  const specInput = overlay.querySelector('.wb-pagefilter-spec-input')
  const pills = [...overlay.querySelectorAll('.wb-pf-pill')]

  function syncPillsFromSet() {
    pills.forEach(btn => {
      const p = Number(btn.dataset.page)
      btn.classList.toggle('active', selected.has(p))
    })
  }

  function formatCompactSpec() {
    const sorted = [...selected].sort((a, b) => a - b)
    if (sorted.length === maxPages) return `1-${maxPages}`
    const ranges = []
    let start = null
    let prev = null
    for (const p of sorted) {
      if (start === null) { start = p; prev = p }
      else if (p === prev + 1) { prev = p }
      else {
        ranges.push(start === prev ? `${start}` : `${start}-${prev}`)
        start = p; prev = p
      }
    }
    if (start !== null) ranges.push(start === prev ? `${start}` : `${start}-${prev}`)
    return ranges.join(', ')
  }

  specInput.value = formatCompactSpec()

  pills.forEach(btn => {
    btn.addEventListener('click', () => {
      const p = Number(btn.dataset.page)
      if (selected.has(p)) {
        if (selected.size > 1) selected.delete(p)
      } else {
        selected.add(p)
      }
      syncPillsFromSet()
      specInput.value = formatCompactSpec()
    })
  })

  specInput.addEventListener('input', () => {
    const parsed = parsePageRangeSpec(specInput.value, maxPages)
    if (parsed.length > 0) {
      selected.clear()
      parsed.forEach(p => selected.add(p))
      syncPillsFromSet()
    }
  })

  overlay.querySelector('.wb-pf-all-btn').addEventListener('click', () => {
    selected.clear()
    for (let p = 1; p <= maxPages; p++) selected.add(p)
    syncPillsFromSet()
    specInput.value = formatCompactSpec()
  })
  overlay.querySelector('.wb-pf-cover-btn').addEventListener('click', () => {
    selected.clear()
    selected.add(1)
    syncPillsFromSet()
    specInput.value = '1'
  })

  const close = () => {
    window.removeEventListener('keydown', onKey, true)
    overlay.remove()
  }
  const onKey = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  window.addEventListener('keydown', onKey, true)
  overlay.querySelector('.wb-picker-close').addEventListener('click', close)
  overlay.querySelector('.wb-picker-cancel').addEventListener('click', close)
  overlay.addEventListener('click', e => { if (e.target === overlay) close() })
  overlay.querySelector('.wb-picker-confirm').addEventListener('click', () => {
    const pages = [...selected].sort((a, b) => a - b)
    if (pages.length === 0) return
    close()
    onApply?.(pages)
  })
  document.body.appendChild(overlay)
}

// ── 5. AI Auto-Whiteboard Builder Modal ────────────────────────────────────

export function openAiAutoBuildModal({
  papers = [],
  folders = [],
  boardDocIds = [],
  isBoardEmpty = true,
  initialScope = null,
  initialSeedDocId = null,
  initialTargetMode = null,
  fetchCandidates = null,
  onStartBuild,
}) {
  const MAX_PAPERS_LIMIT = 10
  const MIN_PAPERS_LIMIT = 5
  const hasPapers = Array.isArray(papers) && papers.length > 0
  const boardSet = new Set(boardDocIds || [])
  const hasBoardPapers = boardSet.size > 0
  const paperIdSet = new Set(papers.map(p => p.id))

  const validInitialSeed = initialSeedDocId && paperIdSet.has(initialSeedDocId) ? initialSeedDocId : null
  const defaultSeedDocId = validInitialSeed || [...boardSet].find(id => paperIdSet.has(id)) || papers[0]?.id || ''
  let activeScope = initialScope && ['auto', 'seed', 'board', 'folder', 'manual'].includes(initialScope)
    ? initialScope
    : (validInitialSeed ? 'seed' : (hasBoardPapers ? 'board' : 'auto'))
  if (activeScope === 'board' && !hasBoardPapers) activeScope = 'auto'
  if (activeScope === 'folder' && folders.length === 0) activeScope = 'auto'

  let maxPapers = Math.max(MIN_PAPERS_LIMIT, Math.min(MAX_PAPERS_LIMIT, 8))
  let selectedGroupId = null // null = AI auto-select from all
  let selectedSeedDocId = defaultSeedDocId
  let seedRelationMode = 'all' // 'all' | 'both' | 'domain' | 'method' | 'lineage'
  let seedRelatedCache = new Map() // seedDocId -> { loading, items: [...], axisCounts: {...} }
  let seedCheckedIds = new Set()
  let seedCustomSelection = false
  const defaultFolder = folders.find(f => papers.some(p => p.folder_id === f.id)) || folders[0]
  let selectedFolderId = defaultFolder?.id || ''
  let manualSelectedIds = new Set(
    (hasBoardPapers ? [...boardSet] : papers.map(p => p.id)).slice(0, maxPapers)
  )
  let manualSearch = ''
  let expandBoardRelated = true
  let targetMode = isBoardEmpty
    ? 'append'
    : (initialTargetMode === 'append' || initialTargetMode === 'new-board' ? initialTargetMode : 'new-board')
  let paperDisplayMode = 'cover-stack' // 'cover-stack' | 'first-pages'
  let includeNotes = true
  let includeRelations = true
  let includeMatrixAndSynthesis = true
  let includeExternalRecommendations = false
  let writeMode = 'ai' // 'ai' | 'skeleton'
  let candidatesState = { loading: hasPapers, data: null, error: null }

  const overlay = document.createElement('div')
  overlay.className = 'wb-modal-overlay'
  overlay.innerHTML = `
    <div class="wb-ai-build-modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('whiteboard:autoBuild.modalTitle'))}">
      <div class="wb-picker-header">
        <div class="wb-ai-build-header-title">
          <h3>${icon('sparkles', 16)}<span>${escapeHtml(t('whiteboard:autoBuild.modalTitle'))}</span></h3>
          <p class="wb-ai-build-subtitle">${escapeHtml(t('whiteboard:autoBuild.modalSubtitle'))}</p>
        </div>
        <button type="button" class="wb-icon-btn wb-picker-close" aria-label="${escapeHtml(t('whiteboard:common.close'))}">${icon('x', 14)}</button>
      </div>

      <div class="wb-ai-build-body">
        ${!hasPapers ? `
          <div class="wb-ai-build-empty">
            <div class="wb-ai-build-empty-icon">${icon('bookOpen', 24)}</div>
            <p>${escapeHtml(t('whiteboard:autoBuild.noPapers'))}</p>
          </div>
        ` : `
          <div class="wb-ai-build-section">
            <div class="wb-ai-build-section-head">
              <span class="wb-ai-build-label">${escapeHtml(t('whiteboard:autoBuild.scopeLabel'))}</span>
              <span class="wb-ai-build-count-pill" id="wb-ab-total-pill">${escapeHtml(t('whiteboard:autoBuild.libraryCount', { count: papers.length }))}</span>
            </div>
            <div class="wb-ai-scope-tabs" role="tablist">
              <button type="button" class="wb-ai-scope-tab${activeScope === 'auto' ? ' active' : ''}" data-ab-scope="auto" role="tab">${icon('sparkles', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.scopeAuto'))}</span></button>
              <button type="button" class="wb-ai-scope-tab${activeScope === 'seed' ? ' active' : ''}" data-ab-scope="seed" role="tab">${icon('gitBranch', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.scopeSeed'))}</span></button>
              ${hasBoardPapers ? `<button type="button" class="wb-ai-scope-tab${activeScope === 'board' ? ' active' : ''}" data-ab-scope="board" role="tab">${icon('layers', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.scopeBoard', { count: boardSet.size }))}</span></button>` : ''}
              ${folders.length > 0 ? `<button type="button" class="wb-ai-scope-tab${activeScope === 'folder' ? ' active' : ''}" data-ab-scope="folder" role="tab">${icon('folder', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.scopeFolder'))}</span></button>` : ''}
              <button type="button" class="wb-ai-scope-tab${activeScope === 'manual' ? ' active' : ''}" data-ab-scope="manual" role="tab">${icon('listChecks', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.scopeManual'))}</span></button>
            </div>
            <div class="wb-ai-scope-panel" id="wb-ab-scope-panel"></div>
          </div>

          <div class="wb-ai-build-row-grid">
            <div class="wb-ai-build-section" id="wb-ab-limit-section">
              <label class="wb-ai-build-label">${escapeHtml(t('whiteboard:autoBuild.maxPapersLabel'))}</label>
              <div class="wb-ai-limit-pills" id="wb-ab-limit-pills">
                ${[5, 6, 7, 8, 9, 10].map(n => `
                  <button type="button" class="wb-ai-limit-pill${n === maxPapers ? ' active' : ''}" data-ab-limit="${n}">${n}</button>
                `).join('')}
              </div>
              <span class="wb-ai-build-hint">${escapeHtml(t('whiteboard:autoBuild.maxPapersHint'))}</span>
            </div>

            <div class="wb-ai-build-section">
              <label class="wb-ai-build-label">${escapeHtml(t('whiteboard:autoBuild.paperLayoutLabel'))}</label>
              <div class="wb-ai-seg-group" id="wb-ab-display-group">
                <button type="button" class="wb-ai-seg-btn active" data-ab-display="cover-stack">${escapeHtml(t('whiteboard:autoBuild.layoutCoverStack'))}</button>
                <button type="button" class="wb-ai-seg-btn" data-ab-display="first-pages">${escapeHtml(t('whiteboard:autoBuild.layoutFirstPages'))}</button>
              </div>
              <span class="wb-ai-build-hint">${escapeHtml(t('whiteboard:autoBuild.paperLayoutHint'))}</span>
            </div>
          </div>

          ${!isBoardEmpty ? `
            <div class="wb-ai-build-section">
              <label class="wb-ai-build-label">${escapeHtml(t('whiteboard:autoBuild.targetLabel'))}</label>
              <div class="wb-ai-seg-group" id="wb-ab-target-group">
                <button type="button" class="wb-ai-seg-btn${targetMode === 'new-board' ? ' active' : ''}" data-ab-target="new-board">${icon('plus', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.targetNewBoard'))}</span></button>
                <button type="button" class="wb-ai-seg-btn${targetMode === 'append' ? ' active' : ''}" data-ab-target="append">${icon('layoutGrid', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.targetAppend'))}</span></button>
              </div>
            </div>
          ` : ''}

          <div class="wb-ai-build-section">
            <label class="wb-ai-build-label">${escapeHtml(t('whiteboard:autoBuild.writeModeLabel'))}</label>
            <div class="wb-ai-seg-group" id="wb-ab-write-group">
              <button type="button" class="wb-ai-seg-btn active" data-ab-write="ai">${icon('sparkles', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.writeModeAi'))}</span></button>
              <button type="button" class="wb-ai-seg-btn" data-ab-write="skeleton">${icon('gitBranch', 13)}<span>${escapeHtml(t('whiteboard:autoBuild.writeModeSkeleton'))}</span></button>
            </div>
            <span class="wb-ai-build-hint" id="wb-ab-write-hint">${escapeHtml(t('whiteboard:autoBuild.writeModeAiHint'))}</span>
          </div>

          <div class="wb-ai-build-group" id="wb-ab-ai-options">
          <div class="wb-ai-build-section">
            <label class="wb-ai-build-label" for="wb-ab-prompt-input">${escapeHtml(t('whiteboard:autoBuild.promptLabel'))}</label>
            <textarea id="wb-ab-prompt-input" class="wb-synth-prompt-input" rows="2" placeholder="${escapeHtml(t('whiteboard:autoBuild.promptPlaceholder'))}"></textarea>
          </div>

          <div class="wb-ai-build-checks">
            <label class="wb-picker-option-check">
              <input type="checkbox" id="wb-ab-opt-notes" checked />
              <span>${escapeHtml(t('whiteboard:autoBuild.optNotes'))}</span>
            </label>
            <label class="wb-picker-option-check">
              <input type="checkbox" id="wb-ab-opt-relations" checked />
              <span>${escapeHtml(t('whiteboard:autoBuild.optRelations'))}</span>
            </label>
            <label class="wb-picker-option-check">
              <input type="checkbox" id="wb-ab-opt-matrix" checked />
              <span>${escapeHtml(t('whiteboard:autoBuild.optMatrixSynth'))}</span>
            </label>
            <label class="wb-picker-option-check">
              <input type="checkbox" id="wb-ab-opt-external" />
              <span>${escapeHtml(t('whiteboard:autoBuild.optExternalRecs'))}</span>
            </label>
          </div>
          </div>
        `}
      </div>

      <div class="wb-picker-footer">
        <span class="wb-ai-build-footer-note">${escapeHtml(t('whiteboard:autoBuild.undoHint'))}</span>
        <div class="wb-picker-footer-btns">
          <button type="button" class="wb-btn-outline wb-picker-cancel">${escapeHtml(t('whiteboard:common.cancel'))}</button>
          <button type="button" class="wb-btn-primary wb-ab-run-btn ai-action-btn"${!hasPapers ? ' disabled' : ''}>${icon('sparkles', 14)}<span>${escapeHtml(t('whiteboard:autoBuild.startBtn'))}</span></button>
        </div>
      </div>
    </div>
  `

  const scopePanel = overlay.querySelector('#wb-ab-scope-panel')
  const limitSection = overlay.querySelector('#wb-ab-limit-section')
  const runBtn = overlay.querySelector('.wb-ab-run-btn')

  function filterSeedItemsByAxis(items, mode) {
    const list = Array.isArray(items) ? items : []
    if (!mode || mode === 'all') return list
    if (mode === 'both') {
      return list.filter(item => {
        const axes = Array.isArray(item.matched_axes) ? item.matched_axes : []
        return (axes.includes('domain') && axes.includes('method')) || item.match_axis === 'both'
      })
    }
    return list.filter(item => {
      const axes = Array.isArray(item.matched_axes) ? item.matched_axes : []
      return axes.includes(mode) || item.match_axis === mode
    })
  }

  function computeSeedAxisCounts(items, serverCounts = null) {
    if (serverCounts && typeof serverCounts === 'object') {
      return {
        all: Number(serverCounts.all || 0),
        both: Number(serverCounts.both || 0),
        domain: Number(serverCounts.domain || 0),
        method: Number(serverCounts.method || 0),
        lineage: Number(serverCounts.lineage || 0),
      }
    }
    const list = Array.isArray(items) ? items : []
    return {
      all: list.length,
      both: filterSeedItemsByAxis(list, 'both').length,
      domain: filterSeedItemsByAxis(list, 'domain').length,
      method: filterSeedItemsByAxis(list, 'method').length,
      lineage: filterSeedItemsByAxis(list, 'lineage').length,
    }
  }

  function getAxisBadgeMeta(axis) {
    if (axis === 'both') return { cls: 'is-both', label: t('whiteboard:autoBuild.badgeBoth') }
    if (axis === 'domain') return { cls: 'is-domain', label: t('whiteboard:autoBuild.badgeDomain') }
    if (axis === 'method') return { cls: 'is-method', label: t('whiteboard:autoBuild.badgeMethod') }
    if (axis === 'lineage') return { cls: 'is-lineage', label: t('whiteboard:autoBuild.badgeLineage') }
    return null
  }

  function syncSeedDefaultSelection(items) {
    const visibleItems = filterSeedItemsByAxis(items, seedRelationMode)
    const maxRel = Math.max(0, maxPapers - 1)
    if (!seedCustomSelection) {
      seedCheckedIds = new Set(visibleItems.slice(0, maxRel).map(r => r.doc_id))
    } else {
      const validIds = new Set(visibleItems.map(r => r.doc_id))
      const trimmed = [...seedCheckedIds].filter(id => validIds.has(id)).slice(0, maxRel)
      seedCheckedIds = new Set(trimmed)
    }
  }

  function loadSeedCandidates(seedId) {
    if (!seedId || typeof fetchCandidates !== 'function') return
    const existing = seedRelatedCache.get(seedId)
    if (existing && !existing.loading) {
      syncSeedDefaultSelection(existing.items)
      if (activeScope === 'seed' && overlay.isConnected) renderScopePanel()
      return
    }
    seedRelatedCache.set(seedId, { loading: true, items: [], axisCounts: null })
    if (activeScope === 'seed' && overlay.isConnected) renderScopePanel()
    Promise.resolve(fetchCandidates({
      seed_doc_id: seedId,
      existing_doc_ids: [...boardSet],
      max_papers: MAX_PAPERS_LIMIT,
      relation_mode: 'all',
    })).then(data => {
      const items = Array.isArray(data?.seed_related?.related_papers) ? data.seed_related.related_papers : []
      const axisCounts = data?.seed_related?.axis_counts || null
      seedRelatedCache.set(seedId, { loading: false, items, axisCounts })
      if (!candidatesState.data && data) {
        candidatesState = { loading: false, data, error: null }
      }
      if (selectedSeedDocId === seedId) {
        syncSeedDefaultSelection(items)
      }
      if (overlay.isConnected && activeScope === 'seed') renderScopePanel()
    }).catch(() => {
      seedRelatedCache.set(seedId, { loading: false, items: [], axisCounts: null })
      if (overlay.isConnected && activeScope === 'seed') renderScopePanel()
    })
  }

  function updateRunButtonState() {
    if (!hasPapers || !runBtn) return
    if (activeScope === 'manual') {
      runBtn.disabled = manualSelectedIds.size === 0
    } else if (activeScope === 'seed') {
      runBtn.disabled = !selectedSeedDocId
    } else if (activeScope === 'folder') {
      const count = papers.filter(p => p.folder_id === selectedFolderId).length
      runBtn.disabled = count === 0
    } else {
      runBtn.disabled = false
    }
  }

  function renderScopePanel() {
    if (!scopePanel) return
    if (limitSection) {
      limitSection.classList.toggle('is-muted', activeScope === 'manual')
    }

    if (activeScope === 'auto') {
      const groups = candidatesState.data?.recommended_groups || []
      if (candidatesState.loading) {
        scopePanel.innerHTML = `<div class="wb-ai-scope-loading">${escapeHtml(t('whiteboard:autoBuild.analyzingCandidates'))}</div>`
      } else if (groups.length > 0) {
        scopePanel.innerHTML = `
          <div class="wb-ai-rec-list">
            <button type="button" class="wb-ai-rec-chip${selectedGroupId === null ? ' active' : ''}" data-rec-group="">
              <span class="wb-ai-rec-title">${escapeHtml(t('whiteboard:autoBuild.recAutoAll', { count: Math.min(papers.length, maxPapers) }))}</span>
              <span class="wb-ai-rec-meta">${escapeHtml(t('whiteboard:autoBuild.recAutoAllDesc'))}</span>
            </button>
            ${groups.map(grp => {
              const effectiveCount = Math.min(grp.doc_ids.length, maxPapers)
              const axisMeta = getAxisBadgeMeta(grp.axis)
              return `
              <button type="button" class="wb-ai-rec-chip${selectedGroupId === grp.id ? ' active' : ''}" data-rec-group="${escapeHtml(grp.id)}">
                <span class="wb-ai-rec-title">${axisMeta ? `<span class="wb-ai-axis-badge ${axisMeta.cls}">${escapeHtml(axisMeta.label)}</span>` : ''}${escapeHtml(grp.label)} <em>(${effectiveCount})</em></span>
                <span class="wb-ai-rec-meta">${escapeHtml(grp.reason || '')}</span>
              </button>
            `
            }).join('')}
          </div>
        `
        scopePanel.querySelectorAll('[data-rec-group]').forEach(btn => {
          btn.addEventListener('click', () => {
            selectedGroupId = btn.dataset.recGroup || null
            renderScopePanel()
          })
        })
      } else {
        scopePanel.innerHTML = `<div class="wb-ai-scope-desc">${escapeHtml(t('whiteboard:autoBuild.autoFallbackDesc', { count: Math.min(papers.length, maxPapers) }))}</div>`
      }
      updateRunButtonState()
      return
    }

    if (activeScope === 'seed') {
      const entry = seedRelatedCache.get(selectedSeedDocId) || { loading: typeof fetchCandidates === 'function', items: [], axisCounts: null }
      if (!seedRelatedCache.has(selectedSeedDocId) && typeof fetchCandidates === 'function') {
        loadSeedCandidates(selectedSeedDocId)
      } else if (!entry.loading) {
        syncSeedDefaultSelection(entry.items)
      }
      const maxRel = Math.max(0, maxPapers - 1)
      const allRelItems = entry.items || []
      const axisCounts = computeSeedAxisCounts(allRelItems, entry.axisCounts)
      const relItems = filterSeedItemsByAxis(allRelItems, seedRelationMode)
      const axisTabs = [
        { id: 'all', label: t('whiteboard:autoBuild.axisAll'), count: axisCounts.all },
        { id: 'both', label: t('whiteboard:autoBuild.axisBoth'), count: axisCounts.both },
        { id: 'domain', label: t('whiteboard:autoBuild.axisDomain'), count: axisCounts.domain },
        { id: 'method', label: t('whiteboard:autoBuild.axisMethod'), count: axisCounts.method },
        { id: 'lineage', label: t('whiteboard:autoBuild.axisLineage'), count: axisCounts.lineage },
      ]
      scopePanel.innerHTML = `
        <div class="wb-ai-seed-scope-box">
          <div class="wb-ai-seed-picker-row">
            <label class="wb-ai-seed-sub-label" for="wb-ab-seed-select">${escapeHtml(t('whiteboard:autoBuild.seedAnchorLabel'))}</label>
            <select class="wb-ai-folder-select" id="wb-ab-seed-select">
              ${papers.map(p => {
                const title = p.metadata?.title || p.filename || p.id
                const onBoardSuffix = boardSet.has(p.id) ? ` (${t('whiteboard:drawer.onBoardBadge')})` : ''
                return `<option value="${escapeHtml(p.id)}"${p.id === selectedSeedDocId ? ' selected' : ''}>${escapeHtml(title)}${escapeHtml(onBoardSuffix)}</option>`
              }).join('')}
            </select>
          </div>
          ${entry.loading ? `
            <div class="wb-ai-scope-loading">${escapeHtml(t('whiteboard:autoBuild.seedLoading'))}</div>
          ` : allRelItems.length === 0 ? `
            <div class="wb-ai-scope-desc">${escapeHtml(t('whiteboard:autoBuild.seedNoRelated'))}</div>
          ` : `
            <div class="wb-ai-seed-axis-tabs" role="tablist">
              ${axisTabs.map(tab => `
                <button type="button" class="wb-ai-seed-axis-pill${seedRelationMode === tab.id ? ' active' : ''}" data-seed-axis="${tab.id}" role="tab" aria-selected="${seedRelationMode === tab.id}">
                  <span>${escapeHtml(tab.label)}</span>
                  <em>${tab.count}</em>
                </button>
              `).join('')}
            </div>
            ${relItems.length === 0 ? `
              <div class="wb-ai-scope-desc">${escapeHtml(t('whiteboard:autoBuild.seedNoMatchesForAxis'))}</div>
            ` : `
              <div class="wb-ai-seed-related-head">
                <span>${escapeHtml(t('whiteboard:autoBuild.seedRelatedHeader', { count: relItems.length }))}</span>
                <span class="wb-ai-manual-counter">${escapeHtml(t('whiteboard:autoBuild.seedSelectedCount', { count: seedCheckedIds.size, max: maxRel }))}</span>
              </div>
              <div class="wb-ai-seed-related-list">
                ${relItems.map(item => {
                  const checked = seedCheckedIds.has(item.doc_id)
                  const disabled = !checked && seedCheckedIds.size >= maxRel
                  const onBoard = boardSet.has(item.doc_id)
                  const axisMeta = getAxisBadgeMeta(item.match_axis)
                  return `
                    <label class="wb-ai-seed-row${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}">
                      <input type="checkbox" value="${escapeHtml(item.doc_id)}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''} />
                      <div class="wb-ai-seed-row-body">
                        <div class="wb-ai-seed-row-top">
                          <span class="wb-ai-manual-title">${escapeHtml(item.title)}</span>
                          <span class="wb-ai-seed-badges">
                            ${axisMeta ? `<span class="wb-ai-axis-badge ${axisMeta.cls}">${escapeHtml(axisMeta.label)}</span>` : ''}
                            ${item.verified ? `<span class="wb-ai-axis-badge is-verified">${escapeHtml(t('whiteboard:autoBuild.badgeVerified'))}</span>` : ''}
                            ${onBoard ? `<span class="wb-ai-manual-badge">${escapeHtml(t('whiteboard:drawer.onBoardBadge'))}</span>` : ''}
                          </span>
                        </div>
                        ${item.reason ? `<span class="wb-ai-seed-reason">${escapeHtml(item.reason)}</span>` : ''}
                      </div>
                    </label>
                  `
                }).join('')}
              </div>
            `}
          `}
        </div>
      `
      scopePanel.querySelector('#wb-ab-seed-select')?.addEventListener('change', e => {
        selectedSeedDocId = e.target.value
        seedRelationMode = 'all'
        seedCustomSelection = false
        seedCheckedIds.clear()
        loadSeedCandidates(selectedSeedDocId)
        renderScopePanel()
      })
      scopePanel.querySelectorAll('[data-seed-axis]').forEach(btn => {
        btn.addEventListener('click', () => {
          seedRelationMode = btn.dataset.seedAxis || 'all'
          seedCustomSelection = false
          seedCheckedIds.clear()
          syncSeedDefaultSelection(allRelItems)
          renderScopePanel()
        })
      })
      scopePanel.querySelectorAll('.wb-ai-seed-related-list input[type="checkbox"]').forEach(cb => {
        cb.addEventListener('change', () => {
          seedCustomSelection = true
          if (cb.checked) {
            if (seedCheckedIds.size < maxRel) seedCheckedIds.add(cb.value)
          } else {
            seedCheckedIds.delete(cb.value)
          }
          renderScopePanel()
        })
      })
      updateRunButtonState()
      return
    }

    if (activeScope === 'board') {
      const rawRelated = Math.max(0, (candidatesState.data?.board_related_doc_ids?.length || boardSet.size) - boardSet.size)
      const relatedCount = Math.min(rawRelated, Math.max(0, maxPapers - boardSet.size))
      scopePanel.innerHTML = `
        <div class="wb-ai-board-scope-box">
          <p class="wb-ai-scope-desc">${escapeHtml(t('whiteboard:autoBuild.boardScopeDesc', { count: boardSet.size }))}</p>
          <label class="wb-picker-option-check">
            <input type="checkbox" id="wb-ab-expand-board"${expandBoardRelated ? ' checked' : ''} />
            <span>${escapeHtml(
              relatedCount > 0
                ? t('whiteboard:autoBuild.expandBoardRelatedFound', { count: relatedCount, max: maxPapers })
                : t('whiteboard:autoBuild.expandBoardRelated', { max: maxPapers })
            )}</span>
          </label>
        </div>
      `
      scopePanel.querySelector('#wb-ab-expand-board')?.addEventListener('change', e => {
        expandBoardRelated = Boolean(e.target.checked)
      })
      updateRunButtonState()
      return
    }

    if (activeScope === 'folder') {
      scopePanel.innerHTML = `
        <div class="wb-ai-folder-scope-box">
          <select class="wb-ai-folder-select" id="wb-ab-folder-select">
            ${folders.map(f => {
              const cnt = papers.filter(p => p.folder_id === f.id).length
              return `<option value="${escapeHtml(f.id)}"${f.id === selectedFolderId ? ' selected' : ''}>${escapeHtml(f.name)} (${cnt})</option>`
            }).join('')}
          </select>
          <span class="wb-ai-build-hint">${escapeHtml(t('whiteboard:autoBuild.folderScopeHint', { max: maxPapers }))}</span>
        </div>
      `
      scopePanel.querySelector('#wb-ab-folder-select')?.addEventListener('change', e => {
        selectedFolderId = e.target.value
        updateRunButtonState()
      })
      updateRunButtonState()
      return
    }

    // activeScope === 'manual' — keep search input DOM stable for Korean/CJK IME composition
    const renderManualRows = () => {
      const q = manualSearch.trim().toLowerCase()
      const filtered = papers.filter(p => {
        if (!q) return true
        const title = (p.metadata?.title || p.filename || p.id).toLowerCase()
        const cats = (p.metadata?.categories || []).join(' ').toLowerCase()
        return title.includes(q) || cats.includes(q)
      })
      const counterEl = scopePanel.querySelector('.wb-ai-manual-counter')
      const listEl = scopePanel.querySelector('.wb-ai-manual-list')
      if (counterEl) {
        counterEl.textContent = t('whiteboard:autoBuild.manualSelectedCount', { count: manualSelectedIds.size, max: MAX_PAPERS_LIMIT })
      }
      if (!listEl) return
      listEl.innerHTML = filtered.length === 0
        ? `<div class="wb-ai-scope-desc">${escapeHtml(t('whiteboard:drawer.noMatches'))}</div>`
        : filtered.map(p => {
          const title = p.metadata?.title || p.filename || p.id
          const checked = manualSelectedIds.has(p.id)
          const disabled = !checked && manualSelectedIds.size >= MAX_PAPERS_LIMIT
          const onBoard = boardSet.has(p.id)
          return `
            <label class="wb-ai-manual-row${checked ? ' is-checked' : ''}${disabled ? ' is-disabled' : ''}">
              <input type="checkbox" value="${escapeHtml(p.id)}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''} />
              <span class="wb-ai-manual-title">${escapeHtml(title)}</span>
              ${onBoard ? `<span class="wb-ai-manual-badge">${escapeHtml(t('whiteboard:drawer.onBoardBadge'))}</span>` : ''}
            </label>
          `
        }).join('')
      listEl.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        cb.addEventListener('change', () => {
          if (cb.checked) {
            if (manualSelectedIds.size < MAX_PAPERS_LIMIT) manualSelectedIds.add(cb.value)
          } else {
            manualSelectedIds.delete(cb.value)
          }
          renderManualRows()
          updateRunButtonState()
        })
      })
    }

    if (!scopePanel.querySelector('#wb-ab-manual-search')) {
      scopePanel.innerHTML = `
        <div class="wb-ai-manual-toolbar">
          <input type="search" class="wb-ai-manual-search" id="wb-ab-manual-search" value="${escapeHtml(manualSearch)}" placeholder="${escapeHtml(t('whiteboard:drawer.searchPlaceholder'))}" />
          <span class="wb-ai-manual-counter"></span>
        </div>
        <div class="wb-ai-manual-list"></div>
      `
      scopePanel.querySelector('#wb-ab-manual-search')?.addEventListener('input', e => {
        manualSearch = e.target.value
        renderManualRows()
      })
    }
    renderManualRows()
    updateRunButtonState()
  }

  overlay.querySelectorAll('[data-ab-scope]').forEach(btn => {
    btn.addEventListener('click', () => {
      activeScope = btn.dataset.abScope
      overlay.querySelectorAll('[data-ab-scope]').forEach(b => b.classList.toggle('active', b === btn))
      renderScopePanel()
    })
  })

  overlay.querySelectorAll('[data-ab-limit]').forEach(btn => {
    btn.addEventListener('click', () => {
      maxPapers = Math.max(MIN_PAPERS_LIMIT, Math.min(MAX_PAPERS_LIMIT, Number(btn.dataset.abLimit) || 8))
      overlay.querySelectorAll('[data-ab-limit]').forEach(b => b.classList.toggle('active', b === btn))
      renderScopePanel()
    })
  })

  overlay.querySelectorAll('[data-ab-display]').forEach(btn => {
    btn.addEventListener('click', () => {
      paperDisplayMode = btn.dataset.abDisplay
      overlay.querySelectorAll('[data-ab-display]').forEach(b => b.classList.toggle('active', b === btn))
    })
  })

  overlay.querySelectorAll('[data-ab-target]').forEach(btn => {
    btn.addEventListener('click', () => {
      targetMode = btn.dataset.abTarget
      overlay.querySelectorAll('[data-ab-target]').forEach(b => b.classList.toggle('active', b === btn))
    })
  })

  overlay.querySelectorAll('[data-ab-write]').forEach(btn => {
    btn.addEventListener('click', () => {
      writeMode = btn.dataset.abWrite
      const isSkeleton = writeMode === 'skeleton'
      overlay.querySelectorAll('[data-ab-write]').forEach(b => b.classList.toggle('active', b === btn))
      overlay.querySelector('#wb-ab-ai-options')?.classList.toggle('hidden', isSkeleton)
      overlay.querySelector('#wb-ab-write-hint').textContent = isSkeleton ? t('whiteboard:autoBuild.writeModeSkeletonHint') : t('whiteboard:autoBuild.writeModeAiHint')
      runBtn.querySelector('span').textContent = isSkeleton ? t('whiteboard:autoBuild.skeletonStartBtn') : t('whiteboard:autoBuild.startBtn')
    })
  })

  overlay.querySelector('#wb-ab-opt-notes')?.addEventListener('change', e => { includeNotes = Boolean(e.target.checked) })
  overlay.querySelector('#wb-ab-opt-relations')?.addEventListener('change', e => { includeRelations = Boolean(e.target.checked) })
  overlay.querySelector('#wb-ab-opt-matrix')?.addEventListener('change', e => { includeMatrixAndSynthesis = Boolean(e.target.checked) })
  overlay.querySelector('#wb-ab-opt-external')?.addEventListener('change', e => { includeExternalRecommendations = Boolean(e.target.checked) })

  const close = () => {
    window.removeEventListener('keydown', onKey, true)
    overlay.remove()
  }
  const onKey = event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
  }
  window.addEventListener('keydown', onKey, true)
  overlay.querySelector('.wb-picker-close').addEventListener('click', close)
  overlay.querySelector('.wb-picker-cancel').addEventListener('click', close)
  overlay.addEventListener('click', e => { if (e.target === overlay) close() })

  runBtn?.addEventListener('click', () => {
    if (!hasPapers) return
    const prompt = (overlay.querySelector('#wb-ab-prompt-input')?.value || '').trim()
    let docIds = []
    let scope = activeScope
    let folderId = null
    let seedDocId = null

    if (activeScope === 'manual') {
      docIds = [...manualSelectedIds].slice(0, MAX_PAPERS_LIMIT)
      if (docIds.length === 0) return
    } else if (activeScope === 'seed') {
      if (!selectedSeedDocId) return
      seedDocId = selectedSeedDocId
      const entry = seedRelatedCache.get(selectedSeedDocId)
      if (entry && !entry.loading && entry.items.length > 0) {
        docIds = [selectedSeedDocId, ...seedCheckedIds].slice(0, maxPapers)
      }
    } else if (activeScope === 'auto' && selectedGroupId) {
      const grp = (candidatesState.data?.recommended_groups || []).find(g => g.id === selectedGroupId)
      if (grp?.doc_ids?.length) {
        docIds = grp.doc_ids.slice(0, maxPapers)
      }
    } else if (activeScope === 'folder') {
      folderId = selectedFolderId || null
    }

    close()
    onStartBuild?.({
      scope,
      docIds,
      folderId,
      seedDocId,
      relationMode: activeScope === 'seed' ? seedRelationMode : 'all',
      existingDocIds: [...boardSet],
      expandBoardRelated,
      maxPapers,
      prompt,
      targetMode: isBoardEmpty ? 'append' : targetMode,
      paperDisplayMode,
      includeNotes,
      includeRelations,
      includeMatrix: includeMatrixAndSynthesis,
      includeSynthesis: includeMatrixAndSynthesis,
      includeExternalRecommendations,
      skeleton: writeMode === 'skeleton',
    })
  })

  document.body.appendChild(overlay)
  if (hasPapers) {
    if (activeScope === 'seed' && selectedSeedDocId && typeof fetchCandidates === 'function') {
      seedRelatedCache.set(selectedSeedDocId, { loading: true, items: [] })
    }
    renderScopePanel()
    if (typeof fetchCandidates === 'function') {
      Promise.resolve(fetchCandidates({
        existing_doc_ids: [...boardSet],
        seed_doc_id: activeScope === 'seed' ? selectedSeedDocId : null,
        max_papers: MAX_PAPERS_LIMIT,
        relation_mode: 'all',
      })).then(data => {
        candidatesState = { loading: false, data, error: null }
        if (activeScope === 'seed' && selectedSeedDocId && data?.seed_related?.seed_doc_id === selectedSeedDocId) {
          const items = Array.isArray(data.seed_related.related_papers) ? data.seed_related.related_papers : []
          const axisCounts = data.seed_related.axis_counts || null
          seedRelatedCache.set(selectedSeedDocId, { loading: false, items, axisCounts })
          syncSeedDefaultSelection(items)
        }
        if (overlay.isConnected) renderScopePanel()
      }).catch(err => {
        candidatesState = { loading: false, data: null, error: err }
        if (activeScope === 'seed' && selectedSeedDocId) {
          seedRelatedCache.set(selectedSeedDocId, { loading: false, items: [] })
        }
        if (overlay.isConnected) renderScopePanel()
      })
    } else {
      candidatesState = { loading: false, data: null, error: null }
      renderScopePanel()
    }
  }
}
