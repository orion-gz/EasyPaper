import { applyLanguageAttributes, errorMessage, formatDate, formatNumber, parseApiError, t } from './i18n.js'
import { invalidateLibraryGetCache } from './library.js'
import { syncSelectValue } from './uiScale.js'
import {
  buildLocalImportPayload,
  buildZoteroConnectionPayload,
  computeFieldEditDiffRows,
  extractConflictNotePreview,
  orderLocalCollectionsTree,
  parseSyncErrorCode,
} from './zoteroHelpers.js'

const API_BASE = '/api/zotero'
const DIGITS_RE = /^[0-9]+$/
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

async function zoteroFetch(path, options = {}) {
  const { method = 'GET', body = null } = options
  const init = { method, cache: 'no-store', headers: {} }
  if (body !== null) {
    init.headers['Content-Type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(`${API_BASE}${path}`, init)
  if (!res.ok) {
    const payload = await res.json().catch(() => null)
    const err = parseApiError(payload, t('errors:unknown'))
    err.status = res.status
    err.code = payload?.detail?.code || payload?.code || null
    throw err
  }
  return res.json()
}

function getConflictFieldLabel(field) {
  const labels = {
    title: t('settings:zotero.conflicts.fieldTitle'),
    authors: t('settings:zotero.conflicts.fieldAuthors'),
    year: t('settings:zotero.conflicts.fieldYear'),
    venue: t('settings:zotero.conflicts.fieldVenue'),
    booktitle: t('settings:zotero.conflicts.fieldBooktitle'),
    journal: t('settings:zotero.conflicts.fieldJournal'),
    volume: t('settings:zotero.conflicts.fieldVolume'),
    issue: t('settings:zotero.conflicts.fieldIssue'),
    pages: t('settings:zotero.conflicts.fieldPages'),
    publisher: t('settings:zotero.conflicts.fieldPublisher'),
    doi: t('settings:zotero.conflicts.fieldDoi'),
    arxiv_id: t('settings:zotero.conflicts.fieldArxiv'),
    url: t('settings:zotero.conflicts.fieldUrl'),
    entry_type: t('settings:zotero.conflicts.fieldEntryType'),
    user_tags: t('settings:zotero.conflicts.fieldUserTags'),
    primary_collection_key: t('settings:zotero.conflicts.fieldCollection'),
  }
  return labels[field] || field
}

function getConflictKindLabel(kind) {
  const labels = {
    field_edit: t('settings:zotero.conflicts.kindFieldEdit'),
    note_edit: t('settings:zotero.conflicts.kindNoteEdit'),
    edit_vs_remote_delete: t('settings:zotero.conflicts.kindEditVsRemoteDelete'),
    edit_vs_local_delete: t('settings:zotero.conflicts.kindEditVsLocalDelete'),
  }
  return labels[kind] || kind
}

function formatZoteroError(errObj) {
  if (!errObj) return ''
  if (errObj.code) {
    return errorMessage({ code: errObj.code, params: errObj.params || {}, fallback: errObj.fallback || '' })
  }
  return errObj.fallback || t('errors:unknown')
}

function isElementVisible(el) {
  if (!el || el.hidden || el.classList.contains('hidden')) return false
  if (el.getAttribute('aria-hidden') === 'true') return false
  return el.getClientRects().length > 0
}

function defaultConnectionState() {
  return {
    configured: false,
    user_id: '',
    library_type: 'user',
    group_ids: [],
    allow_group_folder_push: false,
    enabled: false,
    auto_sync_interval_min: 15,
    remote_delete_policy: 'trash',
    local_delete_policy: 'unlink_only',
    prefer_local_api: true,
    sync_notes: true,
    sync_tags: true,
    sync_auto_tags: false,
    push_ai_tags: false,
    sync_collections: true,
    sync_pdfs: true,
    last_library_version: 0,
    group_versions: {},
    last_synced_at: null,
    last_status: null,
    last_error: null,
    backoff_until: null,
    updated_at: null,
    has_api_key: false,
    credential_storage: { available: true },
    local_api_available: false,
    delegated_to_remote: false,
    open_conflicts_count: 0,
  }
}

export function createZoteroSettingsController({
  setModalVisible,
  showToast,
  showConfirm,
  refreshLibrary,
  refreshPendingImports,
} = {}) {
  const root = document.getElementById('tab-integrations')
  if (!root) {
    return {
      refresh: async () => {},
      onTabActivated: async () => {},
      openConflictModal: async () => {},
      closeConflictModal: () => {},
    }
  }

  // Connection & status DOM elements
  const statusBadge = document.getElementById('zotero-connection-status-badge')
  const openConflictsBtn = document.getElementById('zotero-open-conflicts-btn')
  const openConflictsCountEl = document.getElementById('zotero-open-conflicts-count')
  const delegatedBanner = document.getElementById('zotero-delegated-banner')
  const storageNotice = document.getElementById('zotero-credential-storage-notice')
  const form = document.getElementById('zotero-connection-form')
  const userIdInput = document.getElementById('zotero-user-id')
  const apiKeyInput = document.getElementById('zotero-api-key')
  const apiKeyStatus = document.getElementById('zotero-api-key-status')
  const saveCredentialsCheckbox = document.getElementById('zotero-save-credentials')
  const testBtn = document.getElementById('zotero-test-btn')
  const testResultEl = document.getElementById('zotero-test-result')
  const enabledCheckbox = document.getElementById('zotero-enabled')
  const intervalSelect = document.getElementById('zotero-auto-sync-interval')

  // Group libraries DOM elements
  const loadGroupsBtn = document.getElementById('zotero-load-groups-btn')
  const groupsListEl = document.getElementById('zotero-groups-list')
  const allowGroupPushCheckbox = document.getElementById('zotero-allow-group-folder-push')

  // Content & tag sync toggles
  const syncCollectionsCheckbox = document.getElementById('zotero-sync-collections')
  const syncPdfsCheckbox = document.getElementById('zotero-sync-pdfs')
  const preferLocalApiCheckbox = document.getElementById('zotero-prefer-local-api')
  const syncNotesCheckbox = document.getElementById('zotero-sync-notes')
  const syncTagsCheckbox = document.getElementById('zotero-sync-tags')
  const syncAutoTagsCheckbox = document.getElementById('zotero-sync-auto-tags')
  const pushAiTagsCheckbox = document.getElementById('zotero-push-ai-tags')

  // Deletion policy selects
  const remoteDeleteSelect = document.getElementById('zotero-remote-delete-policy')
  const localDeleteSelect = document.getElementById('zotero-local-delete-policy')

  // Form action buttons & status summary
  const saveBtn = document.getElementById('zotero-save-btn')
  const syncNowBtn = document.getElementById('zotero-sync-now-btn')
  const disconnectBtn = document.getElementById('zotero-disconnect-btn')
  const formStatusEl = document.getElementById('zotero-form-status')
  const lastSyncMetaEl = document.getElementById('zotero-last-sync-meta')
  const syncSummaryEl = document.getElementById('zotero-sync-summary')

  // Zotero 7 Local API DOM elements
  const localUnavailableBanner = document.getElementById('zotero-local-unavailable-banner')
  const localControlsWrap = document.getElementById('zotero-local-controls')
  const localCheckBtn = document.getElementById('zotero-local-check-btn')
  const localStatusEl = document.getElementById('zotero-local-status')
  const localCollectionsWrap = document.getElementById('zotero-local-collections-wrap')
  const localSelectAllBtn = document.getElementById('zotero-local-select-all-btn')
  const localClearSelectionBtn = document.getElementById('zotero-local-clear-selection-btn')
  const localCollectionsListEl = document.getElementById('zotero-local-collections-list')
  const localFetchPdfsCheckbox = document.getElementById('zotero-local-fetch-pdfs')
  const localImportBtn = document.getElementById('zotero-local-import-btn')
  const localImportSummaryEl = document.getElementById('zotero-local-import-summary')

  // Conflict resolver modal DOM elements
  const conflictModal = document.getElementById('zotero-conflict-modal')
  const conflictCloseBtn = document.getElementById('zotero-conflict-close-btn')
  const conflictDoneBtn = document.getElementById('zotero-conflict-done-btn')
  const conflictCountBadge = document.getElementById('zotero-conflict-count-badge')
  const conflictListEl = document.getElementById('zotero-conflict-list')

  // Controller state
  let conn = defaultConnectionState()
  let discoveredGroups = []
  let selectedGroupIds = new Set()
  let localApiReachable = false
  let localCollections = []
  let selectedLocalCollectionKeys = new Set()
  let openConflicts = []
  const resolvingConflictIds = new Set()
  const conflictErrors = new Map()
  let saveCredentialsDirty = false
  let sessionSaveCredentialsPreference = null
  let lastSyncSummary = null
  let lastLocalImportSummary = null

  // Async session tokens & busy flags
  let refreshSessionToken = 0
  let testSessionToken = 0
  let syncInFlight = false
  let saveInFlight = false
  let disconnectInFlight = false
  let localCheckToken = 0
  let localImportInFlight = false
  let conflictModalSessionToken = 0
  let conflictReturnFocusEl = null

  function setInlineMessage(el, text, variant = '') {
    if (!el) return
    el.textContent = text || ''
    el.className = 'zotero-inline-status'
    if (!text) {
      el.classList.add('hidden')
      return
    }
    if (variant) el.classList.add(`is-${variant}`)
  }

  function ensureIntervalOption(value) {
    if (!intervalSelect) return
    const strVal = String(value)
    const exists = Array.from(intervalSelect.options).some(opt => opt.value === strVal)
    if (!exists && Number.isFinite(Number(value))) {
      const opt = document.createElement('option')
      opt.value = strVal
      opt.textContent = t('settings:zotero.intervalMinutes', { minutes: Number(value) })
      intervalSelect.appendChild(opt)
    }
  }

  function renderStatusBadge() {
    if (!statusBadge) return
    statusBadge.className = 'zotero-status-badge'
    if (conn.delegated_to_remote) {
      statusBadge.textContent = t('settings:zotero.statusDelegated')
      statusBadge.classList.add('is-info')
    } else if (!conn.configured) {
      statusBadge.textContent = t('settings:zotero.statusNotConfigured')
      statusBadge.classList.add('is-muted')
    } else if (conn.last_status === 'rate_limited') {
      statusBadge.textContent = t('settings:zotero.statusRateLimited')
      statusBadge.classList.add('is-warning')
    } else if (conn.last_status === 'error') {
      statusBadge.textContent = t('settings:zotero.statusError')
      statusBadge.classList.add('is-error')
    } else if (conn.enabled) {
      statusBadge.textContent = t('settings:zotero.statusConnected')
      statusBadge.classList.add('is-success')
    } else {
      statusBadge.textContent = t('settings:zotero.statusPaused')
      statusBadge.classList.add('is-info')
    }
  }

  function renderOpenConflictsBadge() {
    const count = Math.max(0, Number(conn.open_conflicts_count || 0))
    if (openConflictsCountEl) openConflictsCountEl.textContent = String(count)
    if (openConflictsBtn) {
      openConflictsBtn.classList.toggle('hidden', count === 0)
      openConflictsBtn.disabled = Boolean(conn.delegated_to_remote)
    }
    if (conflictCountBadge) conflictCountBadge.textContent = String(count)
    if (count === 0 && syncSummaryEl) {
      syncSummaryEl.querySelector('.zotero-summary-conflicts-btn')?.remove()
    }
  }

  function renderCredentialStorageNotice() {
    if (!storageNotice) return
    const available = conn.credential_storage?.available !== false
    storageNotice.className = 'zotero-callout'
    if (!available) {
      storageNotice.classList.add('is-warning')
      storageNotice.textContent = t('settings:zotero.storageUnavailableWarning')
    } else {
      storageNotice.classList.add('is-info')
      storageNotice.textContent = t('settings:zotero.storageAvailableInfo')
    }
    storageNotice.classList.remove('hidden')

    if (saveCredentialsCheckbox) {
      if (!available) {
        saveCredentialsCheckbox.checked = false
        saveCredentialsCheckbox.disabled = true
      } else {
        saveCredentialsCheckbox.disabled = Boolean(conn.delegated_to_remote)
      }
    }
  }

  function renderApiKeyState({ clearInput = true } = {}) {
    if (!apiKeyInput) return
    // Security guarantee: NEVER prefill an existing secret.
    if (clearInput) {
      apiKeyInput.value = ''
    }
    if (conn.has_api_key) {
      apiKeyInput.dataset.i18nPlaceholder = 'settings:zotero.apiKeyKeepPlaceholder'
      apiKeyInput.placeholder = t('settings:zotero.apiKeyKeepPlaceholder')
      if (apiKeyStatus) {
        apiKeyStatus.textContent = t('settings:zotero.apiKeySaved')
        apiKeyStatus.classList.remove('hidden')
      }
    } else {
      apiKeyInput.dataset.i18nPlaceholder = 'settings:zotero.apiKeyPlaceholder'
      apiKeyInput.placeholder = t('settings:zotero.apiKeyPlaceholder')
      if (apiKeyStatus) {
        apiKeyStatus.textContent = ''
        apiKeyStatus.classList.add('hidden')
      }
    }
  }

  function renderLastSyncMeta() {
    if (!lastSyncMetaEl) return
    lastSyncMetaEl.replaceChildren()
    const parts = []
    if (conn.last_synced_at) {
      let formatted = conn.last_synced_at
      try {
        formatted = formatDate(conn.last_synced_at, { dateStyle: 'medium', timeStyle: 'short' })
      } catch {
        formatted = conn.last_synced_at
      }
      parts.push(t('settings:zotero.lastSyncedAt', { time: formatted }))
    } else {
      parts.push(t('settings:zotero.neverSynced'))
    }
    if (conn.backoff_until) {
      const backoffMs = Date.parse(conn.backoff_until)
      if (Number.isFinite(backoffMs) && backoffMs > Date.now()) {
        let backoffLabel = conn.backoff_until
        try {
          backoffLabel = formatDate(conn.backoff_until, { dateStyle: 'short', timeStyle: 'short' })
        } catch {
          backoffLabel = conn.backoff_until
        }
        parts.push(t('settings:zotero.backoffUntil', { time: backoffLabel }))
      }
    }
    const line = document.createElement('p')
    line.className = 'zotero-last-sync-line'
    line.textContent = parts.join(' · ')
    lastSyncMetaEl.appendChild(line)

    if (conn.last_error) {
      const parsedErr = parseSyncErrorCode(conn.last_error)
      const errLine = document.createElement('p')
      errLine.className = 'zotero-last-sync-error'
      errLine.textContent = t('settings:zotero.lastErrorPrefix', { message: formatZoteroError(parsedErr) })
      lastSyncMetaEl.appendChild(errLine)
    }
  }

  function renderGroupsList() {
    if (!groupsListEl) return
    groupsListEl.replaceChildren()
    const pushEnabled = Boolean(allowGroupPushCheckbox?.checked)
    const delegated = Boolean(conn.delegated_to_remote)

    const merged = []
    const seen = new Set()
    for (const grp of discoveredGroups) {
      const gid = String(grp.id || '').trim()
      if (!gid || seen.has(gid)) continue
      seen.add(gid)
      merged.push(grp)
    }
    for (const gid of selectedGroupIds) {
      if (!gid || seen.has(gid)) continue
      seen.add(gid)
      merged.push({ id: gid, name: t('settings:zotero.groupFallbackName', { id: gid }), num_items: null })
    }

    if (!merged.length) {
      const empty = document.createElement('p')
      empty.className = 'zotero-groups-empty'
      empty.textContent = t('settings:zotero.groupsEmpty')
      groupsListEl.appendChild(empty)
      return
    }

    for (const grp of merged) {
      const row = document.createElement('label')
      row.className = 'zotero-group-item'
      row.dataset.groupId = grp.id

      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.value = grp.id
      cb.checked = selectedGroupIds.has(grp.id)
      cb.disabled = delegated
      cb.addEventListener('change', () => {
        if (cb.checked) selectedGroupIds.add(grp.id)
        else selectedGroupIds.delete(grp.id)
      })

      const nameSpan = document.createElement('span')
      nameSpan.className = 'zotero-group-name'
      nameSpan.textContent = grp.name
      applyLanguageAttributes(nameSpan, null, { autoDir: true })

      const metaSpan = document.createElement('span')
      metaSpan.className = 'zotero-group-meta'
      if (typeof grp.num_items === 'number') {
        metaSpan.textContent = t('settings:zotero.groupItemCount', { count: formatNumber(grp.num_items) })
      }

      const modeBadge = document.createElement('span')
      modeBadge.className = 'zotero-group-mode-badge' + (pushEnabled ? ' is-bidirectional' : '')
      modeBadge.textContent = pushEnabled
        ? t('settings:zotero.groupModeBidirectional')
        : t('settings:zotero.groupModePullOnly')

      row.append(cb, nameSpan, metaSpan, modeBadge)
      groupsListEl.appendChild(row)
    }
  }

  function updateMutationControlStates() {
    const delegated = Boolean(conn.delegated_to_remote)
    const storageAvailable = conn.credential_storage?.available !== false
    const localAvailable = Boolean(conn.local_api_available) && !delegated

    if (delegatedBanner) delegatedBanner.classList.toggle('hidden', !delegated)

    const formInputs = [
      userIdInput,
      apiKeyInput,
      enabledCheckbox,
      intervalSelect,
      allowGroupPushCheckbox,
      syncCollectionsCheckbox,
      syncPdfsCheckbox,
      syncNotesCheckbox,
      syncTagsCheckbox,
      syncAutoTagsCheckbox,
      pushAiTagsCheckbox,
      remoteDeleteSelect,
      localDeleteSelect,
    ]
    for (const el of formInputs) {
      if (!el) continue
      el.disabled = delegated
      el._customSelectPicker?.refresh()
    }
    if (saveCredentialsCheckbox) {
      saveCredentialsCheckbox.disabled = delegated || !storageAvailable
      if (!storageAvailable) saveCredentialsCheckbox.checked = false
    }
    if (preferLocalApiCheckbox) {
      preferLocalApiCheckbox.disabled = delegated || !conn.local_api_available
    }
    if (testBtn) testBtn.disabled = delegated
    if (loadGroupsBtn) loadGroupsBtn.disabled = delegated || !conn.has_api_key
    if (saveBtn) saveBtn.disabled = delegated || saveInFlight
    if (syncNowBtn) {
      syncNowBtn.disabled = delegated || syncInFlight || !conn.configured || !conn.has_api_key
    }
    if (disconnectBtn) {
      const canDisconnect = Boolean(conn.configured || conn.has_api_key)
      disconnectBtn.classList.toggle('hidden', !canDisconnect)
      disconnectBtn.disabled = delegated || disconnectInFlight
    }

    // Zotero 7 Local API panel state
    if (localUnavailableBanner) localUnavailableBanner.classList.toggle('hidden', Boolean(conn.local_api_available))
    if (localControlsWrap) localControlsWrap.classList.toggle('is-disabled', !localAvailable)
    if (localCheckBtn) localCheckBtn.disabled = !localAvailable
    if (localFetchPdfsCheckbox) localFetchPdfsCheckbox.disabled = !localAvailable
    if (localSelectAllBtn) localSelectAllBtn.disabled = !localAvailable || !localApiReachable || !localCollections.length
    if (localClearSelectionBtn) localClearSelectionBtn.disabled = !localAvailable || !localApiReachable || !localCollections.length
    if (localImportBtn) {
      localImportBtn.disabled = !localAvailable || !localApiReachable || localImportInFlight
    }
  }

  function applyConnectionToForm(nextConn, { preserveSaveCredentialsChoice = false, clearApiKeyInput = true } = {}) {
    conn = { ...defaultConnectionState(), ...(nextConn || {}) }
    selectedGroupIds = new Set((conn.group_ids || []).map(g => String(g).trim()).filter(Boolean))

    if (userIdInput) userIdInput.value = conn.user_id || ''
    renderApiKeyState({ clearInput: clearApiKeyInput })

    const storageAvailable = conn.credential_storage?.available !== false
    if (!storageAvailable) {
      sessionSaveCredentialsPreference = null
      saveCredentialsDirty = false
      if (saveCredentialsCheckbox) saveCredentialsCheckbox.checked = false
    } else if (saveCredentialsCheckbox) {
      if (sessionSaveCredentialsPreference !== null) {
        saveCredentialsCheckbox.checked = sessionSaveCredentialsPreference
      } else if (!preserveSaveCredentialsChoice) {
        saveCredentialsCheckbox.checked = true
      }
    }

    if (enabledCheckbox) enabledCheckbox.checked = Boolean(conn.enabled)
    ensureIntervalOption(conn.auto_sync_interval_min)
    if (intervalSelect) syncSelectValue(intervalSelect, String(conn.auto_sync_interval_min ?? 15))

    if (allowGroupPushCheckbox) allowGroupPushCheckbox.checked = Boolean(conn.allow_group_folder_push)
    if (syncCollectionsCheckbox) syncCollectionsCheckbox.checked = Boolean(conn.sync_collections)
    if (syncPdfsCheckbox) syncPdfsCheckbox.checked = Boolean(conn.sync_pdfs)
    if (preferLocalApiCheckbox) preferLocalApiCheckbox.checked = Boolean(conn.prefer_local_api)
    if (syncNotesCheckbox) syncNotesCheckbox.checked = Boolean(conn.sync_notes)
    if (syncTagsCheckbox) syncTagsCheckbox.checked = Boolean(conn.sync_tags)
    if (syncAutoTagsCheckbox) syncAutoTagsCheckbox.checked = Boolean(conn.sync_auto_tags)
    if (pushAiTagsCheckbox) pushAiTagsCheckbox.checked = Boolean(conn.push_ai_tags)

    if (remoteDeleteSelect) syncSelectValue(remoteDeleteSelect, conn.remote_delete_policy || 'trash')
    if (localDeleteSelect) syncSelectValue(localDeleteSelect, conn.local_delete_policy || 'unlink_only')

    if (!conn.local_api_available) {
      localApiReachable = false
      localCollections = []
      selectedLocalCollectionKeys.clear()
      renderLocalCollections()
    }

    renderStatusBadge()
    renderOpenConflictsBadge()
    renderCredentialStorageNotice()
    renderLastSyncMeta()
    renderGroupsList()
    updateMutationControlStates()
  }

  function renderSyncSummary(summary) {
    lastSyncSummary = summary || null
    if (!syncSummaryEl) return
    syncSummaryEl.replaceChildren()
    if (!summary) {
      syncSummaryEl.classList.add('hidden')
      return
    }

    const title = document.createElement('div')
    title.className = 'zotero-summary-title'
    title.textContent = t('settings:zotero.syncSummaryTitle')
    syncSummaryEl.appendChild(title)

    const grid = document.createElement('div')
    grid.className = 'zotero-summary-metrics'
    const metrics = [
      ['pulled', t('settings:zotero.metricPulled'), Number(summary.pulled || 0)],
      ['pushed', t('settings:zotero.metricPushed'), Number(summary.pushed || 0)],
      ['merged', t('settings:zotero.metricMerged'), Number(summary.merged || 0)],
      ['pending_pdfs', t('settings:zotero.metricPendingPdfs'), Number(summary.pending_pdfs || 0)],
      ['conflicts_opened', t('settings:zotero.metricConflicts'), Number(summary.conflicts_opened || 0)],
      ['excluded_local_only', t('settings:zotero.metricExcludedLocalOnly'), Number(summary.excluded_local_only || 0)],
    ]
    for (const [key, label, val] of metrics) {
      const cell = document.createElement('div')
      cell.className = 'zotero-summary-metric'
      cell.dataset.metric = key
      if (key === 'conflicts_opened' && val > 0) cell.classList.add('is-warning')
      if (key === 'excluded_local_only' && val > 0) cell.classList.add('is-privacy')

      const valEl = document.createElement('strong')
      valEl.textContent = formatNumber(val)
      const labelEl = document.createElement('span')
      labelEl.textContent = label
      cell.append(valEl, labelEl)
      grid.appendChild(cell)
    }
    syncSummaryEl.appendChild(grid)

    if (Array.isArray(summary.errors) && summary.errors.length > 0) {
      const errList = document.createElement('ul')
      errList.className = 'zotero-summary-errors'
      for (const item of summary.errors) {
        const li = document.createElement('li')
        li.textContent = formatZoteroError(parseSyncErrorCode(item))
        errList.appendChild(li)
      }
      syncSummaryEl.appendChild(errList)
    }

    if (Number(summary.conflicts_opened || 0) > 0 || Number(conn.open_conflicts_count || 0) > 0) {
      const resolveBtn = document.createElement('button')
      resolveBtn.type = 'button'
      resolveBtn.className = 'btn btn-secondary zotero-summary-conflicts-btn'
      resolveBtn.textContent = t('settings:zotero.reviewConflictsBtn')
      resolveBtn.addEventListener('click', () => {
        void openConflictModal(resolveBtn)
      })
      syncSummaryEl.appendChild(resolveBtn)
    }

    syncSummaryEl.classList.remove('hidden')
  }

  function renderLocalCollections() {
    if (!localCollectionsListEl) return
    localCollectionsListEl.replaceChildren()
    const delegated = Boolean(conn.delegated_to_remote)
    const disabled = !conn.local_api_available || !localApiReachable || delegated

    if (localCollectionsWrap) {
      localCollectionsWrap.classList.toggle('hidden', !localApiReachable)
    }

    if (!localApiReachable) {
      updateLocalImportButtonLabel()
      return
    }

    const ordered = orderLocalCollectionsTree(localCollections)
    if (!ordered.length) {
      const empty = document.createElement('p')
      empty.className = 'zotero-groups-empty'
      empty.textContent = t('settings:zotero.localCollectionsEmpty')
      localCollectionsListEl.appendChild(empty)
      updateLocalImportButtonLabel()
      return
    }

    for (const col of ordered) {
      const row = document.createElement('label')
      row.className = 'zotero-local-collection-item'
      row.dataset.collectionKey = col.key
      row.style.paddingLeft = `${10 + col.depth * 18}px`

      const cb = document.createElement('input')
      cb.type = 'checkbox'
      cb.value = col.key
      cb.checked = selectedLocalCollectionKeys.has(col.key)
      cb.disabled = disabled
      cb.addEventListener('change', () => {
        if (cb.checked) selectedLocalCollectionKeys.add(col.key)
        else selectedLocalCollectionKeys.delete(col.key)
        updateLocalImportButtonLabel()
      })

      const nameEl = document.createElement('span')
      nameEl.className = 'zotero-group-name'
      nameEl.textContent = col.name
      applyLanguageAttributes(nameEl, null, { autoDir: true })

      const countEl = document.createElement('span')
      countEl.className = 'zotero-group-meta'
      countEl.textContent = t('settings:zotero.groupItemCount', { count: formatNumber(col.num_items) })

      row.append(cb, nameEl, countEl)
      localCollectionsListEl.appendChild(row)
    }
    updateLocalImportButtonLabel()
  }

  function updateLocalImportButtonLabel() {
    if (!localImportBtn) return
    if (localImportInFlight) {
      localImportBtn.textContent = t('settings:zotero.localImporting')
      return
    }
    const count = selectedLocalCollectionKeys.size
    localImportBtn.textContent = count > 0
      ? t('settings:zotero.localImportSelectedBtn', { count: formatNumber(count) })
      : t('settings:zotero.localImportAllBtn')
  }

  function renderLocalImportSummary(summary) {
    lastLocalImportSummary = summary || null
    if (!localImportSummaryEl) return
    localImportSummaryEl.replaceChildren()
    if (!summary) {
      localImportSummaryEl.classList.add('hidden')
      return
    }
    const title = document.createElement('div')
    title.className = 'zotero-summary-title'
    title.textContent = t('settings:zotero.localImportSummaryTitle')
    localImportSummaryEl.appendChild(title)

    const grid = document.createElement('div')
    grid.className = 'zotero-summary-metrics'
    const metrics = [
      ['imported', t('settings:zotero.metricImported'), Number(summary.imported || 0)],
      ['merged', t('settings:zotero.metricMerged'), Number(summary.merged || 0)],
      ['pending_pdfs', t('settings:zotero.metricPendingPdfs'), Number(summary.pending_pdfs || 0)],
      ['collections_synced', t('settings:zotero.metricCollectionsSynced'), Number(summary.collections_synced || 0)],
    ]
    for (const [key, label, val] of metrics) {
      const cell = document.createElement('div')
      cell.className = 'zotero-summary-metric'
      cell.dataset.metric = key
      const valEl = document.createElement('strong')
      valEl.textContent = formatNumber(val)
      const labelEl = document.createElement('span')
      labelEl.textContent = label
      cell.append(valEl, labelEl)
      grid.appendChild(cell)
    }
    localImportSummaryEl.appendChild(grid)

    if (Array.isArray(summary.errors) && summary.errors.length > 0) {
      const errList = document.createElement('ul')
      errList.className = 'zotero-summary-errors'
      for (const item of summary.errors) {
        const li = document.createElement('li')
        li.textContent = formatZoteroError(parseSyncErrorCode(item))
        errList.appendChild(li)
      }
      localImportSummaryEl.appendChild(errList)
    }

    localImportSummaryEl.classList.remove('hidden')
  }

  async function refresh({ silent = false, clearApiKeyInput = false } = {}) {
    const token = ++refreshSessionToken
    try {
      const data = await zoteroFetch('/connection')
      if (token !== refreshSessionToken) return
      applyConnectionToForm(data, { clearApiKeyInput })
    } catch (err) {
      if (token !== refreshSessionToken) return
      if (!silent) {
        setInlineMessage(formStatusEl, err?.message || t('errors:unknown'), 'error')
      }
    }
  }

  async function handleTestConnection() {
    if (conn.delegated_to_remote) return
    const token = ++testSessionToken
    const inlineKey = String(apiKeyInput?.value || '').trim()
    if (!inlineKey && !conn.has_api_key) {
      setInlineMessage(testResultEl, t('settings:zotero.apiKeyRequiredToTest'), 'error')
      apiKeyInput?.focus()
      return
    }
    if (testBtn) testBtn.disabled = true
    setInlineMessage(testResultEl, t('settings:zotero.testingConnection'), 'info')
    try {
      const body = inlineKey ? { api_key: inlineKey } : {}
      const result = await zoteroFetch('/test', { method: 'POST', body })
      if (token !== testSessionToken) return
      if (result.user_id && userIdInput) {
        userIdInput.value = String(result.user_id)
      }
      discoveredGroups = Array.isArray(result.groups) ? result.groups : []
      renderGroupsList()
      const label = result.username
        ? t('settings:zotero.testSuccessUser', { username: result.username, userId: result.user_id || '' })
        : t('settings:zotero.testSuccessId', { userId: result.user_id || '' })
      setInlineMessage(testResultEl, label, 'success')
    } catch (err) {
      if (token !== testSessionToken) return
      setInlineMessage(testResultEl, err?.message || t('errors:unknown'), 'error')
    } finally {
      if (token === testSessionToken && testBtn) {
        testBtn.disabled = Boolean(conn.delegated_to_remote)
      }
    }
  }

  async function handleLoadGroups() {
    if (conn.delegated_to_remote || !conn.has_api_key) return
    const token = ++testSessionToken
    if (loadGroupsBtn) loadGroupsBtn.disabled = true
    try {
      const result = await zoteroFetch('/groups')
      if (token !== testSessionToken) return
      discoveredGroups = Array.isArray(result.groups) ? result.groups : []
      renderGroupsList()
      showToast?.(t('settings:zotero.groupsLoaded', { count: discoveredGroups.length }), 'success')
    } catch (err) {
      if (token !== testSessionToken) return
      showToast?.(err?.message || t('errors:unknown'), 'error')
    } finally {
      if (token === testSessionToken && loadGroupsBtn) {
        loadGroupsBtn.disabled = Boolean(conn.delegated_to_remote) || !conn.has_api_key
      }
    }
  }

  async function handleSaveConnection(event) {
    event.preventDefault()
    if (conn.delegated_to_remote || saveInFlight) return

    const userId = String(userIdInput?.value || '').trim()
    if (!userId || !DIGITS_RE.test(userId)) {
      setInlineMessage(formStatusEl, t('settings:zotero.invalidUserId'), 'error')
      userIdInput?.focus()
      return
    }

    const storageAvailable = conn.credential_storage?.available !== false
    const payload = buildZoteroConnectionPayload(
      {
        user_id: userId,
        api_key: apiKeyInput?.value || '',
        save_credentials: Boolean(saveCredentialsCheckbox?.checked),
        group_ids: Array.from(selectedGroupIds),
        allow_group_folder_push: Boolean(allowGroupPushCheckbox?.checked),
        enabled: Boolean(enabledCheckbox?.checked),
        auto_sync_interval_min: intervalSelect?.value || '15',
        remote_delete_policy: remoteDeleteSelect?.value || 'trash',
        local_delete_policy: localDeleteSelect?.value || 'unlink_only',
        prefer_local_api: Boolean(preferLocalApiCheckbox?.checked),
        sync_notes: Boolean(syncNotesCheckbox?.checked),
        sync_tags: Boolean(syncTagsCheckbox?.checked),
        sync_auto_tags: Boolean(syncAutoTagsCheckbox?.checked),
        push_ai_tags: Boolean(pushAiTagsCheckbox?.checked),
        sync_collections: Boolean(syncCollectionsCheckbox?.checked),
        sync_pdfs: Boolean(syncPdfsCheckbox?.checked),
      },
      {
        credentialStorageAvailable: storageAvailable,
        saveCredentialsDirty,
      },
    )

    const token = ++refreshSessionToken
    saveInFlight = true
    updateMutationControlStates()
    setInlineMessage(formStatusEl, t('settings:zotero.saving'), 'info')

    try {
      const updated = await zoteroFetch('/connection', { method: 'PUT', body: payload })
      if (token !== refreshSessionToken) return
      saveCredentialsDirty = false
      applyConnectionToForm(updated, { preserveSaveCredentialsChoice: true })
      setInlineMessage(formStatusEl, t('settings:zotero.saved'), 'success')
      showToast?.(t('settings:zotero.saved'), 'success')
    } catch (err) {
      if (token !== refreshSessionToken) return
      setInlineMessage(formStatusEl, err?.message || t('errors:unknown'), 'error')
      showToast?.(err?.message || t('errors:unknown'), 'error')
    } finally {
      saveInFlight = false
      updateMutationControlStates()
    }
  }

  async function handleSyncNow() {
    if (conn.delegated_to_remote || syncInFlight || !conn.configured || !conn.has_api_key) return
    const syncToken = ++refreshSessionToken
    syncInFlight = true
    updateMutationControlStates()
    if (syncNowBtn) syncNowBtn.textContent = t('settings:zotero.syncingNow')
    setInlineMessage(formStatusEl, '', '')

    try {
      const summary = await zoteroFetch('/sync', { method: 'POST', body: { dry_run: false, force: false } })
      if (syncToken !== refreshSessionToken) return
      // Refresh connection state (last_synced_at, open_conflicts_count, backoff_until)
      try {
        const refreshedConn = await zoteroFetch('/connection')
        if (syncToken !== refreshSessionToken) return
        applyConnectionToForm(refreshedConn, { preserveSaveCredentialsChoice: true, clearApiKeyInput: false })
      } catch {
        if (syncToken !== refreshSessionToken) return
        // Still render sync summary even if connection refresh fails
        conn.open_conflicts_count = Math.max(Number(conn.open_conflicts_count || 0), Number(summary.conflicts_opened || 0))
        renderOpenConflictsBadge()
      }
      renderSyncSummary(summary)
      invalidateLibraryGetCache()
      await refreshLibrary?.()
      await refreshPendingImports?.({ silent: true })

      const hasErrors = Array.isArray(summary.errors) && summary.errors.length > 0
      showToast?.(
        hasErrors ? t('settings:zotero.syncCompletedWithWarnings') : t('settings:zotero.syncCompleted'),
        hasErrors ? 'warning' : 'success',
      )
    } catch (err) {
      if (syncToken !== refreshSessionToken) return
      setInlineMessage(formStatusEl, err?.message || t('errors:unknown'), 'error')
      showToast?.(err?.message || t('errors:unknown'), 'error')
    } finally {
      syncInFlight = false
      if (syncNowBtn) syncNowBtn.textContent = t('settings:zotero.syncNowBtn')
      updateMutationControlStates()
    }
  }

  async function handleDisconnect() {
    if (conn.delegated_to_remote || disconnectInFlight) return
    const confirmed = await showConfirm?.(t('settings:zotero.disconnectConfirmMessage'), {
      title: t('settings:zotero.disconnectConfirmTitle'),
      confirmText: t('settings:zotero.disconnectBtn'),
      cancelText: t('common:legacy.ui.0701'),
      danger: true,
    })
    if (!confirmed) return

    const token = ++refreshSessionToken
    testSessionToken += 1
    localCheckToken += 1
    disconnectInFlight = true
    updateMutationControlStates()
    try {
      await zoteroFetch('/connection?unlink=false', { method: 'DELETE' })
      if (token !== refreshSessionToken) return
      discoveredGroups = []
      selectedGroupIds.clear()
      sessionSaveCredentialsPreference = null
      saveCredentialsDirty = false
      renderSyncSummary(null)
      setInlineMessage(testResultEl, '', '')
      const refreshed = await zoteroFetch('/connection').catch(() => defaultConnectionState())
      if (token !== refreshSessionToken) return
      applyConnectionToForm(refreshed)
      setInlineMessage(formStatusEl, t('settings:zotero.disconnected'), 'info')
      showToast?.(t('settings:zotero.disconnected'), 'success')
    } catch (err) {
      if (token !== refreshSessionToken) return
      setInlineMessage(formStatusEl, err?.message || t('errors:unknown'), 'error')
      showToast?.(err?.message || t('errors:unknown'), 'error')
    } finally {
      disconnectInFlight = false
      updateMutationControlStates()
    }
  }

  async function handleCheckLocalZotero() {
    if (!conn.local_api_available || conn.delegated_to_remote) return
    const token = ++localCheckToken
    if (localCheckBtn) localCheckBtn.disabled = true
    setInlineMessage(localStatusEl, t('settings:zotero.localChecking'), 'info')

    try {
      const status = await zoteroFetch('/local/status')
      if (token !== localCheckToken) return
      if (status.available) {
        localApiReachable = true
        const versionText = status.zotero_version
          ? t('settings:zotero.localConnectedVersion', { version: status.zotero_version })
          : t('settings:zotero.localConnected')
        setInlineMessage(localStatusEl, versionText, 'success')
        const colsRes = await zoteroFetch('/local/collections')
        if (token !== localCheckToken) return
        localCollections = Array.isArray(colsRes.collections) ? colsRes.collections : []
        const validKeys = new Set(localCollections.map(c => c.key))
        for (const k of Array.from(selectedLocalCollectionKeys)) {
          if (!validKeys.has(k)) selectedLocalCollectionKeys.delete(k)
        }
        renderLocalCollections()
      } else {
        localApiReachable = false
        localCollections = []
        selectedLocalCollectionKeys.clear()
        renderLocalCollections()
        const msg = status.reason === 'api_disabled'
          ? t('settings:zotero.localDisabledHint')
          : t('settings:zotero.localUnreachableHint')
        setInlineMessage(localStatusEl, msg, 'warning')
      }
    } catch (err) {
      if (token !== localCheckToken) return
      localApiReachable = false
      localCollections = []
      selectedLocalCollectionKeys.clear()
      renderLocalCollections()
      setInlineMessage(localStatusEl, err?.message || t('settings:zotero.localUnreachableHint'), 'error')
    } finally {
      if (token === localCheckToken) {
        updateMutationControlStates()
      }
    }
  }

  async function handleLocalImport() {
    if (!conn.local_api_available || !localApiReachable || conn.delegated_to_remote || localImportInFlight) return
    localImportInFlight = true
    updateMutationControlStates()
    updateLocalImportButtonLabel()

    try {
      const payload = buildLocalImportPayload({
        selectedCollectionKeys: Array.from(selectedLocalCollectionKeys),
        importAll: selectedLocalCollectionKeys.size === 0,
        fetchPdfs: Boolean(localFetchPdfsCheckbox?.checked),
      })
      const summary = await zoteroFetch('/local/import', { method: 'POST', body: payload })
      renderLocalImportSummary(summary)
      invalidateLibraryGetCache()
      await refreshLibrary?.()
      await refreshPendingImports?.({ silent: true })
      showToast?.(t('settings:zotero.localImportDone', { count: formatNumber(Number(summary.imported || 0)) }), 'success')
    } catch (err) {
      setInlineMessage(localStatusEl, err?.message || t('errors:unknown'), 'error')
      showToast?.(err?.message || t('errors:unknown'), 'error')
    } finally {
      localImportInFlight = false
      updateLocalImportButtonLabel()
      updateMutationControlStates()
    }
  }

  // ── Conflict Resolution Modal ──────────────────────────────────────────────

  function renderFieldEditBody(conflict) {
    const rows = computeFieldEditDiffRows(conflict)
    const tableWrap = document.createElement('div')
    tableWrap.className = 'zotero-diff-table-wrap'

    const table = document.createElement('table')
    table.className = 'zotero-diff-table'
    const thead = document.createElement('thead')
    const headRow = document.createElement('tr')
    for (const label of [
      t('settings:zotero.conflicts.colField'),
      t('settings:zotero.conflicts.colBase'),
      t('settings:zotero.conflicts.colLocal'),
      t('settings:zotero.conflicts.colRemote'),
    ]) {
      const th = document.createElement('th')
      th.scope = 'col'
      th.textContent = label
      headRow.appendChild(th)
    }
    thead.appendChild(headRow)
    table.appendChild(thead)

    const tbody = document.createElement('tbody')
    for (const row of rows) {
      const tr = document.createElement('tr')
      const fieldCell = document.createElement('th')
      fieldCell.scope = 'row'
      fieldCell.textContent = getConflictFieldLabel(row.field)

      const baseCell = document.createElement('td')
      baseCell.className = 'zotero-diff-base'
      baseCell.textContent = row.base
      applyLanguageAttributes(baseCell, null, { autoDir: true })

      const localCell = document.createElement('td')
      localCell.className = 'zotero-diff-local'
      localCell.textContent = row.local
      applyLanguageAttributes(localCell, null, { autoDir: true })

      const remoteCell = document.createElement('td')
      remoteCell.className = 'zotero-diff-remote'
      remoteCell.textContent = row.remote
      applyLanguageAttributes(remoteCell, null, { autoDir: true })

      tr.append(fieldCell, baseCell, localCell, remoteCell)
      tbody.appendChild(tr)
    }
    table.appendChild(tbody)
    tableWrap.appendChild(table)
    return tableWrap
  }

  function renderNoteEditBody(conflict) {
    const container = document.createElement('div')
    container.className = 'zotero-note-diff-container'

    const columns = document.createElement('div')
    columns.className = 'zotero-side-by-side'

    const localPane = document.createElement('div')
    localPane.className = 'zotero-side-pane is-local'
    const localTitle = document.createElement('h4')
    localTitle.textContent = t('settings:zotero.conflicts.colLocal')
    const localPre = document.createElement('pre')
    localPre.className = 'zotero-note-preview'
    localPre.textContent = extractConflictNotePreview(conflict.local || conflict.local_snapshot) || '—'
    applyLanguageAttributes(localPre, null, { autoDir: true })
    localPane.append(localTitle, localPre)

    const remotePane = document.createElement('div')
    remotePane.className = 'zotero-side-pane is-remote'
    const remoteTitle = document.createElement('h4')
    remoteTitle.textContent = t('settings:zotero.conflicts.colRemote')
    const remotePre = document.createElement('pre')
    remotePre.className = 'zotero-note-preview'
    remotePre.textContent = extractConflictNotePreview(conflict.remote || conflict.remote_snapshot) || '—'
    applyLanguageAttributes(remotePre, null, { autoDir: true })
    remotePane.append(remoteTitle, remotePre)

    columns.append(localPane, remotePane)

    const hint = document.createElement('p')
    hint.className = 'zotero-conflict-note-hint'
    hint.textContent = t('settings:zotero.conflicts.notePreservationHint')

    container.append(columns, hint)
    return container
  }

  function renderDeleteConflictBody(conflict) {
    const isRemoteDelete = conflict.conflict_kind === 'edit_vs_remote_delete'
    const columns = document.createElement('div')
    columns.className = 'zotero-side-by-side'

    const localPane = document.createElement('div')
    localPane.className = 'zotero-side-pane is-local'
    const localTitle = document.createElement('h4')
    localTitle.textContent = t('settings:zotero.conflicts.colLocal')
    const localDesc = document.createElement('p')
    localDesc.className = 'zotero-delete-summary'
    if (isRemoteDelete) {
      const localBib = (conflict.local || conflict.local_snapshot || {}).bibliography || {}
      const titleText = localBib.title || conflict.doc_title || conflict.local_id
      localDesc.textContent = t('settings:zotero.conflicts.localEditedSummary', { title: titleText })
    } else {
      localDesc.textContent = t('settings:zotero.conflicts.localTrashedSummary')
    }
    applyLanguageAttributes(localDesc, null, { autoDir: true })
    localPane.append(localTitle, localDesc)

    const remotePane = document.createElement('div')
    remotePane.className = 'zotero-side-pane is-remote'
    const remoteTitle = document.createElement('h4')
    remoteTitle.textContent = t('settings:zotero.conflicts.colRemote')
    const remoteDesc = document.createElement('p')
    remoteDesc.className = 'zotero-delete-summary'
    remoteDesc.textContent = isRemoteDelete
      ? t('settings:zotero.conflicts.remoteDeletedSummary')
      : t('settings:zotero.conflicts.remoteEditedSummary')
    remotePane.append(remoteTitle, remoteDesc)

    columns.append(localPane, remotePane)
    return columns
  }

  function buildResolutionActions(conflict) {
    const actions = document.createElement('div')
    actions.className = 'zotero-conflict-actions'
    const kind = conflict.conflict_kind
    const isBusy = resolvingConflictIds.has(conflict.id)

    const specs = []
    if (kind === 'field_edit') {
      specs.push(['keep_local', t('settings:zotero.conflicts.keepLocal'), 'btn-secondary'])
      specs.push(['keep_remote', t('settings:zotero.conflicts.keepRemote'), 'btn-primary'])
    } else if (kind === 'note_edit') {
      specs.push(['keep_local', t('settings:zotero.conflicts.keepLocal'), 'btn-secondary'])
      specs.push(['keep_remote', t('settings:zotero.conflicts.keepRemote'), 'btn-secondary'])
      specs.push(['keep_both', t('settings:zotero.conflicts.keepBoth'), 'btn-primary'])
    } else if (kind === 'edit_vs_remote_delete') {
      specs.push(['keep_local', t('settings:zotero.conflicts.keepLocalReupload'), 'btn-primary'])
      specs.push(['keep_remote', t('settings:zotero.conflicts.acceptRemoteDelete'), 'btn-danger-outline'])
    } else {
      specs.push(['keep_local', t('settings:zotero.conflicts.deleteInZotero'), 'btn-danger-outline'])
      specs.push(['keep_remote', t('settings:zotero.conflicts.keepRemoteRestore'), 'btn-primary'])
    }

    for (const [resolution, label, styleClass] of specs) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = `btn ${styleClass}`
      btn.dataset.resolution = resolution
      btn.textContent = label
      btn.disabled = Boolean(conn.delegated_to_remote) || isBusy
      btn.addEventListener('click', () => {
        void handleResolveConflict(conflict.id, resolution)
      })
      actions.appendChild(btn)
    }

    return actions
  }

  function focusNextConflictTarget(preferredIndex = 0) {
    if (!conflictModal || !conflictModal.classList.contains('is-visible')) return
    const cards = Array.from(conflictListEl?.querySelectorAll('.zotero-conflict-card') || [])
    if (cards.length > 0) {
      const boundedIdx = Math.max(0, Math.min(preferredIndex, cards.length - 1))
      const preferredBtn = cards[boundedIdx]?.querySelector('button[data-resolution]:not([disabled])')
      if (preferredBtn instanceof HTMLElement && isElementVisible(preferredBtn)) {
        preferredBtn.focus()
        return
      }
      const anyEnabledBtn = conflictListEl?.querySelector('button[data-resolution]:not([disabled])')
      if (anyEnabledBtn instanceof HTMLElement && isElementVisible(anyEnabledBtn)) {
        anyEnabledBtn.focus()
        return
      }
    }
    if (conflictCloseBtn && isElementVisible(conflictCloseBtn)) {
      conflictCloseBtn.focus()
    }
  }

  function renderConflictList() {
    if (!conflictListEl) return
    conflictListEl.replaceChildren()
    if (conflictCountBadge) conflictCountBadge.textContent = String(openConflicts.length)

    if (!openConflicts.length) {
      const empty = document.createElement('p')
      empty.className = 'zotero-conflict-empty'
      empty.textContent = t('settings:zotero.conflicts.empty')
      conflictListEl.appendChild(empty)
      return
    }

    for (const conflict of openConflicts) {
      const card = document.createElement('article')
      card.className = 'zotero-conflict-card'
      card.dataset.conflictId = conflict.id
      card.dataset.conflictKind = conflict.conflict_kind
      if (resolvingConflictIds.has(conflict.id)) {
        card.dataset.resolving = 'true'
      }

      const header = document.createElement('div')
      header.className = 'zotero-conflict-card-header'

      const titleWrap = document.createElement('div')
      titleWrap.className = 'zotero-conflict-card-title-wrap'
      const titleEl = document.createElement('h3')
      titleEl.className = 'zotero-conflict-card-title'
      titleEl.textContent = conflict.doc_title || conflict.local_id
      applyLanguageAttributes(titleEl, null, { autoDir: true })

      const metaLine = document.createElement('div')
      metaLine.className = 'zotero-conflict-card-meta'
      const kindBadge = document.createElement('span')
      kindBadge.className = 'zotero-conflict-kind-badge'
      kindBadge.textContent = getConflictKindLabel(conflict.conflict_kind)
      const libSpan = document.createElement('span')
      libSpan.className = 'zotero-conflict-lib-tag'
      libSpan.textContent = `${conflict.zotero_library} · ${conflict.zotero_key}`
      metaLine.append(kindBadge, libSpan)
      titleWrap.append(titleEl, metaLine)
      header.appendChild(titleWrap)
      card.appendChild(header)

      if (conflict.conflict_kind === 'field_edit') {
        card.appendChild(renderFieldEditBody(conflict))
      } else if (conflict.conflict_kind === 'note_edit') {
        card.appendChild(renderNoteEditBody(conflict))
      } else {
        card.appendChild(renderDeleteConflictBody(conflict))
      }

      const errMsg = conflictErrors.get(conflict.id) || ''
      const cardErrorEl = document.createElement('p')
      cardErrorEl.className = 'zotero-conflict-card-error' + (errMsg ? '' : ' hidden')
      cardErrorEl.setAttribute('role', 'alert')
      cardErrorEl.textContent = errMsg

      card.append(cardErrorEl, buildResolutionActions(conflict))
      conflictListEl.appendChild(card)
    }
  }

  async function handleResolveConflict(conflictId, resolution) {
    if (resolvingConflictIds.has(conflictId) || conn.delegated_to_remote) return
    const sessionToken = conflictModalSessionToken
    resolvingConflictIds.add(conflictId)
    conflictErrors.delete(conflictId)

    // Immediately disable this card's controls in-place without disturbing focus on sibling cards
    const liveCard = Array.from(conflictListEl?.querySelectorAll('.zotero-conflict-card') || [])
      .find(el => el.dataset.conflictId === conflictId)
    if (liveCard) {
      liveCard.dataset.resolving = 'true'
      for (const btn of liveCard.querySelectorAll('button[data-resolution]')) {
        btn.disabled = true
      }
      const errEl = liveCard.querySelector('.zotero-conflict-card-error')
      if (errEl) {
        errEl.textContent = ''
        errEl.classList.add('hidden')
      }
    }

    let resolvedSuccessfully = false
    try {
      await zoteroFetch(`/conflicts/${encodeURIComponent(conflictId)}/resolve`, {
        method: 'POST',
        body: { resolution },
      })
      if (sessionToken !== conflictModalSessionToken) return
      resolvedSuccessfully = true
      const removedIndex = openConflicts.findIndex(c => c.id === conflictId)
      const activeBefore = document.activeElement
      const activeConflictId = activeBefore?.closest?.('.zotero-conflict-card')?.dataset?.conflictId || null
      const activeResolution = activeBefore?.dataset?.resolution || null
      const activeWasInsideRemovedCard = activeConflictId === conflictId
      const activeWasDetachedOrOutside = !activeBefore || activeBefore === document.body || !conflictModal?.contains(activeBefore)

      resolvingConflictIds.delete(conflictId)
      conflictErrors.delete(conflictId)
      openConflicts = openConflicts.filter(c => c.id !== conflictId)
      conn.open_conflicts_count = openConflicts.length
      renderOpenConflictsBadge()
      renderConflictList()

      // Keep focus cleanly inside the modal after DOM replacement
      if (activeWasInsideRemovedCard || activeWasDetachedOrOutside) {
        focusNextConflictTarget(removedIndex >= 0 ? removedIndex : 0)
      } else if (activeConflictId && activeResolution) {
        const preservedBtn = Array.from(conflictListEl?.querySelectorAll('.zotero-conflict-card') || [])
          .find(el => el.dataset.conflictId === activeConflictId)
          ?.querySelector(`button[data-resolution="${activeResolution}"]:not([disabled])`)
        if (preservedBtn instanceof HTMLElement && isElementVisible(preservedBtn)) {
          preservedBtn.focus()
        } else {
          focusNextConflictTarget(removedIndex >= 0 ? removedIndex : 0)
        }
      } else if (!conflictModal?.contains(document.activeElement)) {
        focusNextConflictTarget(removedIndex >= 0 ? removedIndex : 0)
      }

      invalidateLibraryGetCache()
      showToast?.(t('settings:zotero.conflicts.resolvedToast'), 'success')
    } catch (err) {
      if (sessionToken !== conflictModalSessionToken) return
      const activeBefore = document.activeElement
      const activeConflictId = activeBefore?.closest?.('.zotero-conflict-card')?.dataset?.conflictId || null
      const activeResolution = activeBefore?.dataset?.resolution || null
      resolvingConflictIds.delete(conflictId)
      conflictErrors.set(conflictId, err?.message || t('errors:unknown'))
      renderConflictList()
      if (!conflictModal?.contains(document.activeElement)) {
        const preservedBtn = activeConflictId && activeResolution
          ? Array.from(conflictListEl?.querySelectorAll('.zotero-conflict-card') || [])
              .find(el => el.dataset.conflictId === activeConflictId)
              ?.querySelector(`button[data-resolution="${activeResolution}"]:not([disabled])`)
          : null
        if (preservedBtn instanceof HTMLElement && isElementVisible(preservedBtn)) {
          preservedBtn.focus()
        } else {
          const failedIdx = openConflicts.findIndex(c => c.id === conflictId)
          focusNextConflictTarget(failedIdx >= 0 ? failedIdx : 0)
        }
      }
    }

    if (resolvedSuccessfully) {
      try {
        await refreshLibrary?.()
      } catch {
        // Non-fatal: conflict is already resolved on the server; preserve success toast & UI state.
      }
    }
  }

  async function openConflictModal(triggerEl = null) {
    if (!conflictModal) return
    const sessionToken = ++conflictModalSessionToken
    resolvingConflictIds.clear()
    conflictErrors.clear()
    conflictReturnFocusEl = triggerEl || document.activeElement

    if (conflictListEl) {
      conflictListEl.replaceChildren()
      const loading = document.createElement('p')
      loading.className = 'zotero-conflict-loading'
      loading.textContent = t('settings:zotero.conflicts.loading')
      conflictListEl.appendChild(loading)
    }

    setModalVisible?.(conflictModal, true, conflictCloseBtn)

    try {
      const res = await zoteroFetch('/conflicts?status=open')
      if (sessionToken !== conflictModalSessionToken) return
      openConflicts = Array.isArray(res.conflicts) ? res.conflicts : []
      conn.open_conflicts_count = openConflicts.length
      renderOpenConflictsBadge()
      renderConflictList()
    } catch (err) {
      if (sessionToken !== conflictModalSessionToken) return
      if (conflictListEl) {
        conflictListEl.replaceChildren()
        const errEl = document.createElement('p')
        errEl.className = 'zotero-conflict-card-error'
        errEl.setAttribute('role', 'alert')
        errEl.textContent = err?.message || t('errors:unknown')
        conflictListEl.appendChild(errEl)
      }
    }
  }

  function closeConflictModal() {
    if (!conflictModal) return
    conflictModalSessionToken += 1
    resolvingConflictIds.clear()
    conflictErrors.clear()
    const savedReturnEl = conflictReturnFocusEl
    conflictReturnFocusEl = null
    setModalVisible?.(conflictModal, false)
    const resolveFocusTarget = () => {
      if (savedReturnEl && savedReturnEl.isConnected && isElementVisible(savedReturnEl)) {
        return savedReturnEl
      }
      if (openConflictsBtn && isElementVisible(openConflictsBtn)) return openConflictsBtn
      if (syncNowBtn && isElementVisible(syncNowBtn) && !syncNowBtn.disabled) return syncNowBtn
      return document.getElementById('settings-nav-integrations')
    }
    const restoreFocus = () => {
      if (conflictModal.classList.contains('is-visible')) return
      const target = resolveFocusTarget()
      if (target && typeof target.focus === 'function' && isElementVisible(target)) {
        target.focus()
      }
    }
    requestAnimationFrame(restoreFocus)
    window.setTimeout(() => {
      if (
        !conflictModal.classList.contains('is-visible') &&
        (document.activeElement === document.body || !document.activeElement || !isElementVisible(document.activeElement))
      ) {
        restoreFocus()
      }
    }, 320)
  }

  // Event bindings
  form?.addEventListener('submit', event => {
    void handleSaveConnection(event)
  })
  saveCredentialsCheckbox?.addEventListener('change', () => {
    saveCredentialsDirty = true
    sessionSaveCredentialsPreference = Boolean(saveCredentialsCheckbox.checked)
  })
  testBtn?.addEventListener('click', () => {
    void handleTestConnection()
  })
  loadGroupsBtn?.addEventListener('click', () => {
    void handleLoadGroups()
  })
  allowGroupPushCheckbox?.addEventListener('change', () => {
    renderGroupsList()
  })
  syncNowBtn?.addEventListener('click', () => {
    void handleSyncNow()
  })
  disconnectBtn?.addEventListener('click', () => {
    void handleDisconnect()
  })
  openConflictsBtn?.addEventListener('click', () => {
    void openConflictModal(openConflictsBtn)
  })

  localCheckBtn?.addEventListener('click', () => {
    void handleCheckLocalZotero()
  })
  localSelectAllBtn?.addEventListener('click', () => {
    for (const col of localCollections) selectedLocalCollectionKeys.add(col.key)
    renderLocalCollections()
  })
  localClearSelectionBtn?.addEventListener('click', () => {
    selectedLocalCollectionKeys.clear()
    renderLocalCollections()
  })
  localImportBtn?.addEventListener('click', () => {
    void handleLocalImport()
  })

  conflictCloseBtn?.addEventListener('click', closeConflictModal)
  conflictDoneBtn?.addEventListener('click', closeConflictModal)
  conflictModal?.addEventListener('click', event => {
    if (event.target === conflictModal) closeConflictModal()
  })

  document.addEventListener('keydown', event => {
    if (
      !conflictModal ||
      !conflictModal.classList.contains('is-visible') ||
      conflictModal.classList.contains('hidden')
    ) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeConflictModal()
      return
    }
    if (event.key !== 'Tab') return
    const focusable = Array.from(conflictModal.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isElementVisible)
    if (!focusable.length) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    const active = document.activeElement
    if (!conflictModal.contains(active)) {
      event.preventDefault()
      event.stopPropagation()
      ;(event.shiftKey ? last : first).focus()
      return
    }
    if (event.shiftKey && active === first) {
      event.preventDefault()
      event.stopPropagation()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault()
      event.stopPropagation()
      first.focus()
    }
  }, true)

  document.addEventListener('easypaper:locale-changed', () => {
    renderStatusBadge()
    renderCredentialStorageNotice()
    renderApiKeyState({ clearInput: false })
    renderLastSyncMeta()
    renderGroupsList()
    renderLocalCollections()
    if (lastSyncSummary) renderSyncSummary(lastSyncSummary)
    if (lastLocalImportSummary) renderLocalImportSummary(lastLocalImportSummary)
    if (conflictModal && !conflictModal.classList.contains('hidden')) {
      renderConflictList()
    }
  })

  return {
    refresh,
    onTabActivated: () => refresh({ silent: false }),
    openConflictModal,
    closeConflictModal,
  }
}
