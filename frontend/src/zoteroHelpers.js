/**
 * Pure helper utilities for Zotero Web API v3 sync settings,
 * Zotero 7 Local API import payloads, and 3-way conflict diffs.
 */

export const ZOTERO_SYNCED_BIB_FIELDS = Object.freeze([
  'title',
  'authors',
  'year',
  'venue',
  'booktitle',
  'journal',
  'volume',
  'issue',
  'pages',
  'publisher',
  'doi',
  'arxiv_id',
  'url',
  'entry_type',
])

const VALID_REMOTE_DELETE_POLICIES = new Set(['trash', 'unlink_only'])
const VALID_LOCAL_DELETE_POLICIES = new Set(['unlink_only', 'mirror_trash'])
const DIGITS_RE = /^[0-9]+$/

/**
 * Build a clean PUT /api/zotero/connection payload from form state.
 * - Never sends an empty/whitespace api_key so stored credentials are preserved.
 * - Forces save_credentials=false when secure credential storage is unavailable.
 * - Omits save_credentials when api_key is blank, storage is available, and the
 *   user did not explicitly toggle save_credentials, avoiding silent persistence
 *   of an in-memory session key during unrelated settings saves.
 */
export function buildZoteroConnectionPayload(
  formState = {},
  { credentialStorageAvailable = true, saveCredentialsDirty = false } = {},
) {
  const userId = String(formState.user_id ?? '').trim()
  const rawKey = String(formState.api_key ?? '').trim()

  const rawGroups = Array.isArray(formState.group_ids) ? formState.group_ids : []
  const groupIds = []
  const seenGroups = new Set()
  for (const raw of rawGroups) {
    const cleaned = String(raw ?? '').trim()
    if (!cleaned || !DIGITS_RE.test(cleaned) || seenGroups.has(cleaned)) continue
    seenGroups.add(cleaned)
    groupIds.push(cleaned)
  }

  let interval = Number.parseInt(String(formState.auto_sync_interval_min ?? '15'), 10)
  if (!Number.isFinite(interval) || (interval !== 0 && (interval < 5 || interval > 1440))) {
    interval = 15
  }

  const remoteDelete = VALID_REMOTE_DELETE_POLICIES.has(formState.remote_delete_policy)
    ? formState.remote_delete_policy
    : 'trash'
  const localDelete = VALID_LOCAL_DELETE_POLICIES.has(formState.local_delete_policy)
    ? formState.local_delete_policy
    : 'unlink_only'

  const payload = {
    user_id: userId,
    library_type: 'user',
    group_ids: groupIds,
    allow_group_folder_push: Boolean(formState.allow_group_folder_push),
    enabled: Boolean(formState.enabled),
    auto_sync_interval_min: interval,
    remote_delete_policy: remoteDelete,
    local_delete_policy: localDelete,
    prefer_local_api: Boolean(formState.prefer_local_api),
    sync_notes: Boolean(formState.sync_notes),
    sync_tags: Boolean(formState.sync_tags),
    sync_auto_tags: Boolean(formState.sync_auto_tags),
    push_ai_tags: Boolean(formState.push_ai_tags),
    sync_collections: Boolean(formState.sync_collections),
    sync_pdfs: Boolean(formState.sync_pdfs),
  }

  if (rawKey) {
    payload.api_key = rawKey
    payload.save_credentials = Boolean(credentialStorageAvailable) && Boolean(formState.save_credentials)
  } else if (!credentialStorageAvailable) {
    payload.save_credentials = false
  } else if (saveCredentialsDirty) {
    payload.save_credentials = Boolean(formState.save_credentials)
  }

  return payload
}

/**
 * Format a bibliography/tag/collection snapshot value for safe textContent display.
 */
export function formatConflictFieldValue(value) {
  if (value === null || value === undefined) return '—'
  if (Array.isArray(value)) {
    const items = value.map(item => String(item ?? '').trim()).filter(Boolean)
    return items.length ? items.join(', ') : '—'
  }
  const text = String(value).trim()
  return text || '—'
}

function normalizeComparable(value) {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    return JSON.stringify(value.map(v => String(v ?? '').trim()).filter(Boolean))
  }
  return String(value).trim()
}

/**
 * Compute base / local / remote diff rows for a `field_edit` conflict.
 * Only returns fields where local and remote actually disagree (falling back
 * to any field differing from base if snapshots are partial).
 */
export function computeFieldEditDiffRows(conflict) {
  if (!conflict || typeof conflict !== 'object') return []
  const baseSnap = conflict.base || conflict.base_snapshot || {}
  const localSnap = conflict.local || conflict.local_snapshot || {}
  const remoteSnap = conflict.remote || conflict.remote_snapshot || {}

  const baseBib = baseSnap.bibliography && typeof baseSnap.bibliography === 'object' ? baseSnap.bibliography : {}
  const localBib = localSnap.bibliography && typeof localSnap.bibliography === 'object' ? localSnap.bibliography : {}
  const remoteBib = remoteSnap.bibliography && typeof remoteSnap.bibliography === 'object' ? remoteSnap.bibliography : {}

  const candidates = []
  for (const field of ZOTERO_SYNCED_BIB_FIELDS) {
    candidates.push({
      field,
      baseRaw: baseBib[field],
      localRaw: localBib[field],
      remoteRaw: remoteBib[field],
    })
  }
  candidates.push({
    field: 'user_tags',
    baseRaw: baseSnap.user_tags,
    localRaw: localSnap.user_tags,
    remoteRaw: remoteSnap.user_tags,
  })
  candidates.push({
    field: 'primary_collection_key',
    baseRaw: baseSnap.primary_collection_key,
    localRaw: localSnap.primary_collection_key,
    remoteRaw: remoteSnap.primary_collection_key,
  })

  const conflicting = []
  const anyChanged = []

  for (const item of candidates) {
    const bNorm = normalizeComparable(item.baseRaw)
    const lNorm = normalizeComparable(item.localRaw)
    const rNorm = normalizeComparable(item.remoteRaw)
    const row = {
      field: item.field,
      base: formatConflictFieldValue(item.baseRaw),
      local: formatConflictFieldValue(item.localRaw),
      remote: formatConflictFieldValue(item.remoteRaw),
    }
    if (lNorm !== rNorm) {
      conflicting.push(row)
    }
    if (lNorm !== bNorm || rNorm !== bNorm) {
      anyChanged.push(row)
    }
  }

  return conflicting.length ? conflicting : anyChanged
}

function decodeBasicEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
}

/**
 * Safely extract a plain-text preview for a `note_edit` snapshot.
 * Never returns executable markup; intended strictly for `textContent`.
 */
export function extractConflictNotePreview(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return ''
  const md = typeof snapshot.markdown === 'string' ? snapshot.markdown.trim() : ''
  if (md) return md

  const rawHtml = typeof snapshot.html === 'string' ? snapshot.html : ''
  if (!rawHtml.trim()) return ''

  let text = rawHtml
    // Strip HTML comments (including <!-- easypaper-note:v1 doc=... -->)
    .replace(/<!--[\s\S]*?-->/g, '')
    // Strip dangerous container elements completely
    .replace(/<(script|style|iframe|object|embed|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    // Convert block/line breaks into readable newlines
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|article|tr)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '- ')
    // Strip any remaining tags
    .replace(/<[^>]+>/g, '')

  text = decodeBasicEntities(text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return text
}

/**
 * Build a strict payload for POST /api/zotero/local/import matching
 * backend `ZoteroLocalImportRequest` (`extra="forbid"`).
 */
export function buildLocalImportPayload({ selectedCollectionKeys = [], importAll = false, fetchPdfs = true } = {}) {
  const deduped = []
  const seen = new Set()
  for (const key of selectedCollectionKeys || []) {
    const cleaned = String(key ?? '').trim()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    deduped.push(cleaned)
  }
  return {
    collection_keys: importAll || deduped.length === 0 ? null : deduped,
    fetch_pdfs: Boolean(fetchPdfs),
  }
}

/**
 * Order flat local Zotero collections into a cycle-safe depth-first tree list.
 */
export function orderLocalCollectionsTree(collections = []) {
  const valid = (Array.isArray(collections) ? collections : [])
    .filter(col => col && typeof col === 'object' && String(col.key || '').trim())
    .map(col => ({
      key: String(col.key).trim(),
      name: String(col.name || col.key).trim(),
      parent_collection: col.parent_collection ? String(col.parent_collection).trim() : null,
      num_items: Number(col.num_items || 0),
    }))

  const byKey = new Map(valid.map(col => [col.key, col]))
  const childrenByParent = new Map()
  const roots = []

  for (const col of valid) {
    if (col.parent_collection && col.parent_collection !== col.key && byKey.has(col.parent_collection)) {
      const list = childrenByParent.get(col.parent_collection) || []
      list.push(col)
      childrenByParent.set(col.parent_collection, list)
    } else {
      roots.push(col)
    }
  }

  const sortByName = list => list.sort((a, b) => a.name.localeCompare(b.name))
  sortByName(roots)
  for (const list of childrenByParent.values()) sortByName(list)

  const ordered = []
  const visited = new Set()

  function visit(col, depth) {
    if (visited.has(col.key)) return
    visited.add(col.key)
    ordered.push({ ...col, depth })
    const children = childrenByParent.get(col.key) || []
    for (const child of children) {
      visit(child, Math.min(depth + 1, 6))
    }
  }

  for (const root of roots) visit(root, 0)
  // Include any cycle members that were not reachable from a root
  for (const col of valid) {
    if (!visited.has(col.key)) visit(col, 0)
  }

  return ordered
}

/**
 * Safely parse `connection.last_error` (JSON string or plain message) for localized display.
 */
export function parseSyncErrorCode(lastError) {
  if (!lastError) return null
  if (typeof lastError === 'object') {
    const code = typeof lastError.code === 'string' && lastError.code.trim() ? lastError.code.trim() : null
    const params = lastError.params && typeof lastError.params === 'object' ? { ...lastError.params } : {}
    if (lastError.backoff_seconds !== undefined && params.backoff_seconds === undefined) {
      params.backoff_seconds = lastError.backoff_seconds
    }
    const fallback = String(lastError.fallback || lastError.message || lastError.detail || '').trim()
    return { code, params, fallback }
  }
  const raw = String(lastError).trim()
  if (!raw) return null
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        return parseSyncErrorCode(parsed)
      }
    } catch {
      // Fall through to plain message
    }
  }
  return { code: null, params: {}, fallback: raw }
}
