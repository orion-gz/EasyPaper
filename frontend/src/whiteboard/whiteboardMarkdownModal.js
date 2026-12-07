/**
 * Independent Markdown Research Note renderer (with KaTeX math & board paper-ref chips)
 * and expandable split-pane Focus Editor modal.
 */

import { renderMemoMarkdownHtml } from '../memoMarkdown.js'
import { icon } from '../icons.js'
import { t } from '../i18n.js'

const DOC_REF_RE = /\[\[([A-Za-z0-9_-]+)(?:#p(\d+))?(?:\|([^\]]+))?\]\]/g

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Render Markdown + LaTeX math + interactive board reference chips `[[docId#p4|Label]]`.
 */
export function renderWhiteboardMarkdownHtml(markdown, { docTitleResolver } = {}) {
  const refs = []
  const withPlaceholders = String(markdown || '').replace(DOC_REF_RE, (_, docId, pageStr, customLabel) => {
    const idx = refs.push({
      docId,
      pageNum: pageStr ? Number(pageStr) : null,
      label: (customLabel || '').trim() || docTitleResolver?.(docId) || docId,
    }) - 1
    return `EASYPAPERWBDOCREF${idx}END`
  })

  const rendered = renderMemoMarkdownHtml(withPlaceholders)
  return rendered.replace(/EASYPAPERWBDOCREF(\d+)END/g, (raw, idxStr) => {
    const ref = refs[Number(idxStr)]
    if (!ref) return raw
    const pageSuffix = ref.pageNum ? ` · p.${ref.pageNum}` : ''
    return `<button type="button" class="wb-md-ref-chip" data-ref-doc-id="${escapeHtml(ref.docId)}" data-ref-page="${ref.pageNum || ''}" title="${escapeHtml(t('whiteboard:markdown.jumpToRef'))}">${icon('fileText', 11)}<span>${escapeHtml(ref.label)}${escapeHtml(pageSuffix)}</span></button>`
  })
}

const NOTE_COLORS = ['neutral', 'blue', 'emerald', 'amber', 'violet', 'rose']

export function openMarkdownNoteModal({
  item,
  boardPapers = [],
  docTitleResolver,
  onSave,
  onJumpToRef,
  onDownload,
}) {
  const overlay = document.createElement('div')
  overlay.className = 'wb-modal-overlay wb-md-modal-overlay'
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-modal', 'true')
  overlay.setAttribute('aria-label', t('whiteboard:markdown.editorTitle'))

  let title = item.title || ''
  let content = item.content || ''
  let color = item.color || 'neutral'
  let tags = Array.isArray(item.tags) ? [...item.tags] : []
  let viewMode = 'split' // 'edit' | 'split' | 'preview'

  overlay.innerHTML = `
    <div class="wb-md-modal">
      <div class="wb-md-modal-header">
        <div class="wb-md-modal-title-wrap">
          <span class="wb-md-modal-icon">${icon('fileCode', 18)}</span>
          <input type="text" class="wb-md-modal-title-input" value="${escapeHtml(title)}" placeholder="${escapeHtml(t('whiteboard:markdown.titlePlaceholder'))}" />
        </div>
        <div class="wb-md-modal-controls">
          <div class="wb-md-mode-group" role="group">
            <button type="button" class="wb-md-mode-btn" data-mode="edit" title="${escapeHtml(t('whiteboard:markdown.modeEdit'))}">${icon('edit3', 13)}<span>${escapeHtml(t('whiteboard:markdown.modeEdit'))}</span></button>
            <button type="button" class="wb-md-mode-btn active" data-mode="split" title="${escapeHtml(t('whiteboard:markdown.modeSplit'))}">${icon('splitSquare', 13)}<span>${escapeHtml(t('whiteboard:markdown.modeSplit'))}</span></button>
            <button type="button" class="wb-md-mode-btn" data-mode="preview" title="${escapeHtml(t('whiteboard:markdown.modePreview'))}">${icon('eye', 13)}<span>${escapeHtml(t('whiteboard:markdown.modePreview'))}</span></button>
          </div>
          <button type="button" class="wb-btn-outline wb-md-download-btn" title="${escapeHtml(t('whiteboard:markdown.downloadMd'))}">
            ${icon('download', 14)}<span>.md</span>
          </button>
          <button type="button" class="wb-icon-btn wb-md-close-btn" aria-label="${escapeHtml(t('whiteboard:common.close'))}">
            ${icon('x', 16)}
          </button>
        </div>
      </div>

      <div class="wb-md-modal-toolbar">
        <div class="wb-md-format-btns">
          <button type="button" class="wb-md-fmt-btn" data-insert="## " data-line="1" title="${escapeHtml(t('whiteboard:markdown.fmtHeading'))}">H2</button>
          <button type="button" class="wb-md-fmt-btn" data-wrap="**" title="${escapeHtml(t('whiteboard:markdown.fmtBold'))}"><strong>B</strong></button>
          <button type="button" class="wb-md-fmt-btn" data-wrap="*" title="${escapeHtml(t('whiteboard:markdown.fmtItalic'))}"><em>I</em></button>
          <button type="button" class="wb-md-fmt-btn" data-insert="- [ ] " data-line="1" title="${escapeHtml(t('whiteboard:markdown.fmtChecklist'))}">${icon('listChecks', 13)}</button>
          <button type="button" class="wb-md-fmt-btn" data-insert="$$\n\n$$" title="${escapeHtml(t('whiteboard:markdown.fmtMath'))}">LaTeX</button>
          <button type="button" class="wb-md-fmt-btn" data-insert="> [!NOTE]\n> " title="${escapeHtml(t('whiteboard:markdown.fmtCallout'))}">Callout</button>
          <button type="button" class="wb-md-fmt-btn" data-insert="| Paper | Method | Result |\n| --- | --- | --- |\n| A |  |  |\n" title="${escapeHtml(t('whiteboard:markdown.fmtTable'))}">Table</button>
        </div>
        <div class="wb-md-ref-wrap">
          <select class="wb-md-ref-select" aria-label="${escapeHtml(t('whiteboard:markdown.insertPaperRef'))}">
            <option value="">${escapeHtml(t('whiteboard:markdown.insertPaperRef'))}</option>
          </select>
        </div>
        <div class="wb-md-color-swatches">
          ${NOTE_COLORS.map(c => `<button type="button" class="wb-color-dot wb-color-${c}${c === color ? ' active' : ''}" data-color="${c}" aria-label="${c}"></button>`).join('')}
        </div>
      </div>

      <div class="wb-md-modal-body mode-split">
        <div class="wb-md-editor-pane">
          <textarea class="wb-md-textarea" placeholder="${escapeHtml(t('whiteboard:markdown.contentPlaceholder'))}"></textarea>
        </div>
        <div class="wb-md-preview-pane">
          <div class="wb-md-rendered"></div>
        </div>
      </div>

      <div class="wb-md-modal-footer">
        <div class="wb-md-tags-wrap">
          <span class="wb-md-tags-icon">${icon('tag', 13)}</span>
          <input type="text" class="wb-md-tags-input" value="${escapeHtml(tags.join(', '))}" placeholder="${escapeHtml(t('whiteboard:markdown.tagsPlaceholder'))}" />
        </div>
        <div class="wb-md-footer-actions">
          <button type="button" class="wb-btn-primary wb-md-done-btn">${escapeHtml(t('whiteboard:common.done'))}</button>
        </div>
      </div>
    </div>
  `

  const titleInput = overlay.querySelector('.wb-md-modal-title-input')
  const textarea = overlay.querySelector('.wb-md-textarea')
  const previewEl = overlay.querySelector('.wb-md-rendered')
  const bodyEl = overlay.querySelector('.wb-md-modal-body')
  const refSelect = overlay.querySelector('.wb-md-ref-select')
  const tagsInput = overlay.querySelector('.wb-md-tags-input')

  textarea.value = content

  for (const paper of boardPapers) {
    const opt = document.createElement('option')
    opt.value = JSON.stringify({ docId: paper.docId, pageNum: paper.pageNum || null, label: paper.label })
    opt.textContent = paper.pageNum ? `${paper.label} (p.${paper.pageNum})` : paper.label
    refSelect.appendChild(opt)
  }
  refSelect.hidden = boardPapers.length === 0

  function refreshPreview() {
    previewEl.innerHTML = renderWhiteboardMarkdownHtml(content, { docTitleResolver }) ||
      `<p class="wb-md-preview-empty">${escapeHtml(t('whiteboard:markdown.emptyPreview'))}</p>`
    previewEl.querySelectorAll('a[href]').forEach(a => {
      const href = a.getAttribute('href') || ''
      if (/^https?:\/\//i.test(href)) {
        a.setAttribute('target', '_blank')
        a.setAttribute('rel', 'noopener noreferrer')
      }
    })
  }

  let dirtyInModal = false

  function emitSave(commit = false) {
    const parsedTags = tagsInput.value
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 10)
    tags = parsedTags
    if (!commit) dirtyInModal = true
    onSave?.({ title: titleInput.value.trim(), content, color, tags }, { commit })
  }

  function insertAtCursor(before, after = '') {
    const start = textarea.selectionStart ?? content.length
    const end = textarea.selectionEnd ?? content.length
    const selected = content.slice(start, end)
    const next = content.slice(0, start) + before + selected + after + content.slice(end)
    content = next
    textarea.value = next
    textarea.focus()
    const caret = start + before.length + selected.length
    textarea.setSelectionRange(caret, caret)
    refreshPreview()
    emitSave()
  }

  textarea.addEventListener('input', () => {
    content = textarea.value
    refreshPreview()
    emitSave()
  })
  titleInput.addEventListener('input', () => {
    title = titleInput.value
    emitSave()
  })
  tagsInput.addEventListener('change', emitSave)

  overlay.querySelectorAll('.wb-md-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      viewMode = btn.dataset.mode
      overlay.querySelectorAll('.wb-md-mode-btn').forEach(b => b.classList.toggle('active', b === btn))
      bodyEl.className = `wb-md-modal-body mode-${viewMode}`
    })
  })

  overlay.querySelectorAll('.wb-md-fmt-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.wrap) {
        insertAtCursor(btn.dataset.wrap, btn.dataset.wrap)
      } else if (btn.dataset.insert) {
        insertAtCursor(btn.dataset.insert)
      }
    })
  })

  refSelect.addEventListener('change', () => {
    if (!refSelect.value) return
    try {
      const ref = JSON.parse(refSelect.value)
      const token = ref.pageNum
        ? `[[${ref.docId}#p${ref.pageNum}|${ref.label}]]`
        : `[[${ref.docId}|${ref.label}]]`
      insertAtCursor(token + ' ')
    } catch {}
    refSelect.value = ''
  })

  overlay.querySelectorAll('.wb-color-dot').forEach(dot => {
    dot.addEventListener('click', () => {
      color = dot.dataset.color
      overlay.querySelectorAll('.wb-color-dot').forEach(d => d.classList.toggle('active', d === dot))
      emitSave()
    })
  })

  previewEl.addEventListener('click', event => {
    const chip = event.target.closest('.wb-md-ref-chip')
    if (!chip) return
    const docId = chip.dataset.refDocId
    const pageNum = chip.dataset.refPage ? Number(chip.dataset.refPage) : null
    close()
    onJumpToRef?.(docId, pageNum)
  })

  overlay.querySelector('.wb-md-download-btn').addEventListener('click', () => {
    emitSave()
    onDownload?.({ ...item, title: titleInput.value.trim(), content, tags })
  })

  function close() {
    emitSave(dirtyInModal)
    document.removeEventListener('keydown', onKeyDown)
    overlay.remove()
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
    }
  }

  overlay.querySelector('.wb-md-close-btn').addEventListener('click', close)
  overlay.querySelector('.wb-md-done-btn').addEventListener('click', close)
  overlay.addEventListener('click', event => {
    if (event.target === overlay) close()
  })
  document.addEventListener('keydown', onKeyDown)

  refreshPreview()
  document.body.appendChild(overlay)
  textarea.focus()
}
