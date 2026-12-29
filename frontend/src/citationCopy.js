import { icon } from './icons.js'

const META_BIBTEX_TYPES = new Set(['string', 'preamble', 'comment'])
const CITEKEY_STOPWORDS = new Set([
  'a', 'an', 'the', 'of', 'on', 'in', 'to', 'for', 'with', 'and', 'or',
  'by', 'from', 'at', 'as', 'into', 'is', 'are', 'was', 'were', 'be',
  'about', 'over', 'under', 'between', 'through', 'via', 'using', 'towards',
  'toward', 'its', 'their', 'our', 'your', 'this', 'that', 'these', 'those',
  'how', 'what', 'why', 'when', 'where', 'can', 'do', 'does',
])

const ENTRY_TYPES = [
  'article',
  'inproceedings',
  'incollection',
  'book',
  'phdthesis',
  'mastersthesis',
  'techreport',
  'misc',
]

function sanitizeFilename(candidate) {
  if (typeof candidate !== 'string') return ''
  const cleaned = candidate.replace(/[\0\r\n]/g, '').trim()
  if (!cleaned) return ''
  const segments = cleaned.replaceAll('\\', '/').split('/').filter(Boolean)
  const base = (segments[segments.length - 1] || '').trim()
  if (!base || base === '.' || base === '..') return ''
  return base
}

/**
 * Format one or more BibTeX citekeys as a LaTeX `\cite{...}` command.
 * Deduplicates keys preserving first-seen order and strips empty values.
 */
export function formatCiteCommand(citekeys) {
  if (!citekeys) return ''
  const list = typeof citekeys === 'string' ? [citekeys] : Array.from(citekeys)
  const seen = new Set()
  const keys = []
  for (const raw of list) {
    if (typeof raw !== 'string') continue
    const key = raw.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    keys.push(key)
  }
  return keys.length ? `\\cite{${keys.join(',')}}` : ''
}

/**
 * Extract a safe download filename from a Content-Disposition header.
 * Supports RFC 5987 `filename*=UTF-8''...` and quoted/unquoted ASCII `filename=...`.
 */
export function extractDownloadFilename(contentDisposition, fallback = 'citations.bib') {
  if (typeof contentDisposition !== 'string' || !contentDisposition.trim()) return fallback

  const starMatch = contentDisposition.match(/(?:^|[;\s])filename\*\s*=\s*"?([^;\r\n"]+)"?/i)
  if (starMatch?.[1]) {
    const rawStar = starMatch[1].trim()
    const rfc5987 = rawStar.match(/^(?:UTF-8|utf-8|ISO-8859-1)'[^']*'(.*)$/i)
    const encoded = rfc5987 ? rfc5987[1] : rawStar
    try {
      const decoded = sanitizeFilename(decodeURIComponent(encoded))
      if (decoded) return decoded
    } catch {
      // Malformed percent encoding; fall through to ASCII filename or fallback.
    }
  }

  const quotedMatch = contentDisposition.match(/(?:^|[;\s])filename\s*=\s*"((?:\\.|[^"\\])*)"/i)
  if (quotedMatch?.[1]) {
    const unescaped = quotedMatch[1].replace(/\\(.)/g, '$1')
    const safe = sanitizeFilename(unescaped)
    if (safe) return safe
  }

  const plainMatch = contentDisposition.match(/(?:^|[;\s])filename\s*=\s*([^;\r\n"]+)/i)
  if (plainMatch?.[1]) {
    const safe = sanitizeFilename(plainMatch[1])
    if (safe) return safe
  }

  return fallback
}

/**
 * Extract all unique citekeys from a BibTeX string in appearance order,
 * skipping `@string`, `@preamble`, and `@comment` entries.
 */
export function extractCitekeysFromBibtex(bibtex) {
  if (typeof bibtex !== 'string' || !bibtex.trim()) return []
  const seen = new Set()
  const keys = []
  const pattern = /@([A-Za-z][A-Za-z0-9_-]*)\s*[{(]\s*([^,\s{}()]+)\s*,/g
  let match
  while ((match = pattern.exec(bibtex)) !== null) {
    const type = match[1].toLowerCase()
    if (META_BIBTEX_TYPES.has(type)) continue
    const key = match[2].trim()
    if (key && !seen.has(key)) {
      seen.add(key)
      keys.push(key)
    }
  }
  return keys
}

export function extractCitekeyFromBibtex(bibtex) {
  return extractCitekeysFromBibtex(bibtex)[0] || ''
}

function asciiFold(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ß/g, 'ss')
    .replace(/[æÆ]/g, 'ae')
    .replace(/[œŒ]/g, 'oe')
    .replace(/[øØ]/g, 'o')
    .replace(/[łŁ]/g, 'l')
}

function firstAuthorSurname(authors) {
  const raw = String(authors || '').trim()
  if (!raw) return ''
  // Handle "Last, F. M., ..." vs "F. Last, S. Other"
  const commaParts = raw.split(',').map(p => p.trim()).filter(Boolean)
  let candidate = ''
  if (commaParts.length >= 2 && /^(?:[A-Z]\.?\s*)+$/.test(commaParts[1].replace(/\band\b/gi, '').trim())) {
    candidate = commaParts[0]
  } else {
    const first = raw.split(/\s+and\s+|;|,/i)[0]?.trim() || ''
    const tokens = first.split(/\s+/).filter(Boolean)
    candidate = tokens[tokens.length - 1] || first
  }
  return asciiFold(candidate).toLowerCase().replace(/[^a-z0-9]/g, '')
}

function firstTitleWord(title) {
  const words = asciiFold(title).toLowerCase().match(/[a-z0-9]+/g) || []
  for (const word of words) {
    if (word.length >= 2 && !CITEKEY_STOPWORDS.has(word)) return word
  }
  return words[0] || ''
}

function escapeBibtexValue(value) {
  return String(value || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[{}]/g, '')
    .trim()
}

/**
 * Build a deterministic fallback BibTeX entry and citekey from a raw reference
 * string (used for unlinked citations in hover cards & Related Work sidebar).
 */
export function buildFallbackReferenceCitation({ key = '', text = '', title = '', authors = '', year = '', url = '' } = {}) {
  const rawText = String(text || '').replace(/\*\*/g, '').trim()
  const cleanTitle = escapeBibtexValue(title || rawText.slice(0, 140) || `Reference ${key}`)
  const yearMatch = String(year || '').match(/\b((?:19|20)\d{2})\b/) || rawText.match(/\b((?:19|20)\d{2})\b/)
  const cleanYear = yearMatch?.[1] || ''
  const doiMatch = rawText.match(/\b(10\.\d{4,9}\/[^\s,;)\]}]+)/i)
  const cleanDoi = doiMatch ? doiMatch[1].replace(/[.]+$/, '') : ''
  const arxivMatch = rawText.match(/(?:arxiv[:\s]*|arxiv\.org\/(?:abs|pdf)\/)(\d{4}\.\d{4,5}(?:v\d+)?)/i)
  const cleanArxiv = arxivMatch ? arxivMatch[1] : ''
  const cleanUrl = String(url || '').trim() || (cleanArxiv ? `https://arxiv.org/abs/${cleanArxiv}` : (cleanDoi ? `https://doi.org/${cleanDoi}` : ''))

  const surname = firstAuthorSurname(authors)
  const word = firstTitleWord(cleanTitle)
  const keySlug = String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '')
  const rawCitekey = `${surname || 'ref'}${cleanYear}${word || (keySlug ? `item${keySlug}` : '')}`
  const citekey = rawCitekey.replace(/[^a-z0-9_-]/g, '') || `ref${keySlug || '1'}`

  const fields = []
  fields.push(`  title = {{${cleanTitle}}}`)
  if (authors && String(authors).trim()) {
    const cleanAuthors = escapeBibtexValue(String(authors).replace(/\bet\s+al\.?/gi, 'others'))
    if (cleanAuthors) fields.push(`  author = {${cleanAuthors}}`)
  }
  if (cleanYear) fields.push(`  year = {${cleanYear}}`)
  if (cleanDoi) fields.push(`  doi = {${escapeBibtexValue(cleanDoi)}}`)
  if (cleanArxiv) {
    fields.push(`  eprint = {${escapeBibtexValue(cleanArxiv)}}`)
    fields.push('  archivePrefix = {arXiv}')
  }
  if (cleanUrl) fields.push(`  url = {${escapeBibtexValue(cleanUrl)}}`)
  if (!authors && rawText) {
    fields.push(`  note = {${escapeBibtexValue(rawText.slice(0, 300))}}`)
  }

  return {
    citekey,
    bibtex: `@misc{${citekey},\n${fields.join(',\n')}\n}`,
  }
}

/**
 * Render an icon pair that morphs into a green check mark while its button has `.is-copied`.
 */
export function copyActionIconHtml(iconName = 'copy', size = 14) {
  return `<span class="copy-action-icon" aria-hidden="true">${icon(iconName, size, 'aria-hidden="true"')}${icon('check', size, 'class="copy-action-check" aria-hidden="true"')}</span>`
}

/**
 * Ensure a button that already renders an inline SVG icon has a layered check mark
 * so `.is-copied` smoothly morphs between the original icon and a green check mark.
 */
export function ensureCopyActionIcon(button) {
  if (!button || typeof button.querySelector !== 'function') return
  if (button.querySelector('.copy-action-icon, .citation-action-check')) return
  const svg = button.querySelector('svg')
  if (!svg || !svg.parentNode || typeof document === 'undefined') return
  const size = Number(svg.getAttribute('width')) || 14
  const wrap = document.createElement('span')
  wrap.className = 'copy-action-icon'
  wrap.setAttribute('aria-hidden', 'true')
  svg.parentNode.insertBefore(wrap, svg)
  wrap.appendChild(svg)
  wrap.insertAdjacentHTML('beforeend', icon('check', size, 'class="copy-action-check" aria-hidden="true"'))
  if (button.dataset) button.dataset.copyIconInjected = '1'
}

/**
 * Copy text to clipboard with graceful fallback and optional button feedback.
 */
export async function copyTextWithFeedback(text, { button = null, copiedLabel = '', onCopied, onError } = {}) {
  const value = String(text || '')
  if (!value) {
    onError?.(new Error('Nothing to copy'))
    return false
  }
  let ok = false
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value)
      ok = true
    }
  } catch {
    ok = false
  }
  if (!ok && typeof document !== 'undefined' && document.body) {
    const textarea = document.createElement('textarea')
    textarea.value = value
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    textarea.style.pointerEvents = 'none'
    document.body.appendChild(textarea)
    textarea.select()
    try {
      ok = Boolean(document.execCommand?.('copy'))
    } catch {
      ok = false
    } finally {
      textarea.remove()
    }
  }

  if (ok) {
    if (button) {
      ensureCopyActionIcon(button)
      if (button.dataset?.copyIconInjected === '1') {
        delete button.dataset.copyIconInjected
        void button.offsetWidth
      }
      const labelEl = button.querySelector?.('[data-copy-label]') || button
      const canSwapLabel = Boolean(copiedLabel) && !(labelEl === button && button.querySelector?.('svg'))
      let original = null
      if (canSwapLabel) {
        original = button.dataset.originalLabel || labelEl.textContent
        button.dataset.originalLabel = original
        labelEl.textContent = copiedLabel
      }
      button.classList?.add('is-copied')
      if (button.dataset) {
        clearTimeout(Number(button.dataset.copyTimer || 0))
        const timer = setTimeout(() => {
          if (canSwapLabel && original !== null) labelEl.textContent = original
          button.classList?.remove('is-copied')
        }, 1500)
        button.dataset.copyTimer = String(timer)
      }
    }
    onCopied?.(value)
    return true
  }

  onError?.(new Error('Clipboard copy failed'))
  return false
}

export function triggerBlobDownload(blobOrText, filename, mimeType = 'text/plain;charset=utf-8') {
  const blob = blobOrText instanceof Blob ? blobOrText : new Blob([String(blobOrText ?? '')], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = sanitizeFilename(filename) || 'download'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Build a compact 1-click Overleaf action bar (Copy BibTeX, Copy \cite{}, optional Download .bib).
 */
export function createOverleafActionGroup({ t, onCopyBibtex, onCopyCite, onDownloadBib, onExportObsidian, compact = false }) {
  const group = document.createElement('div')
  group.className = compact ? 'overleaf-action-group is-compact' : 'overleaf-action-group'

  const makeBtn = (cls, iconName, label, handler, { copyFeedback = false } = {}) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `overleaf-action-btn ${cls}`
    btn.innerHTML = copyFeedback ? copyActionIconHtml(iconName, 13) : icon(iconName, 13, 'aria-hidden="true"')
    const span = document.createElement('span')
    span.dataset.copyLabel = ''
    span.textContent = label
    btn.append(span)
    btn.addEventListener('click', (e) => {
      e.stopPropagation()
      handler(btn)
    })
    return btn
  }

  if (onCopyBibtex) {
    group.appendChild(makeBtn('overleaf-copy-bibtex-btn', 'copy', t('library:citation.copyBibtex'), onCopyBibtex, { copyFeedback: true }))
  }
  if (onCopyCite) {
    group.appendChild(makeBtn('overleaf-copy-cite-btn', 'code', t('library:citation.copyCite'), onCopyCite, { copyFeedback: true }))
  }
  if (onDownloadBib) {
    group.appendChild(makeBtn('overleaf-download-bib-btn', 'download', t('library:citation.downloadBib'), onDownloadBib))
  }
  if (onExportObsidian) {
    group.appendChild(makeBtn('overleaf-obsidian-btn', 'fileText', t('library:obsidian.exportSingleShort'), onExportObsidian))
  }
  return group
}

/**
 * Open an accessible modal to inspect and edit a paper's structured bibliography fields and citekey.
 */
export function openBibliographyEditModal({ doc, bibliography = {}, t, saveBibliography, onSaved, showToast }) {
  const existing = document.getElementById('bibliography-edit-modal')
  existing?.remove()

  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const bib = { ...(doc?.metadata?.bibliography || {}), ...(bibliography || {}) }
  const authorsText = Array.isArray(bib.authors) ? bib.authors.join('\n') : String(bib.authors || '')
  const entryType = ENTRY_TYPES.includes(String(bib.entry_type || '').toLowerCase())
    ? String(bib.entry_type).toLowerCase()
    : 'inproceedings'

  const overlay = document.createElement('div')
  overlay.id = 'bibliography-edit-modal'
  overlay.className = 'modal-overlay is-visible bibliography-edit-overlay'
  overlay.setAttribute('role', 'dialog')
  overlay.setAttribute('aria-modal', 'true')
  overlay.setAttribute('aria-labelledby', 'bibliography-edit-title')

  const dialog = document.createElement('div')
  dialog.className = 'modal-content bibliography-edit-dialog'

  const header = document.createElement('div')
  header.className = 'modal-header'
  const heading = document.createElement('h2')
  heading.id = 'bibliography-edit-title'
  heading.textContent = t('library:bibliography.editTitle')
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close-btn'
  closeBtn.setAttribute('aria-label', t('onboarding:close'))
  closeBtn.innerHTML = icon('x', 15, 'aria-hidden="true"')
  header.append(heading, closeBtn)

  const form = document.createElement('form')
  form.id = 'bibliography-edit-form'
  form.className = 'modal-form bibliography-edit-form'

  const grid = document.createElement('div')
  grid.className = 'bibliography-edit-grid'

  const makeField = (id, labelText, element, { fullWidth = false, hint = '' } = {}) => {
    const wrap = document.createElement('div')
    wrap.className = fullWidth ? 'form-group bibliography-field-full' : 'form-group'
    const label = document.createElement('label')
    label.htmlFor = id
    label.textContent = labelText
    element.id = id
    wrap.append(label, element)
    if (hint) {
      const small = document.createElement('small')
      small.className = 'bibliography-field-hint'
      small.textContent = hint
      wrap.append(small)
    }
    return wrap
  }

  const makeInput = (name, value, { type = 'text', placeholder = '', monospace = false } = {}) => {
    const input = document.createElement('input')
    input.type = type
    input.name = name
    input.value = value ?? ''
    if (placeholder) input.placeholder = placeholder
    if (monospace) input.className = 'is-monospace'
    return input
  }

  const citekeyInput = makeInput('citekey', bib.citekey || '', { placeholder: 'vaswani2017attention', monospace: true })
  const entryTypeSelect = document.createElement('select')
  entryTypeSelect.name = 'entry_type'
  entryTypeSelect.className = 'form-select'
  for (const typeName of ENTRY_TYPES) {
    const opt = document.createElement('option')
    opt.value = typeName
    opt.textContent = `@${typeName}`
    if (typeName === entryType) opt.selected = true
    entryTypeSelect.appendChild(opt)
  }

  const titleInput = makeInput('title', bib.title || doc?.metadata?.title || '')
  const authorsTextarea = document.createElement('textarea')
  authorsTextarea.name = 'authors'
  authorsTextarea.rows = 3
  authorsTextarea.value = authorsText
  authorsTextarea.placeholder = t('library:bibliography.authorsPlaceholder')

  const yearInput = makeInput('year', bib.year != null ? String(bib.year) : '', { type: 'number', placeholder: '2024' })
  const venueInput = makeInput('venue', bib.venue || '')
  const booktitleInput = makeInput('booktitle', bib.booktitle || '')
  const journalInput = makeInput('journal', bib.journal || '')
  const volumeInput = makeInput('volume', bib.volume || '')
  const issueInput = makeInput('issue', bib.issue || '')
  const pagesInput = makeInput('pages', bib.pages || '', { placeholder: '1-12' })
  const publisherInput = makeInput('publisher', bib.publisher || '')
  const doiInput = makeInput('doi', bib.doi || '', { placeholder: '10.48550/arXiv.1706.03762', monospace: true })
  const arxivInput = makeInput('arxiv_id', bib.arxiv_id || '', { placeholder: '1706.03762', monospace: true })
  const urlInput = makeInput('url', bib.url || '', { type: 'url', placeholder: 'https://arxiv.org/abs/...' })

  grid.append(
    makeField('bib-edit-citekey', t('library:bibliography.citekey'), citekeyInput, { hint: t('library:bibliography.citekeyHint') }),
    makeField('bib-edit-entry-type', t('library:bibliography.entryType'), entryTypeSelect),
    makeField('bib-edit-title', t('library:bibliography.title'), titleInput, { fullWidth: true }),
    makeField('bib-edit-authors', t('library:bibliography.authors'), authorsTextarea, { fullWidth: true, hint: t('library:bibliography.authorsHint') }),
    makeField('bib-edit-year', t('library:bibliography.year'), yearInput),
    makeField('bib-edit-venue', t('library:bibliography.venue'), venueInput),
    makeField('bib-edit-booktitle', t('library:bibliography.booktitle'), booktitleInput),
    makeField('bib-edit-journal', t('library:bibliography.journal'), journalInput),
    makeField('bib-edit-volume', t('library:bibliography.volume'), volumeInput),
    makeField('bib-edit-issue', t('library:bibliography.issue'), issueInput),
    makeField('bib-edit-pages', t('library:bibliography.pages'), pagesInput),
    makeField('bib-edit-publisher', t('library:bibliography.publisher'), publisherInput),
    makeField('bib-edit-doi', t('library:bibliography.doi'), doiInput),
    makeField('bib-edit-arxiv', t('library:bibliography.arxivId'), arxivInput),
    makeField('bib-edit-url', t('library:bibliography.url'), urlInput, { fullWidth: true }),
  )

  const errorBox = document.createElement('p')
  errorBox.id = 'bibliography-edit-error'
  errorBox.className = 'bibliography-edit-error hidden'
  errorBox.setAttribute('role', 'alert')
  errorBox.tabIndex = -1

  const actions = document.createElement('div')
  actions.className = 'document-type-modal-actions bibliography-edit-actions'
  const cancelBtn = document.createElement('button')
  cancelBtn.type = 'button'
  cancelBtn.className = 'btn btn-secondary'
  cancelBtn.textContent = t('library:reparse.cancel')
  const saveBtn = document.createElement('button')
  saveBtn.type = 'submit'
  saveBtn.id = 'bibliography-edit-save-btn'
  saveBtn.className = 'btn btn-primary'
  saveBtn.textContent = t('library:bibliography.save')
  actions.append(cancelBtn, saveBtn)

  form.append(grid, errorBox, actions)
  dialog.append(header, form)
  overlay.appendChild(dialog)
  document.body.appendChild(overlay)

  const close = () => {
    overlay.remove()
    if (prevFocus?.isConnected) prevFocus.focus()
  }

  closeBtn.addEventListener('click', close)
  cancelBtn.addEventListener('click', close)
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close() })
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return }
    if (e.key !== 'Tab') return
    const focusable = [...overlay.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')]
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  })

  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    errorBox.classList.add('hidden')
    errorBox.textContent = ''
    saveBtn.disabled = true

    const parsedYear = yearInput.value.trim() ? Number.parseInt(yearInput.value.trim(), 10) : null
    const authorsList = authorsTextarea.value
      .split(/\r?\n|;/)
      .map(s => s.trim())
      .filter(Boolean)

    const payload = {
      entry_type: entryTypeSelect.value,
      title: titleInput.value.trim() || null,
      authors: authorsList,
      year: Number.isFinite(parsedYear) ? parsedYear : null,
      venue: venueInput.value.trim() || null,
      booktitle: booktitleInput.value.trim() || null,
      journal: journalInput.value.trim() || null,
      volume: volumeInput.value.trim() || null,
      issue: issueInput.value.trim() || null,
      pages: pagesInput.value.trim() || null,
      publisher: publisherInput.value.trim() || null,
      doi: doiInput.value.trim() || null,
      arxiv_id: arxivInput.value.trim() || null,
      url: urlInput.value.trim() || null,
    }
    const originalCitekey = String(bib.citekey || '').trim()
    const nextCitekey = citekeyInput.value.trim()
    if (nextCitekey !== originalCitekey) {
      payload.citekey = nextCitekey || null
    }

    try {
      if (typeof saveBibliography !== 'function') {
        throw new Error(t('library:bibliography.saveFailed'))
      }
      const result = await saveBibliography(doc.id, payload)
      close()
      onSaved?.(result)
      showToast?.(t('library:bibliography.saved'), 'success')
    } catch (err) {
      errorBox.textContent = err?.message || t('library:bibliography.saveFailed')
      errorBox.classList.remove('hidden')
      errorBox.focus()
    } finally {
      saveBtn.disabled = false
    }
  })

  requestAnimationFrame(() => citekeyInput.focus())
  return { close }
}
