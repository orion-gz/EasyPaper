import { parseApiError, t } from './i18n.js'
import { invalidateLibraryGetCache } from './library.js'
import { extractDownloadFilename } from './citationCopy.js'

const API_BASE = '/api'

async function throwApiError(res, fallback = '') {
  const payload = await res.json().catch(() => null)
  const err = parseApiError(payload, fallback || t('errors:unknown'))
  err.status = res.status
  err.code = payload?.detail?.code || payload?.code || null
  throw err
}

function defaultExtensionForFormat(format) {
  const normalized = String(format || 'bibtex').toLowerCase()
  if (normalized === 'ris') return '.ris'
  if (normalized === 'csl-json' || normalized === 'csl') return '.json'
  return '.bib'
}

export async function fetchDocumentCitation(docId, format = 'bibtex') {
  const params = new URLSearchParams({ format })
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/citation?${params}`, { cache: 'no-store' })
  if (!res.ok) await throwApiError(res)
  const text = await res.text()
  const fallback = `citation${defaultExtensionForFormat(format)}`
  const filename = extractDownloadFilename(res.headers?.get?.('content-disposition'), fallback)
  return { text, filename, contentType: res.headers?.get?.('content-type') || 'text/plain; charset=utf-8' }
}

export async function exportCitationsBatch({ docIds = null, folderId = null, scope = null, format = 'bibtex' } = {}) {
  const body = { format }
  if (docIds != null) body.doc_ids = docIds
  if (folderId != null) body.folder_id = folderId
  if (scope != null) body.scope = scope
  const res = await fetch(`${API_BASE}/library/export-citations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await throwApiError(res)
  const text = await res.text()
  const contentType = res.headers?.get?.('content-type') || 'text/plain; charset=utf-8'
  const fallback = `easypaper-citations${defaultExtensionForFormat(format)}`
  const filename = extractDownloadFilename(res.headers?.get?.('content-disposition'), fallback)
  const blob = new Blob([text], { type: contentType })
  return { blob, text, filename, contentType }
}

export async function fetchRelatedReferencesExport(docId, format = 'bibtex') {
  const params = new URLSearchParams({ format })
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/related-references/export?${params}`, {
    cache: 'no-store',
  })
  if (!res.ok) await throwApiError(res)
  const text = await res.text()
  const contentType = res.headers?.get?.('content-type') || 'application/x-bibtex; charset=utf-8'
  const fallback = `references${defaultExtensionForFormat(format)}`
  const filename = extractDownloadFilename(res.headers?.get?.('content-disposition'), fallback)
  const blob = new Blob([text], { type: contentType })
  return { blob, text, filename, contentType }
}

export async function patchDocumentBibliography(docId, payload) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/bibliography`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) await throwApiError(res)
  invalidateLibraryGetCache()
  return res.json()
}

export async function putDocumentUserTags(docId, tags) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/user-tags`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tags }),
  })
  if (!res.ok) await throwApiError(res)
  invalidateLibraryGetCache()
  return res.json()
}

export async function putDocumentExternalNotes(docId, notes, known) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/external-notes`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ notes, known }),
  })
  if (!res.ok) await throwApiError(res)
  invalidateLibraryGetCache()
  return res.json()
}

export async function importByIdentifier({ identifier, folderId = null, documentMode = 'research' }) {
  const res = await fetch(`${API_BASE}/library/import-identifier`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier,
      folder_id: folderId || null,
      document_mode: documentMode || 'research',
    }),
  })
  if (!res.ok) await throwApiError(res)
  invalidateLibraryGetCache()
  return res.json()
}

export async function importCitationsFile(file, { folderId = null, fetchOaPdfs = false } = {}) {
  const formData = new FormData()
  formData.append('file', file)
  if (folderId) formData.append('folder_id', folderId)
  formData.append('fetch_oa_pdfs', fetchOaPdfs ? 'true' : 'false')
  const res = await fetch(`${API_BASE}/library/import-citations`, {
    method: 'POST',
    body: formData,
  })
  if (!res.ok) await throwApiError(res)
  invalidateLibraryGetCache()
  return res.json()
}

export async function fetchPendingImports(status = null) {
  const query = status ? `?${new URLSearchParams({ status })}` : ''
  const res = await fetch(`${API_BASE}/library/pending-imports${query}`, { cache: 'no-store' })
  if (!res.ok) await throwApiError(res)
  return res.json()
}

export async function attachPdfToPendingImport(pendingId, file) {
  const formData = new FormData()
  formData.append('file', file)
  const res = await fetch(`${API_BASE}/library/pending-imports/${encodeURIComponent(pendingId)}/attach-pdf`, {
    method: 'POST',
    body: formData,
  })
  if (!res.ok) await throwApiError(res)
  invalidateLibraryGetCache()
  return res.json()
}

export async function retryPendingImportOa(pendingId) {
  const res = await fetch(`${API_BASE}/library/pending-imports/${encodeURIComponent(pendingId)}/fetch-oa`, {
    method: 'POST',
  })
  if (!res.ok) await throwApiError(res)
  invalidateLibraryGetCache()
  return res.json()
}

export async function deletePendingImport(pendingId) {
  const res = await fetch(`${API_BASE}/library/pending-imports/${encodeURIComponent(pendingId)}`, {
    method: 'DELETE',
  })
  if (!res.ok) await throwApiError(res)
  return res.json()
}

export async function exportObsidianNote(docId, { includeTranslation = false, uiLocale = null } = {}) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/export-obsidian`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      include_translation: Boolean(includeTranslation),
      ...(uiLocale ? { ui_locale: uiLocale } : {}),
    }),
  })
  if (!res.ok) await throwApiError(res)
  const blob = await res.blob()
  const filename = extractDownloadFilename(res.headers?.get?.('content-disposition'), 'note.md')
  return { blob, filename }
}

export async function exportObsidianVault({
  docIds = null,
  folderId = null,
  scope = null,
  preserveFolders = true,
  includeBibtex = true,
  includeTranslation = false,
  uiLocale = null,
} = {}) {
  const body = {
    preserve_folders: Boolean(preserveFolders),
    include_bibtex: Boolean(includeBibtex),
    include_translation: Boolean(includeTranslation),
  }
  if (docIds != null) body.doc_ids = docIds
  if (folderId != null) body.folder_id = folderId
  if (scope != null) body.scope = scope
  if (uiLocale) body.ui_locale = uiLocale
  const res = await fetch(`${API_BASE}/library/export-obsidian`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) await throwApiError(res)
  const blob = await res.blob()
  const filename = extractDownloadFilename(res.headers?.get?.('content-disposition'), 'easypaper-obsidian-vault.zip')
  return { blob, filename }
}
