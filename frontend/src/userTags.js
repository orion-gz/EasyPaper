import { icon } from './icons.js'

export const MAX_USER_TAG_LENGTH = 64
export const MAX_USER_TAGS = 100

/**
 * Normalize freeform `doc.metadata.user_tags`:
 * trim, collapse internal whitespace, max 64 chars, case-insensitive deduplication
 * preserving first-seen casing, max 100 tags.
 */
export function normalizeUserTagsList(rawTags) {
  if (!Array.isArray(rawTags)) return []
  const seen = new Set()
  const out = []
  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue
    let cleaned = raw.replace(/\s+/g, ' ').trim()
    if (!cleaned) continue
    if (cleaned.length > MAX_USER_TAG_LENGTH) {
      cleaned = cleaned.slice(0, MAX_USER_TAG_LENGTH).trim()
    }
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= MAX_USER_TAGS) break
  }
  return out
}

export function addUserTagToList(existingTags, rawInput) {
  const current = normalizeUserTagsList(existingTags)
  const raw = typeof rawInput === 'string' ? rawInput.replace(/\s+/g, ' ').trim() : ''
  if (!raw) return { tags: current, added: false, reason: 'empty' }
  const cleaned = raw.length > MAX_USER_TAG_LENGTH ? raw.slice(0, MAX_USER_TAG_LENGTH).trim() : raw
  if (!cleaned) return { tags: current, added: false, reason: 'empty' }

  const lower = cleaned.toLowerCase()
  if (current.some(tag => tag.toLowerCase() === lower)) {
    return { tags: current, added: false, reason: 'duplicate' }
  }
  if (current.length >= MAX_USER_TAGS) {
    return { tags: current, added: false, reason: 'limit' }
  }
  return { tags: [...current, cleaned], added: true, reason: null }
}

export function removeUserTagFromList(existingTags, tagToRemove) {
  const target = typeof tagToRemove === 'string' ? tagToRemove.trim().toLowerCase() : ''
  const current = normalizeUserTagsList(existingTags)
  if (!target) return current
  return current.filter(tag => tag.toLowerCase() !== target)
}

/**
 * Collect unique freeform `user_tags` across documents with counts,
 * strictly ignoring ontology `categories` and `paper_tags`.
 */
export function collectUserTagFilters(docs) {
  const byLower = new Map()
  for (const doc of docs || []) {
    const tags = normalizeUserTagsList(doc?.metadata?.user_tags)
    const docSeen = new Set()
    for (const tag of tags) {
      const lower = tag.toLowerCase()
      if (docSeen.has(lower)) continue
      docSeen.add(lower)
      const existing = byLower.get(lower)
      if (existing) {
        existing.count += 1
      } else {
        byLower.set(lower, { value: tag, label: tag, count: 1 })
      }
    }
  }
  return Array.from(byLower.values()).sort((a, b) =>
    a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }),
  )
}

/**
 * Check whether a document carries a freeform `user_tag` (case-insensitive).
 * Never matches ontology `categories` or `paper_tags`.
 */
export function docMatchesUserTag(doc, activeUserTag) {
  if (!activeUserTag) return true
  const target = String(activeUserTag).trim().toLowerCase()
  if (!target) return true
  const tags = normalizeUserTagsList(doc?.metadata?.user_tags)
  return tags.some(tag => tag.toLowerCase() === target)
}

/**
 * Render freeform `user_tags` filter chips into `#library-user-tag-filters`.
 */
export function renderUserTagFilterChips(container, { docs, activeUserTag, onToggleTag, t }) {
  if (!container) return []
  const filters = collectUserTagFilters(docs)
  container.replaceChildren()
  if (!filters.length) {
    container.classList.add('hidden')
    return filters
  }

  const labelEl = document.createElement('span')
  labelEl.className = 'library-user-tag-filter-label'
  labelEl.textContent = t('library:userTags.filterLabel')
  container.append(labelEl)

  const activeLower = activeUserTag ? String(activeUserTag).trim().toLowerCase() : ''
  for (const item of filters) {
    const isActive = Boolean(activeLower && item.value.toLowerCase() === activeLower)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = `category-filter-btn user-tag-filter-btn${isActive ? ' active' : ''}`
    btn.dataset.userTag = item.value
    btn.setAttribute('aria-pressed', String(isActive))

    const hashSpan = document.createElement('span')
    hashSpan.className = 'user-tag-hash'
    hashSpan.setAttribute('aria-hidden', 'true')
    hashSpan.textContent = '#'

    const textSpan = document.createElement('span')
    textSpan.textContent = `${item.label} (${item.count})`

    btn.append(hashSpan, textSpan)
    btn.addEventListener('click', () => {
      const currentlyActive = btn.getAttribute('aria-pressed') === 'true'
      onToggleTag?.(currentlyActive ? null : item.value)
    })
    container.append(btn)
  }

  container.classList.remove('hidden')
  return filters
}

/**
 * Build safe inline card/list HTML chips for a document's `user_tags` (distinct from ontology categories).
 */
export function buildCardUserTagsHtml(doc, { maxShown = 2, escapeHtml, t } = {}) {
  const tags = normalizeUserTagsList(doc?.metadata?.user_tags)
  if (!tags.length) return ''
  const shown = tags.slice(0, maxShown)
  const hiddenCount = tags.length - shown.length
  const parts = shown.map(tag => (
    `<span class="doc-card-tag is-user-tag" data-user-tag="${escapeHtml(tag)}" title="#${escapeHtml(tag)}">#${escapeHtml(tag)}</span>`
  ))
  if (hiddenCount > 0) {
    parts.push(
      `<span class="doc-card-tag is-user-tag doc-card-tag-count" title="${escapeHtml(t('library:tags.moreCount', { count: hiddenCount }))}">+${hiddenCount}</span>`,
    )
  }
  return parts.join('')
}

let detailUserTagsRenderSeq = 0

/**
 * Render and wire the inline freeform `user_tags` editor in the Library Detail Panel.
 */
export function renderDetailUserTagsSection({
  listEl,
  formEl,
  inputEl,
  datalistEl,
  doc,
  allDocs = [],
  onSaveTags,
  showToast,
  t,
}) {
  if (!listEl) return

  const renderToken = String(++detailUserTagsRenderSeq)
  if (!listEl.dataset) listEl.dataset = {}
  listEl.dataset.renderToken = renderToken
  const isCurrentRender = () => listEl.dataset?.renderToken === renderToken

  const renderChips = (tags, disabled = false) => {
    if (!isCurrentRender()) return
    listEl.replaceChildren()
    if (!tags.length) {
      const empty = document.createElement('p')
      empty.className = 'lib-detail-empty lib-detail-user-tags-empty'
      empty.textContent = t('library:userTags.empty')
      listEl.append(empty)
      return
    }
    for (const tag of tags) {
      const chip = document.createElement('span')
      chip.className = 'lib-detail-user-tag-chip'
      chip.dataset.userTag = tag

      const label = document.createElement('span')
      label.className = 'lib-detail-user-tag-text'
      label.textContent = `#${tag}`

      const removeBtn = document.createElement('button')
      removeBtn.type = 'button'
      removeBtn.className = 'lib-detail-user-tag-remove'
      removeBtn.disabled = disabled
      removeBtn.setAttribute('aria-label', t('library:userTags.removeAria', { tag }))
      removeBtn.title = t('library:userTags.removeAria', { tag })
      removeBtn.innerHTML = icon('x', 11, 'aria-hidden="true"')
      removeBtn.addEventListener('click', async () => {
        if (!isCurrentRender()) return
        const nextTags = removeUserTagFromList(doc.metadata?.user_tags, tag)
        await commitTags(nextTags)
      })

      chip.append(label, removeBtn)
      listEl.append(chip)
    }
  }

  const updateSuggestions = (currentTags) => {
    if (!datalistEl || !isCurrentRender()) return
    const currentLower = new Set(currentTags.map(tag => tag.toLowerCase()))
    const allFilters = collectUserTagFilters(allDocs)
    datalistEl.replaceChildren()
    for (const item of allFilters) {
      if (currentLower.has(item.value.toLowerCase())) continue
      const opt = document.createElement('option')
      opt.value = item.value
      datalistEl.append(opt)
    }
  }

  let busy = false
  const setControlsDisabled = (isDisabled) => {
    if (!isCurrentRender()) return
    busy = isDisabled
    if (inputEl) inputEl.disabled = isDisabled
    const submitBtn = formEl?.querySelector('button[type="submit"]')
    if (submitBtn) submitBtn.disabled = isDisabled
    listEl.querySelectorAll('.lib-detail-user-tag-remove').forEach(btn => { btn.disabled = isDisabled })
  }

  const commitTags = async (nextTags) => {
    if (busy || !isCurrentRender() || typeof onSaveTags !== 'function') return
    setControlsDisabled(true)
    try {
      const savedTags = await onSaveTags(nextTags)
      if (!isCurrentRender()) return
      const normalized = normalizeUserTagsList(savedTags ?? nextTags)
      renderChips(normalized, false)
      updateSuggestions(normalized)
    } catch (err) {
      if (!isCurrentRender()) return
      showToast?.(err?.message || t('library:userTags.saveFailed'), 'error')
      renderChips(normalizeUserTagsList(doc.metadata?.user_tags), false)
    } finally {
      if (isCurrentRender()) setControlsDisabled(false)
    }
  }

  const initialTags = normalizeUserTagsList(doc.metadata?.user_tags)
  renderChips(initialTags, false)
  updateSuggestions(initialTags)
  setControlsDisabled(false)

  if (inputEl) {
    inputEl.value = ''
    inputEl.placeholder = t('library:userTags.inputPlaceholder')
    inputEl.setAttribute('aria-label', t('library:userTags.inputAria'))
  }

  if (formEl) {
    formEl.onsubmit = async (event) => {
      event.preventDefault()
      if (busy || !isCurrentRender() || !inputEl) return
      const rawValue = inputEl.value
      // Allow comma-separated entry for rapid tagging as well as single tags.
      const parts = rawValue.split(',').map(part => part.trim()).filter(Boolean)
      if (!parts.length) return

      let working = normalizeUserTagsList(doc.metadata?.user_tags)
      let addedAny = false
      let lastReason = null
      for (const part of parts) {
        const res = addUserTagToList(working, part)
        working = res.tags
        if (res.added) addedAny = true
        else lastReason = res.reason
      }

      if (!addedAny) {
        if (lastReason === 'duplicate') {
          showToast?.(t('library:userTags.duplicate'), 'warning')
        } else if (lastReason === 'limit') {
          showToast?.(t('library:userTags.limitReached'), 'warning')
        }
        return
      }

      inputEl.value = ''
      await commitTags(working)
    }
  }
}
