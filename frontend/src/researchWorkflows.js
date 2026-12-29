import {
  attachPdfToPendingImport,
  deletePendingImport,
  exportCitationsBatch,
  exportObsidianNote,
  exportObsidianVault,
  fetchDocumentCitation,
  fetchPendingImports,
  fetchRelatedReferencesExport,
  importByIdentifier,
  importCitationsFile,
  patchDocumentBibliography,
  retryPendingImportOa,
} from './bibliographyApi.js'
import {
  buildFallbackReferenceCitation,
  copyTextWithFeedback,
  extractCitekeyFromBibtex,
  extractCitekeysFromBibtex,
  formatCiteCommand,
  openBibliographyEditModal,
  triggerBlobDownload,
} from './citationCopy.js'
import { extractCitationTitle } from './citationSearch.js'
import { citationSource } from './referenceRanking.js'
import { errorMessage, getLocale, t } from './i18n.js'
import { icon } from './icons.js'

function citationLabels(ns) {
  if (ns === 'viewer') {
    return {
      copied: t('viewer:citation.copied'),
      copiedBibtex: t('viewer:citation.copiedBibtex'),
      copiedCite: (command) => t('viewer:citation.copiedCite', { command }),
      copyFailed: t('viewer:citation.copyFailed'),
      exported: (filename) => t('viewer:citation.exported', { filename }),
      exportFailed: t('viewer:citation.exportFailed'),
    }
  }
  return {
    copied: t('library:citation.copied'),
    copiedBibtex: t('library:citation.copiedBibtex'),
    copiedCite: (command) => t('library:citation.copiedCite', { command }),
    copyFailed: t('library:citation.copyFailed'),
    exported: (filename) => t('library:citation.exported', { filename }),
    exportFailed: t('library:citation.exportFailed'),
  }
}

export async function copyDocumentBibtex(doc, { showToast, button = null, ns = 'library' } = {}) {
  const docId = typeof doc === 'string' ? doc : doc?.id
  if (!docId) return false
  const labels = citationLabels(ns)
  try {
    const { text } = await fetchDocumentCitation(docId, 'bibtex')
    return await copyTextWithFeedback(text, {
      button,
      copiedLabel: labels.copied,
      onCopied: () => showToast?.(labels.copiedBibtex, 'success'),
      onError: () => showToast?.(labels.copyFailed, 'error'),
    })
  } catch (err) {
    showToast?.(err?.message || labels.copyFailed, 'error')
    return false
  }
}

export async function copyDocumentCite(doc, { showToast, button = null, ns = 'library' } = {}) {
  const docId = typeof doc === 'string' ? doc : doc?.id
  if (!docId) return false
  const labels = citationLabels(ns)
  try {
    let citekey = typeof doc === 'object' ? String(doc?.metadata?.bibliography?.citekey || '').trim() : ''
    if (!citekey) {
      const { text } = await fetchDocumentCitation(docId, 'bibtex')
      citekey = extractCitekeyFromBibtex(text)
    }
    const command = formatCiteCommand([citekey])
    if (!command) {
      showToast?.(labels.copyFailed, 'error')
      return false
    }
    return await copyTextWithFeedback(command, {
      button,
      copiedLabel: labels.copied,
      onCopied: () => showToast?.(labels.copiedCite(command), 'success'),
      onError: () => showToast?.(labels.copyFailed, 'error'),
    })
  } catch (err) {
    showToast?.(err?.message || labels.copyFailed, 'error')
    return false
  }
}

export async function downloadDocumentCitation(docId, format = 'bibtex', { showToast, ns = 'library' } = {}) {
  if (!docId) return false
  const labels = citationLabels(ns)
  try {
    const { text, filename, contentType } = await fetchDocumentCitation(docId, format)
    triggerBlobDownload(text, filename, contentType)
    showToast?.(labels.exported(filename), 'success')
    return true
  } catch (err) {
    showToast?.(err?.message || labels.exportFailed, 'error')
    return false
  }
}

export async function copyBulkCiteForDocs(docIds, docsById, { showToast, button = null } = {}) {
  const ids = Array.from(docIds || [])
  if (!ids.length) return false
  try {
    const cachedKeys = ids.map(id => String(docsById.get(id)?.metadata?.bibliography?.citekey || '').trim())
    const allPresent = cachedKeys.every(Boolean)
    const uniqueCount = new Set(cachedKeys.map(k => k.toLowerCase())).size
    let keys = cachedKeys
    if (!allPresent || uniqueCount !== cachedKeys.length) {
      const { text } = await exportCitationsBatch({ docIds: ids, scope: 'selected', format: 'bibtex' })
      keys = extractCitekeysFromBibtex(text)
    }
    const command = formatCiteCommand(keys)
    if (!command) {
      showToast?.(t('library:citation.copyFailed'), 'error')
      return false
    }
    return await copyTextWithFeedback(command, {
      button,
      copiedLabel: t('library:citation.copied'),
      onCopied: () => showToast?.(t('library:citation.copiedCite', { command }), 'success'),
      onError: () => showToast?.(t('library:citation.copyFailed'), 'error'),
    })
  } catch (err) {
    showToast?.(err?.message || t('library:citation.copyFailed'), 'error')
    return false
  }
}

export async function downloadBulkCitations(docIds, format = 'bibtex', { showToast } = {}) {
  const ids = Array.from(docIds || [])
  if (!ids.length) return false
  try {
    const { blob, filename, contentType } = await exportCitationsBatch({
      docIds: ids,
      scope: 'selected',
      format,
    })
    triggerBlobDownload(blob, filename, contentType)
    showToast?.(t('library:citation.exported', { filename }), 'success')
    return true
  } catch (err) {
    showToast?.(err?.message || t('library:citation.exportFailed'), 'error')
    return false
  }
}

async function resolveReferenceCitationEntry({ key, text, item, linkUrl }) {
  if (item?.library_doc_id) {
    try {
      const { text: bibtex } = await fetchDocumentCitation(item.library_doc_id, 'bibtex')
      const citekey = extractCitekeyFromBibtex(bibtex)
      if (bibtex && citekey) return { citekey, bibtex }
    } catch {
      // Fall back to deterministic client-side BibTeX from reference text.
    }
  }
  const title = extractCitationTitle(text) || text
  const { authors, year } = citationSource(text, title)
  return buildFallbackReferenceCitation({ key, text, title, authors, year, url: linkUrl || '' })
}

export async function copyReferencesCitation(refs, mode, { showToast, button = null } = {}) {
  if (!refs?.length) return false
  try {
    const resolved = await Promise.all(refs.map(resolveReferenceCitationEntry))
    if (mode === 'cite') {
      const command = formatCiteCommand(resolved.map(r => r.citekey))
      if (!command) {
        showToast?.(t('viewer:citation.copyFailed'), 'error')
        return false
      }
      return await copyTextWithFeedback(command, {
        button,
        copiedLabel: t('viewer:citation.copied'),
        onCopied: () => showToast?.(t('viewer:citation.copiedCite', { command }), 'success'),
        onError: () => showToast?.(t('viewer:citation.copyFailed'), 'error'),
      })
    }
    const bibtex = resolved.map(r => r.bibtex).filter(Boolean).join('\n\n')
    return await copyTextWithFeedback(bibtex, {
      button,
      copiedLabel: t('viewer:citation.copied'),
      onCopied: () => showToast?.(t('viewer:citation.copiedBibtex')),
      onError: () => showToast?.(t('viewer:citation.copyFailed'), 'error'),
    })
  } catch (err) {
    showToast?.(err?.message || t('viewer:citation.copyFailed'), 'error')
    return false
  }
}

export async function downloadRelatedReferencesBib(docId, { showToast, button = null } = {}) {
  if (!docId) return false
  if (button) button.disabled = true
  try {
    const { blob, filename, contentType } = await fetchRelatedReferencesExport(docId, 'bibtex')
    triggerBlobDownload(blob, filename, contentType)
    showToast?.(t('viewer:citation.exported', { filename }), 'success')
    return true
  } catch (err) {
    showToast?.(err?.message || t('viewer:citation.exportFailed'), 'error')
    return false
  } finally {
    if (button) button.disabled = false
  }
}

export function openDetailBibliographyEditor({ doc, bibliography, onSaved, showToast }) {
  return openBibliographyEditModal({
    doc,
    bibliography,
    t,
    saveBibliography: patchDocumentBibliography,
    onSaved,
    showToast,
  })
}

export function populateDetailQuickInfoBibliography(biblio, formatNum) {
  const citekeyEl = document.getElementById('lib-detail-qi-citekey')
  const authorsEl = document.getElementById('lib-detail-qi-authors')
  const yearEl = document.getElementById('lib-detail-qi-year')
  const venueEl = document.getElementById('lib-detail-qi-venue')
  const doiEl = document.getElementById('lib-detail-qi-doi')
  const arxivEl = document.getElementById('lib-detail-qi-arxiv')
  const citationsEl = document.getElementById('lib-detail-qi-citations')

  if (citekeyEl) {
    citekeyEl.replaceChildren()
    if (biblio?.citekey) {
      const code = document.createElement('code')
      code.className = 'lib-detail-citekey-pill'
      code.textContent = biblio.citekey
      citekeyEl.append(code)
      if (biblio.citekey_locked) {
        const lock = document.createElement('span')
        lock.className = 'lib-detail-citekey-lock'
        lock.title = t('library:bibliography.citekeyLocked')
        lock.innerHTML = icon('lock', 11, 'aria-hidden="true"')
        citekeyEl.append(lock)
      }
    } else {
      citekeyEl.textContent = '—'
    }
  }
  if (authorsEl) {
    const list = Array.isArray(biblio?.authors) ? biblio.authors.filter(Boolean) : []
    authorsEl.textContent = list.length ? list.join(', ') : '—'
  }
  if (yearEl) yearEl.textContent = biblio?.year != null ? String(biblio.year) : '—'
  if (venueEl) venueEl.textContent = biblio?.venue || biblio?.journal || biblio?.booktitle || '—'
  if (doiEl) doiEl.textContent = biblio?.doi || '—'
  if (arxivEl) arxivEl.textContent = biblio?.arxiv_id || '—'
  if (citationsEl) {
    citationsEl.textContent = biblio?.citation_count != null
      ? (typeof formatNum === 'function' ? formatNum(biblio.citation_count) : String(biblio.citation_count))
      : '—'
  }
}

/**
 * Controller for the DOI / arXiv / BibTeX / CSL-JSON / ZIP import modal and the Pending PDFs drawer.
 */
export function createResearchWorkflowsController({
  getActiveFolderId,
  getWorkspaceMode,
  getCurrentLibraryTab,
  setModalVisible,
  refreshLibrary,
  showToast,
}) {
  let pendingItems = []
  let pendingRequestToken = 0

  const badgeBtn = document.getElementById('lib-pending-pdfs-btn')
  const badgeCountEl = document.getElementById('lib-pending-pdfs-count')
  const obsidianToolbarBtn = document.getElementById('lib-obsidian-export-btn')
  const drawerOverlay = document.getElementById('pending-pdfs-overlay')
  const drawerEl = document.getElementById('pending-pdfs-drawer')
  const drawerCloseBtn = document.getElementById('pending-pdfs-close-btn')
  const drawerListEl = document.getElementById('pending-pdfs-list')
  const drawerCountEl = document.getElementById('pending-pdfs-drawer-count')

  const citationModal = document.getElementById('citation-import-modal')
  const citationCloseBtn = document.getElementById('citation-import-close')
  const tabIdentifierBtn = document.getElementById('citation-import-tab-identifier')
  const tabFileBtn = document.getElementById('citation-import-tab-file')
  const panelIdentifier = document.getElementById('citation-import-panel-identifier')
  const panelFile = document.getElementById('citation-import-panel-file')
  const identifierForm = document.getElementById('identifier-import-form')
  const identifierInput = document.getElementById('identifier-import-input')
  const identifierStatus = document.getElementById('identifier-import-status')
  const identifierSubmitBtn = document.getElementById('identifier-import-submit')
  const identifierCancelBtn = document.getElementById('identifier-import-cancel')
  const fileForm = document.getElementById('citations-file-import-form')
  const fileInput = document.getElementById('citations-file-input')
  const fileNameLabel = document.getElementById('citations-file-selected-name')
  const fetchOaCheckbox = document.getElementById('citations-fetch-oa-checkbox')
  const fileStatus = document.getElementById('citations-file-import-status')
  const fileSubmitBtn = document.getElementById('citations-file-import-submit')
  const fileCancelBtn = document.getElementById('citations-file-import-cancel')

  function updateBadgeVisibility() {
    const isTrash = getCurrentLibraryTab?.() === 'trash'
    const isGeneral = getWorkspaceMode?.() === 'general'
    if (obsidianToolbarBtn) {
      obsidianToolbarBtn.classList.toggle('hidden', isTrash || isGeneral)
    }
    if (!badgeBtn) return
    const count = pendingItems.length
    if (badgeCountEl) badgeCountEl.textContent = String(count)
    if (drawerCountEl) drawerCountEl.textContent = String(count)
    badgeBtn.classList.toggle('hidden', count === 0 || isTrash || isGeneral)
  }

  function renderPendingDrawerList() {
    if (!drawerListEl) return
    drawerListEl.replaceChildren()
    if (!pendingItems.length) {
      const empty = document.createElement('p')
      empty.className = 'pending-pdfs-empty'
      empty.textContent = t('library:pendingPdfs.empty')
      drawerListEl.append(empty)
      return
    }

    for (const item of pendingItems) {
      const bib = item.bibliography || {}
      const card = document.createElement('article')
      card.className = 'pending-pdf-card'
      card.dataset.pendingId = item.id

      const titleEl = document.createElement('h3')
      titleEl.className = 'pending-pdf-title'
      titleEl.textContent = item.title || bib.title || bib.citekey || t('library:pendingPdfs.untitled')

      const metaRow = document.createElement('div')
      metaRow.className = 'pending-pdf-meta'
      if (bib.citekey) {
        const keyCode = document.createElement('code')
        keyCode.className = 'pending-pdf-citekey'
        keyCode.textContent = bib.citekey
        metaRow.append(keyCode)
      }
      if (item.source) {
        const srcChip = document.createElement('span')
        srcChip.className = 'pending-pdf-chip'
        srcChip.textContent = String(item.source).toUpperCase()
        metaRow.append(srcChip)
      }
      if (bib.year) {
        const yearSpan = document.createElement('span')
        yearSpan.className = 'pending-pdf-meta-text'
        yearSpan.textContent = String(bib.year)
        metaRow.append(yearSpan)
      }
      if (bib.doi) {
        const doiSpan = document.createElement('span')
        doiSpan.className = 'pending-pdf-meta-text is-monospace'
        doiSpan.textContent = `DOI: ${bib.doi}`
        metaRow.append(doiSpan)
      } else if (bib.arxiv_id) {
        const arxivSpan = document.createElement('span')
        arxivSpan.className = 'pending-pdf-meta-text is-monospace'
        arxivSpan.textContent = `arXiv:${bib.arxiv_id}`
        metaRow.append(arxivSpan)
      }

      card.append(titleEl, metaRow)

      if (Array.isArray(bib.authors) && bib.authors.length) {
        const authorsP = document.createElement('p')
        authorsP.className = 'pending-pdf-authors'
        authorsP.textContent = bib.authors.join(', ')
        card.append(authorsP)
      }

      if (item.error_code || item.status === 'failed') {
        const errP = document.createElement('p')
        errP.className = 'pending-pdf-error'
        errP.textContent = item.error_code
          ? errorMessage({ code: item.error_code }, t('library:pendingPdfs.oaUnavailable'))
          : t('library:pendingPdfs.oaUnavailable')
        card.append(errP)
      }

      const actionsRow = document.createElement('div')
      actionsRow.className = 'pending-pdf-actions'

      const attachInput = document.createElement('input')
      attachInput.type = 'file'
      attachInput.accept = '.pdf,application/pdf'
      attachInput.hidden = true

      const attachBtn = document.createElement('button')
      attachBtn.type = 'button'
      attachBtn.className = 'btn btn-primary pending-pdf-attach-btn'
      attachBtn.innerHTML = icon('upload', 13, 'aria-hidden="true"')
      const attachLabel = document.createElement('span')
      attachLabel.textContent = t('library:pendingPdfs.attachPdf')
      attachBtn.append(attachLabel)
      attachBtn.addEventListener('click', () => attachInput.click())

      attachInput.addEventListener('change', async () => {
        const pdfFile = attachInput.files?.[0]
        attachInput.value = ''
        if (!pdfFile) return
        attachBtn.disabled = true
        try {
          const removedIndex = pendingItems.findIndex(p => p.id === item.id)
          await attachPdfToPendingImport(item.id, pdfFile)
          pendingItems = pendingItems.filter(p => p.id !== item.id)
          updateBadgeVisibility()
          renderPendingDrawerList()
          restorePendingDrawerFocus(removedIndex >= 0 ? removedIndex : 0)
          showToast?.(t('library:pendingPdfs.attachedSuccess'), 'success')
          await refreshLibrary?.()
        } catch (err) {
          showToast?.(err?.message || t('library:pendingPdfs.attachFailed'), 'error')
        } finally {
          attachBtn.disabled = false
        }
      })

      const retryBtn = document.createElement('button')
      retryBtn.type = 'button'
      retryBtn.className = 'btn btn-secondary pending-pdf-retry-oa-btn'
      retryBtn.innerHTML = icon('refreshCw', 13, 'aria-hidden="true"')
      const retryLabel = document.createElement('span')
      retryLabel.textContent = t('library:pendingPdfs.retryOa')
      retryBtn.append(retryLabel)
      retryBtn.addEventListener('click', async () => {
        retryBtn.disabled = true
        try {
          const removedIndex = pendingItems.findIndex(p => p.id === item.id)
          const result = await retryPendingImportOa(item.id)
          if (result.status === 'imported') {
            pendingItems = pendingItems.filter(p => p.id !== item.id)
            updateBadgeVisibility()
            renderPendingDrawerList()
            restorePendingDrawerFocus(removedIndex >= 0 ? removedIndex : 0)
            showToast?.(t('library:pendingPdfs.oaSuccess'), 'success')
            await refreshLibrary?.()
          } else {
            if (result.pending_import) {
              pendingItems = pendingItems.map(p => (p.id === item.id ? result.pending_import : p))
            } else {
              pendingItems = pendingItems.map(p => (p.id === item.id ? { ...p, status: 'failed', error_code: result.error_code || 'oa_pdf_not_found' } : p))
            }
            renderPendingDrawerList()
            restorePendingDrawerFocus(removedIndex >= 0 ? removedIndex : 0)
            showToast?.(errorMessage({ code: result.error_code || 'oa_pdf_not_found' }, t('library:pendingPdfs.oaUnavailable')), 'warning')
          }
        } catch (err) {
          showToast?.(err?.message || t('library:pendingPdfs.oaUnavailable'), 'error')
        } finally {
          retryBtn.disabled = false
        }
      })

      const deleteBtn = document.createElement('button')
      deleteBtn.type = 'button'
      deleteBtn.className = 'btn btn-secondary pending-pdf-delete-btn'
      deleteBtn.setAttribute('aria-label', t('library:pendingPdfs.remove'))
      deleteBtn.title = t('library:pendingPdfs.remove')
      deleteBtn.innerHTML = icon('trash2', 13, 'aria-hidden="true"')
      deleteBtn.addEventListener('click', async () => {
        deleteBtn.disabled = true
        try {
          const removedIndex = pendingItems.findIndex(p => p.id === item.id)
          await deletePendingImport(item.id)
          pendingItems = pendingItems.filter(p => p.id !== item.id)
          updateBadgeVisibility()
          renderPendingDrawerList()
          restorePendingDrawerFocus(removedIndex >= 0 ? removedIndex : 0)
          showToast?.(t('library:pendingPdfs.removed'), 'success')
        } catch (err) {
          showToast?.(err?.message || t('errors:unknown'), 'error')
          deleteBtn.disabled = false
        }
      })

      actionsRow.append(attachInput, attachBtn, retryBtn, deleteBtn)
      card.append(actionsRow)
      drawerListEl.append(card)
    }
  }

  function restorePendingDrawerFocus(removedIndex = 0) {
    if (!drawerEl?.classList.contains('open')) return
    if (drawerEl.contains(document.activeElement) && document.activeElement !== drawerEl) return
    const cards = Array.from(drawerListEl?.querySelectorAll('.pending-pdf-card') || [])
    if (cards.length > 0) {
      const targetIdx = Math.min(Math.max(0, removedIndex), cards.length - 1)
      const targetBtn = cards[targetIdx]?.querySelector('button:not([disabled])')
      if (targetBtn instanceof HTMLElement && isVisibleFocusable(targetBtn)) {
        targetBtn.focus()
        return
      }
    }
    if (isVisibleFocusable(drawerCloseBtn)) {
      drawerCloseBtn.focus()
    }
  }

  async function refreshPendingImports({ silent = true } = {}) {
    const token = ++pendingRequestToken
    try {
      const data = await fetchPendingImports()
      if (token !== pendingRequestToken) return pendingItems
      pendingItems = Array.isArray(data?.pending_imports) ? data.pending_imports : []
      updateBadgeVisibility()
      if (drawerEl?.classList.contains('open')) {
        renderPendingDrawerList()
        restorePendingDrawerFocus(0)
      }
      return pendingItems
    } catch (err) {
      if (token !== pendingRequestToken) return pendingItems
      pendingItems = []
      updateBadgeVisibility()
      if (!silent) showToast?.(err?.message || t('errors:unknown'), 'error')
      return pendingItems
    }
  }

  let pendingDrawerPrevFocus = null

  const isVisibleFocusable = el => (
    el instanceof HTMLElement
    && el.isConnected
    && !el.disabled
    && !el.hidden
    && !el.classList.contains('hidden')
    && el.offsetParent !== null
  )

  function openPendingDrawer() {
    if (!drawerEl) return
    pendingDrawerPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    drawerOverlay?.classList.add('open')
    drawerEl.inert = false
    drawerEl.classList.add('open')
    drawerEl.setAttribute('aria-hidden', 'false')
    renderPendingDrawerList()
    void refreshPendingImports({ silent: true })
    requestAnimationFrame(() => drawerCloseBtn?.focus())
  }

  function closePendingDrawer() {
    if (!drawerEl) return
    const fallbackTarget = [badgeBtn, pendingDrawerPrevFocus, document.getElementById('lib-upload-btn')]
      .find(el => el && !drawerEl.contains(el) && isVisibleFocusable(el))
    if (fallbackTarget) {
      fallbackTarget.focus()
    } else if (drawerEl.contains(document.activeElement)) {
      document.activeElement.blur?.()
    }
    drawerOverlay?.classList.remove('open')
    drawerEl.classList.remove('open')
    drawerEl.setAttribute('aria-hidden', 'true')
    drawerEl.inert = true
    pendingDrawerPrevFocus = null
  }

  badgeBtn?.addEventListener('click', openPendingDrawer)
  drawerOverlay?.addEventListener('click', closePendingDrawer)
  drawerCloseBtn?.addEventListener('click', closePendingDrawer)
  drawerEl?.addEventListener('keydown', event => {
    if (!drawerEl.classList.contains('open')) return
    if (event.key === 'Escape') {
      event.preventDefault()
      closePendingDrawer()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = [...drawerEl.querySelectorAll('button:not([disabled]), input:not([disabled]):not([hidden]), a[href], [tabindex]:not([tabindex="-1"])')]
      .filter(el => !el.hidden && !el.classList.contains('hidden') && el.offsetParent !== null)
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && (document.activeElement === first || !drawerEl.contains(document.activeElement))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (document.activeElement === last || !drawerEl.contains(document.activeElement))) {
      event.preventDefault()
      first.focus()
    }
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drawerEl?.classList.contains('open')) {
      event.preventDefault()
      closePendingDrawer()
    }
  })

  // ── Citation Import Modal (DOI / arXiv & BibTeX / CSL-JSON / ZIP) ──
  function setCitationImportTab(tab) {
    const isId = tab === 'identifier'
    tabIdentifierBtn?.classList.toggle('active', isId)
    tabIdentifierBtn?.setAttribute('aria-selected', String(isId))
    tabFileBtn?.classList.toggle('active', !isId)
    tabFileBtn?.setAttribute('aria-selected', String(!isId))
    panelIdentifier?.classList.toggle('hidden', !isId)
    panelFile?.classList.toggle('hidden', isId)
  }

  function setStatusMessage(el, text, kind = 'info') {
    if (!el) return
    el.replaceChildren()
    el.className = `citation-import-status is-${kind}`
    el.textContent = text
    el.classList.remove('hidden')
  }

  function clearImportStatuses() {
    if (identifierStatus) { identifierStatus.classList.add('hidden'); identifierStatus.textContent = '' }
    identifierInput?.removeAttribute('aria-invalid')
    if (fileStatus) { fileStatus.classList.add('hidden'); fileStatus.replaceChildren() }
  }

  function openCitationImportModal(initialTab = 'identifier') {
    if (!citationModal) return
    clearImportStatuses()
    setCitationImportTab(initialTab)
    const target = initialTab === 'identifier' ? identifierInput : fileInput
    setModalVisible?.(citationModal, true, target)
  }

  function closeCitationImportModal() {
    if (!citationModal) return
    setModalVisible?.(citationModal, false)
  }

  tabIdentifierBtn?.addEventListener('click', () => setCitationImportTab('identifier'))
  tabFileBtn?.addEventListener('click', () => setCitationImportTab('file'))
  citationCloseBtn?.addEventListener('click', closeCitationImportModal)
  identifierCancelBtn?.addEventListener('click', closeCitationImportModal)
  fileCancelBtn?.addEventListener('click', closeCitationImportModal)
  citationModal?.addEventListener('click', event => {
    if (event.target === citationModal) closeCitationImportModal()
  })
  citationModal?.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCitationImportModal(); return }
    if (event.key !== 'Tab') return
    event.stopPropagation()
    const focusable = [...citationModal.querySelectorAll('button:not([disabled]), input:not([disabled]):not([hidden])')]
      .filter(el => el.offsetParent !== null)
    if (!focusable.length) { event.preventDefault(); return }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  })

  identifierInput?.addEventListener('input', () => {
    identifierInput.removeAttribute('aria-invalid')
  })

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0]
    if (fileNameLabel) {
      fileNameLabel.textContent = file
        ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`
        : t('library:citationImport.noFileSelected')
    }
    if (fileSubmitBtn) fileSubmitBtn.disabled = !file
  })

  identifierForm?.addEventListener('submit', async event => {
    event.preventDefault()
    const raw = identifierInput?.value.trim() || ''
    if (!raw) return
    identifierInput?.removeAttribute('aria-invalid')
    if (identifierSubmitBtn) identifierSubmitBtn.disabled = true
    setStatusMessage(identifierStatus, t('library:citationImport.resolving'), 'loading')
    try {
      const result = await importByIdentifier({
        identifier: raw,
        folderId: getActiveFolderId?.() || null,
        documentMode: 'research',
      })
      if (result.status === 'imported') {
        identifierInput.value = ''
        closeCitationImportModal()
        showToast?.(t('library:citationImport.importedSuccess', {
          title: result.bibliography?.title || result.bibliography?.citekey || raw,
        }), 'success')
        await refreshLibrary?.()
      } else if (result.status === 'duplicate') {
        setStatusMessage(identifierStatus, t('library:citationImport.duplicateNotice'), 'warning')
        showToast?.(t('library:citationImport.duplicateNotice'), 'warning')
      } else if (result.status === 'pending_pdf') {
        identifierInput.value = ''
        closeCitationImportModal()
        await refreshPendingImports({ silent: true })
        showToast?.(t('library:citationImport.queuedPending'), 'info')
      }
    } catch (err) {
      setStatusMessage(identifierStatus, err?.message || t('errors:unknown'), 'error')
      identifierInput?.setAttribute('aria-invalid', 'true')
      identifierStatus?.focus()
    } finally {
      if (identifierSubmitBtn) identifierSubmitBtn.disabled = false
    }
  })

  fileForm?.addEventListener('submit', async event => {
    event.preventDefault()
    const file = fileInput?.files?.[0]
    if (!file) return
    if (fileSubmitBtn) fileSubmitBtn.disabled = true
    setStatusMessage(fileStatus, t('library:citationImport.importingFile'), 'loading')
    try {
      const summary = await importCitationsFile(file, {
        folderId: getActiveFolderId?.() || null,
        fetchOaPdfs: Boolean(fetchOaCheckbox?.checked),
      })
      const importedCount = summary.imported?.length || 0
      const enrichedCount = summary.enriched?.length || 0
      const pendingCount = summary.pending_pdfs?.length || 0
      const skippedCount = summary.skipped?.length || 0
      const errorCount = summary.errors?.length || 0

      if (fileStatus) {
        fileStatus.replaceChildren()
        fileStatus.className = 'citation-import-status is-success'
        const summaryText = document.createElement('p')
        summaryText.className = 'citation-import-summary-line'
        summaryText.textContent = t('library:citationImport.batchSummary', {
          imported: importedCount,
          enriched: enrichedCount,
          pending: pendingCount,
          skipped: skippedCount,
        })
        fileStatus.append(summaryText)
        if (errorCount > 0) {
          const errLine = document.createElement('p')
          errLine.className = 'citation-import-summary-errors'
          errLine.textContent = t('library:citationImport.batchErrors', { count: errorCount })
          fileStatus.append(errLine)
        }
        if (pendingCount > 0) {
          const openPendingBtn = document.createElement('button')
          openPendingBtn.type = 'button'
          openPendingBtn.className = 'btn btn-secondary citation-import-open-pending-btn'
          openPendingBtn.textContent = t('library:pendingPdfs.openDrawer')
          openPendingBtn.addEventListener('click', () => {
            closeCitationImportModal()
            openPendingDrawer()
          })
          fileStatus.append(openPendingBtn)
        }
        fileStatus.classList.remove('hidden')
      }

      if (fileInput) fileInput.value = ''
      if (fileNameLabel) fileNameLabel.textContent = t('library:citationImport.noFileSelected')
      await Promise.all([refreshLibrary?.(), refreshPendingImports({ silent: true })])
      showToast?.(t('library:citationImport.batchComplete'), 'success')
    } catch (err) {
      setStatusMessage(fileStatus, err?.message || t('errors:unknown'), 'error')
      fileStatus?.focus()
    } finally {
      if (fileSubmitBtn) fileSubmitBtn.disabled = !(fileInput?.files?.length)
    }
  })

  // ── Obsidian Single (.md) & Vault (.zip) Export Modal ──
  const obsidianModal = document.getElementById('obsidian-export-modal')
  const obsidianCloseBtn = document.getElementById('obsidian-export-close')
  const obsidianCancelBtn = document.getElementById('obsidian-export-cancel')
  const obsidianTitleEl = document.getElementById('obsidian-export-title')
  const obsidianHintEl = document.getElementById('obsidian-export-hint')
  const obsidianTargetEl = document.getElementById('obsidian-export-target')
  const obsidianForm = document.getElementById('obsidian-export-form')
  const obsidianScopeFieldset = document.getElementById('obsidian-export-scope-group')
  const obsidianScopeSelectedWrap = document.getElementById('obsidian-scope-selected-wrap')
  const obsidianScopeSelectedInput = document.getElementById('obsidian-scope-selected')
  const obsidianScopeSelectedLabel = document.getElementById('obsidian-scope-selected-label')
  const obsidianScopeFolderWrap = document.getElementById('obsidian-scope-folder-wrap')
  const obsidianScopeFolderInput = document.getElementById('obsidian-scope-folder')
  const obsidianScopeFolderLabel = document.getElementById('obsidian-scope-folder-label')
  const obsidianScopeResearchInput = document.getElementById('obsidian-scope-research')
  const obsidianScopeAllInput = document.getElementById('obsidian-scope-all')
  const obsidianPreserveFoldersWrap = document.getElementById('obsidian-preserve-folders-wrap')
  const obsidianPreserveFoldersInput = document.getElementById('obsidian-preserve-folders')
  const obsidianIncludeBibtexWrap = document.getElementById('obsidian-include-bibtex-wrap')
  const obsidianIncludeBibtexInput = document.getElementById('obsidian-include-bibtex')
  const obsidianIncludeTranslationInput = document.getElementById('obsidian-include-translation')
  const obsidianStatusEl = document.getElementById('obsidian-export-status')
  const obsidianSubmitBtn = document.getElementById('obsidian-export-submit')

  let obsidianSessionToken = 0
  let obsidianInFlightToken = null
  let obsidianCtx = {
    mode: 'vault',
    docId: null,
    docTitle: '',
    selectedDocIds: [],
    folderId: null,
    folderName: '',
  }

  function clearObsidianStatus() {
    if (!obsidianStatusEl) return
    obsidianStatusEl.classList.add('hidden')
    obsidianStatusEl.textContent = ''
    obsidianStatusEl.className = 'citation-import-status hidden'
  }

  function openObsidianExportModal({
    mode = 'vault',
    docId = null,
    docTitle = '',
    selectedDocIds = [],
    folderId = null,
    folderName = '',
    scope = null,
  } = {}) {
    if (!obsidianModal) return
    obsidianSessionToken += 1
    obsidianInFlightToken = null
    const selectedIds = Array.from(selectedDocIds || []).filter(Boolean)
    const isSingle = mode === 'single' && Boolean(docId)
    obsidianCtx = {
      mode: isSingle ? 'single' : 'vault',
      docId: isSingle ? docId : null,
      docTitle: String(docTitle || '').trim(),
      selectedDocIds: selectedIds,
      folderId: folderId || null,
      folderName: String(folderName || '').trim(),
    }

    clearObsidianStatus()
    if (obsidianTitleEl) {
      obsidianTitleEl.textContent = isSingle
        ? t('library:obsidian.singleTitle')
        : t('library:obsidian.vaultTitle')
    }
    if (obsidianHintEl) {
      obsidianHintEl.textContent = isSingle
        ? t('library:obsidian.singleHint')
        : t('library:obsidian.vaultHint')
    }
    if (obsidianTargetEl) {
      obsidianTargetEl.textContent = obsidianCtx.docTitle
      obsidianTargetEl.classList.toggle('hidden', !isSingle || !obsidianCtx.docTitle)
    }

    if (obsidianScopeFieldset) obsidianScopeFieldset.classList.toggle('hidden', isSingle)
    if (obsidianPreserveFoldersWrap) obsidianPreserveFoldersWrap.classList.toggle('hidden', isSingle)
    if (obsidianIncludeBibtexWrap) obsidianIncludeBibtexWrap.classList.toggle('hidden', isSingle)
    if (obsidianPreserveFoldersInput) {
      obsidianPreserveFoldersInput.disabled = isSingle
      obsidianPreserveFoldersInput.checked = true
    }
    if (obsidianIncludeBibtexInput) {
      obsidianIncludeBibtexInput.disabled = isSingle
      obsidianIncludeBibtexInput.checked = true
    }
    if (obsidianIncludeTranslationInput) {
      obsidianIncludeTranslationInput.checked = false
    }

    if (!isSingle) {
      const hasSelected = selectedIds.length > 0
      const hasFolder = Boolean(obsidianCtx.folderId)
      if (obsidianScopeSelectedWrap) obsidianScopeSelectedWrap.classList.toggle('hidden', !hasSelected)
      if (obsidianScopeSelectedInput) obsidianScopeSelectedInput.disabled = !hasSelected
      if (obsidianScopeSelectedLabel) {
        obsidianScopeSelectedLabel.textContent = t('library:obsidian.scopeSelected', { count: selectedIds.length })
      }

      if (obsidianScopeFolderWrap) obsidianScopeFolderWrap.classList.toggle('hidden', !hasFolder)
      if (obsidianScopeFolderInput) obsidianScopeFolderInput.disabled = !hasFolder
      if (obsidianScopeFolderLabel) {
        obsidianScopeFolderLabel.textContent = t('library:obsidian.scopeFolder', { name: obsidianCtx.folderName || '' })
      }

      const defaultScope = (scope === 'selected' && hasSelected)
        ? 'selected'
        : (scope === 'folder' && hasFolder)
          ? 'folder'
          : scope === 'all'
            ? 'all'
            : hasSelected
              ? 'selected'
              : hasFolder
                ? 'folder'
                : 'research'

      if (obsidianScopeSelectedInput) obsidianScopeSelectedInput.checked = defaultScope === 'selected'
      if (obsidianScopeFolderInput) obsidianScopeFolderInput.checked = defaultScope === 'folder'
      if (obsidianScopeResearchInput) obsidianScopeResearchInput.checked = defaultScope === 'research'
      if (obsidianScopeAllInput) obsidianScopeAllInput.checked = defaultScope === 'all'
    }

    if (obsidianSubmitBtn) {
      obsidianSubmitBtn.disabled = false
      obsidianSubmitBtn.textContent = isSingle
        ? t('library:obsidian.exportSingleBtn')
        : t('library:obsidian.exportVaultBtn')
    }

    const firstFocus = isSingle
      ? obsidianIncludeTranslationInput
      : (obsidianScopeSelectedInput?.checked
        ? obsidianScopeSelectedInput
        : obsidianScopeFolderInput?.checked
          ? obsidianScopeFolderInput
          : obsidianScopeResearchInput)
    setModalVisible?.(obsidianModal, true, firstFocus || obsidianSubmitBtn)
  }

  function closeObsidianExportModal() {
    if (!obsidianModal) return
    obsidianSessionToken += 1
    obsidianInFlightToken = null
    setModalVisible?.(obsidianModal, false)
  }

  obsidianCloseBtn?.addEventListener('click', closeObsidianExportModal)
  obsidianCancelBtn?.addEventListener('click', closeObsidianExportModal)
  obsidianModal?.addEventListener('click', event => {
    if (event.target === obsidianModal) closeObsidianExportModal()
  })
  obsidianModal?.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeObsidianExportModal(); return }
    if (event.key !== 'Tab') return
    event.stopPropagation()
    const focusable = [...obsidianModal.querySelectorAll('button:not([disabled]), input:not([disabled]):not([hidden])')]
      .filter(el => !el.hidden && !el.classList.contains('hidden') && el.offsetParent !== null && !(el.type === 'radio' && !el.checked))
    if (!focusable.length) { event.preventDefault(); return }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  })

  obsidianForm?.addEventListener('submit', async event => {
    event.preventDefault()
    const sessionToken = obsidianSessionToken
    if (obsidianInFlightToken === sessionToken) return
    obsidianInFlightToken = sessionToken
    if (obsidianSubmitBtn) obsidianSubmitBtn.disabled = true
    setStatusMessage(obsidianStatusEl, t('library:obsidian.exporting'), 'loading')
    try {
      const uiLocale = getLocale()
      const includeTranslation = Boolean(obsidianIncludeTranslationInput?.checked)
      if (obsidianCtx.mode === 'single' && obsidianCtx.docId) {
        const { blob, filename } = await exportObsidianNote(obsidianCtx.docId, {
          includeTranslation,
          uiLocale,
        })
        triggerBlobDownload(blob, filename, 'text/markdown;charset=utf-8')
        if (sessionToken === obsidianSessionToken) closeObsidianExportModal()
        showToast?.(t('library:obsidian.exported', { filename }), 'success')
      } else {
        const selectedScopeEl = obsidianForm.querySelector('input[name="obsidian-export-scope"]:checked')
        const chosenScope = selectedScopeEl?.value || 'research'
        const payload = {
          scope: chosenScope,
          preserveFolders: Boolean(obsidianPreserveFoldersInput?.checked),
          includeBibtex: Boolean(obsidianIncludeBibtexInput?.checked),
          includeTranslation,
          uiLocale,
        }
        if (chosenScope === 'selected') {
          payload.docIds = obsidianCtx.selectedDocIds
        } else if (chosenScope === 'folder') {
          payload.folderId = obsidianCtx.folderId
        }
        const { blob, filename } = await exportObsidianVault(payload)
        triggerBlobDownload(blob, filename, 'application/zip')
        if (sessionToken === obsidianSessionToken) closeObsidianExportModal()
        showToast?.(t('library:obsidian.exported', { filename }), 'success')
      }
    } catch (err) {
      if (sessionToken === obsidianSessionToken) {
        setStatusMessage(obsidianStatusEl, err?.message || t('library:obsidian.exportFailed'), 'error')
        obsidianStatusEl?.focus()
      }
    } finally {
      if (obsidianInFlightToken === sessionToken) obsidianInFlightToken = null
      if (sessionToken === obsidianSessionToken && obsidianSubmitBtn) {
        obsidianSubmitBtn.disabled = false
      }
    }
  })

  return {
    openCitationImportModal,
    closeCitationImportModal,
    openObsidianExportModal,
    closeObsidianExportModal,
    refreshPendingImports,
    openPendingDrawer,
    closePendingDrawer,
    updateBadgeVisibility,
  }
}
