import DOMPurify from 'dompurify'
import { icon } from './icons.js'
import { formatMarkdownLatexHtml } from './textFormat.js'

export const VALID_EXTERNAL_NOTE_SOURCES = ['zotero', 'bibtex', 'manual']
const VALID_SOURCE_SET = new Set(VALID_EXTERNAL_NOTE_SOURCES)
const MAX_NOTE_TITLE_LENGTH = 300

export const MEMO_ACCENT_COLORS = {
  yellow: '#eab308',
  green: '#10b981',
  blue: '#3b82f6',
  red: '#f43f5e',
}

function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function generateLocalNoteId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `note_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`
  }
  return `note_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function normalizeSource(raw) {
  const value = String(raw || 'manual').trim().toLowerCase()
  return VALID_SOURCE_SET.has(value) ? value : 'manual'
}

export function normalizeExternalNotesList(rawNotes) {
  if (!Array.isArray(rawNotes)) return []
  const seenIds = new Set()
  const result = []
  for (const raw of rawNotes) {
    if (!raw || typeof raw !== 'object') continue
    const title = String(raw.title ?? '').trim().slice(0, MAX_NOTE_TITLE_LENGTH)
    const rawContent = raw.content_md !== undefined && raw.content_md !== null ? raw.content_md : raw.content
    const contentMd = String(rawContent ?? '').trim()
    if (!title && !contentMd) continue

    const rawId = String(raw.id ?? '').trim()
    const id = rawId || generateLocalNoteId()
    if (seenIds.has(id)) continue
    seenIds.add(id)

    const zoteroKey = raw.zotero_key !== undefined && raw.zotero_key !== null
      ? (String(raw.zotero_key).trim() || null)
      : null
    const updatedAt = typeof raw.updated_at === 'string' && raw.updated_at.trim()
      ? raw.updated_at.trim()
      : ''

    result.push({
      id,
      source: normalizeSource(raw.source),
      title,
      content_md: contentMd,
      zotero_key: zoteroKey,
      updated_at: updatedAt,
    })
  }
  return result
}

export function serializeExternalNotesPayload(notes) {
  return normalizeExternalNotesList(notes).map(note => ({
    id: note.id,
    source: note.source,
    title: note.title,
    content_md: note.content_md,
    zotero_key: note.zotero_key,
    updated_at: note.updated_at || new Date().toISOString(),
  }))
}

export function upsertExternalNote(existingNotes, draft, { now = new Date().toISOString() } = {}) {
  const list = normalizeExternalNotesList(existingNotes)
  const title = String(draft?.title ?? '').trim().slice(0, MAX_NOTE_TITLE_LENGTH)
  const contentMd = String(draft?.content_md ?? '').trim()
  if (!title && !contentMd) {
    return list
  }

  const draftId = String(draft?.id ?? '').trim()
  if (draftId) {
    const idx = list.findIndex(item => item.id === draftId)
    if (idx !== -1) {
      const prev = list[idx]
      const updated = {
        ...prev,
        title,
        content_md: contentMd,
        updated_at: now,
      }
      return [...list.slice(0, idx), updated, ...list.slice(idx + 1)]
    }
  }

  const created = {
    id: draftId || generateLocalNoteId(),
    source: normalizeSource(draft?.source || 'manual'),
    title,
    content_md: contentMd,
    zotero_key: draft?.zotero_key !== undefined && draft?.zotero_key !== null
      ? (String(draft.zotero_key).trim() || null)
      : null,
    updated_at: now,
  }
  return [...list, created]
}

export function removeExternalNote(existingNotes, noteId) {
  const targetId = String(noteId ?? '').trim()
  const list = normalizeExternalNotesList(existingNotes)
  if (!targetId) return list
  return list.filter(note => note.id !== targetId)
}

export function memoTimestamp(memo) {
  const stored = memo && (memo.createdAt || memo.created_at)
  if (stored) {
    const d = new Date(stored)
    if (!Number.isNaN(d.getTime())) return d
  }
  const m = /^memo_(\d+)/.exec(String((memo && memo.id) || ''))
  if (!m) return null
  const d = new Date(Number(m[1]))
  return Number.isNaN(d.getTime()) ? null : d
}

export function annotationTimestamp(annotation) {
  const stored = annotation && (annotation.createdAt || annotation.created_at)
  if (!stored) return null
  const d = new Date(stored)
  return Number.isNaN(d.getTime()) ? null : d
}

function parseStrictPageNumber(pageKey) {
  const match = /^page_(\d+)$/.exec(String(pageKey || ''))
  if (!match) return null
  const num = Number.parseInt(match[1], 10)
  return Number.isInteger(num) && num >= 1 ? num : null
}

/**
 * Aggregate page-anchored annotations/memos (`page_<N>` numeric keys only) AND
 * document-level `doc.metadata.external_notes` strictly independently.
 */
export function buildPaperNotesSummary({ doc, annotationsByPage = {}, memosByPage = {} }) {
  const docId = doc?.id || ''
  const memoItems = []
  const highlightItems = []
  const underlineItems = []
  let storageOrder = 0

  if (memosByPage && typeof memosByPage === 'object') {
    for (const pageKey of Object.keys(memosByPage)) {
      const pageNum = parseStrictPageNumber(pageKey)
      if (pageNum === null) continue
      const list = Array.isArray(memosByPage[pageKey]) ? memosByPage[pageKey] : []
      for (const memo of list) {
        const ts = memoTimestamp(memo)
        const text = (memo?.content && String(memo.content).trim()) || memo?.sentenceText || '(내용 없음)'
        const color = MEMO_ACCENT_COLORS[memo?.color] || null
        memoItems.push({
          kind: 'memo',
          docId,
          page: pageNum,
          ts,
          text,
          color,
          memoId: memo?.id || null,
          storageOrder: storageOrder++,
        })
      }
    }
  }

  if (annotationsByPage && typeof annotationsByPage === 'object') {
    for (const pageKey of Object.keys(annotationsByPage)) {
      const pageNum = parseStrictPageNumber(pageKey)
      if (pageNum === null) continue
      const list = Array.isArray(annotationsByPage[pageKey]) ? annotationsByPage[pageKey] : []
      for (const ann of list) {
        const item = {
          kind: ann?.type,
          docId,
          page: pageNum,
          ts: annotationTimestamp(ann),
          text: ann?.text || '(내용 없음)',
          color: ann?.color || null,
          startOffset: ann?.startOffset,
          endOffset: ann?.endOffset,
          storageOrder: storageOrder++,
        }
        if (ann?.type === 'highlight') highlightItems.push(item)
        else if (ann?.type === 'underline') underlineItems.push(item)
      }
    }
  }

  const allItems = [...memoItems, ...highlightItems, ...underlineItems]
  const externalNotes = normalizeExternalNotesList(doc?.metadata?.external_notes)
  const counts = {
    memo: memoItems.length,
    highlight: highlightItems.length,
    underline: underlineItems.length,
    externalNotes: externalNotes.length,
  }

  return {
    counts,
    items: {
      memo: memoItems,
      highlight: highlightItems,
      underline: underlineItems,
      all: allItems,
    },
    externalNotes,
    hasAnyNotes: allItems.length + externalNotes.length > 0,
  }
}

function sourceLabel(source, t) {
  if (source === 'zotero') return t('dashboard:notesDocumentNotesSourceZotero')
  if (source === 'bibtex') return t('dashboard:notesDocumentNotesSourceBibtex')
  return t('dashboard:notesDocumentNotesSourceManual')
}

function formatNoteTimestamp(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function renderSafeNoteMarkdown(contentMd) {
  const hasDomPurify = typeof DOMPurify?.sanitize === 'function'
  if (hasDomPurify) {
    return formatMarkdownLatexHtml(contentMd)
  }
  const fallbackSanitize = (rawHtml) => {
    const stripped = String(rawHtml || '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<\/?(?!p\b|br\b|strong\b|em\b|code\b|pre\b|ul\b|ol\b|li\b|blockquote\b|h[1-6]\b|hr\b)[a-z][a-z0-9-]*(?:\s+[^>]*)?>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    return stripped
  }
  return formatMarkdownLatexHtml(contentMd, { sanitize: fallbackSanitize })
}

function renderNoteFormHtml({ noteId = '', title = '', contentMd = '', saving = false, errorText = '', t }) {
  const disabledAttr = saving ? ' disabled' : ''
  const errorHtml = errorText
    ? `<p class="notes-doc-note-error" role="alert">${escapeHtml(errorText)}</p>`
    : ''
  return `
    <form class="notes-doc-note-form" data-editing-note-id="${escapeHtml(noteId)}">
      <div class="notes-doc-note-field">
        <label for="notes-doc-note-title-input">${escapeHtml(t('dashboard:notesDocumentNotesTitleLabel'))}</label>
        <input
          id="notes-doc-note-title-input"
          type="text"
          name="title"
          class="notes-doc-note-title-input"
          maxlength="${MAX_NOTE_TITLE_LENGTH}"
          value="${escapeHtml(title)}"
          placeholder="${escapeHtml(t('dashboard:notesDocumentNotesTitlePlaceholder'))}"${disabledAttr}
        />
      </div>
      <div class="notes-doc-note-field">
        <label for="notes-doc-note-content-input">${escapeHtml(t('dashboard:notesDocumentNotesContentLabel'))}</label>
        <textarea
          id="notes-doc-note-content-input"
          name="content_md"
          class="notes-doc-note-content-input"
          rows="6"
          placeholder="${escapeHtml(t('dashboard:notesDocumentNotesContentPlaceholder'))}"${disabledAttr}
        >${escapeHtml(contentMd)}</textarea>
      </div>
      ${errorHtml}
      <div class="notes-doc-note-form-actions">
        <button type="button" class="btn btn-secondary notes-doc-note-cancel-btn"${disabledAttr}>${escapeHtml(t('dashboard:notesDocumentNotesCancel'))}</button>
        <button type="submit" class="btn btn-primary notes-doc-note-save-btn"${disabledAttr}>${escapeHtml(t('dashboard:notesDocumentNotesSave'))}</button>
      </div>
    </form>
  `
}

export function renderDocumentNotesHtml({
  notes = [],
  editingId = null,
  isAdding = false,
  draft = null,
  saving = false,
  errorText = '',
  t,
}) {
  const normalized = normalizeExternalNotesList(notes)
  const addDisabled = isAdding || saving ? ' disabled' : ''

  const addFormHtml = isAdding
    ? `<div class="notes-doc-note-editor-card">${renderNoteFormHtml({
      noteId: '',
      title: draft?.title ?? '',
      contentMd: draft?.content_md ?? '',
      saving,
      errorText,
      t,
    })}</div>`
    : ''

  let bodyHtml = ''
  if (normalized.length === 0 && !isAdding) {
    bodyHtml = `
      <div class="notes-empty notes-doc-notes-empty">
        ${icon('stickyNote', 24, 'aria-hidden="true"')}
        <p>${escapeHtml(t('dashboard:notesDocumentNotesEmpty'))}</p>
      </div>
    `
  } else {
    const cardsHtml = normalized.map(note => {
      const isEditing = editingId === note.id
      const srcBadge = sourceLabel(note.source, t)
      const ts = formatNoteTimestamp(note.updated_at)
      const heading = note.title || t('dashboard:notesDocumentNotesUntitled')

      if (isEditing) {
        return `
          <article class="notes-doc-note-card is-editing" data-note-id="${escapeHtml(note.id)}" data-note-source="${escapeHtml(note.source)}">
            <div class="notes-doc-note-card-top">
              <span class="notes-doc-note-source is-${escapeHtml(note.source)}">${escapeHtml(srcBadge)}</span>
              ${ts ? `<span class="notes-card-ts">${escapeHtml(ts)}</span>` : ''}
            </div>
            ${renderNoteFormHtml({
              noteId: note.id,
              title: draft?.title ?? note.title,
              contentMd: draft?.content_md ?? note.content_md,
              saving,
              errorText,
              t,
            })}
          </article>
        `
      }

      return `
        <article class="notes-doc-note-card" data-note-id="${escapeHtml(note.id)}" data-note-source="${escapeHtml(note.source)}">
          <div class="notes-doc-note-card-top">
            <div class="notes-doc-note-meta-left">
              <span class="notes-doc-note-source is-${escapeHtml(note.source)}">${escapeHtml(srcBadge)}</span>
              <h4 class="notes-doc-note-title">${escapeHtml(heading)}</h4>
            </div>
            <div class="notes-doc-note-meta-right">
              ${ts ? `<span class="notes-card-ts">${escapeHtml(ts)}</span>` : ''}
              <button type="button" class="notes-doc-note-action-btn notes-doc-note-edit-btn" data-note-id="${escapeHtml(note.id)}" aria-label="${escapeHtml(t('dashboard:notesDocumentNotesEdit'))}" title="${escapeHtml(t('dashboard:notesDocumentNotesEdit'))}"${saving ? ' disabled' : ''}>
                ${icon('edit3', 13, 'aria-hidden="true"')}
                <span>${escapeHtml(t('dashboard:notesDocumentNotesEdit'))}</span>
              </button>
              <button type="button" class="notes-doc-note-action-btn is-danger notes-doc-note-delete-btn" data-note-id="${escapeHtml(note.id)}" aria-label="${escapeHtml(t('dashboard:notesDocumentNotesDelete'))}" title="${escapeHtml(t('dashboard:notesDocumentNotesDelete'))}"${saving ? ' disabled' : ''}>
                ${icon('trash2', 13, 'aria-hidden="true"')}
                <span>${escapeHtml(t('dashboard:notesDocumentNotesDelete'))}</span>
              </button>
            </div>
          </div>
          ${note.content_md ? `<div class="notes-card-text notes-doc-note-body">${renderSafeNoteMarkdown(note.content_md)}</div>` : ''}
        </article>
      `
    }).join('')

    bodyHtml = `<div class="notes-doc-notes-list">${cardsHtml}</div>`
  }

  const standaloneError = !isAdding && !editingId && errorText
    ? `<p class="notes-doc-note-error" role="alert">${escapeHtml(errorText)}</p>`
    : ''

  return `
    <section class="notes-document-notes-section" data-section="document-notes" aria-labelledby="notes-doc-notes-heading">
      <div class="notes-document-notes-header">
        <div class="notes-document-notes-heading-group">
          <h3 id="notes-doc-notes-heading">${escapeHtml(t('dashboard:notesDocumentNotesTitle'))}</h3>
          <p class="notes-document-notes-hint">${escapeHtml(t('dashboard:notesDocumentNotesHint'))}</p>
        </div>
        <button type="button" class="btn btn-secondary notes-doc-note-add-btn"${addDisabled}>
          ${icon('plus', 13, 'aria-hidden="true"')}
          <span>${escapeHtml(t('dashboard:notesDocumentNotesAdd'))}</span>
        </button>
      </div>
      ${standaloneError}
      ${addFormHtml}
      ${bodyHtml}
    </section>
  `
}
