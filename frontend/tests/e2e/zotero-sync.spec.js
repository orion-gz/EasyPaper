import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { gotoApp, mockBaseRoutes } from './helpers.js'

function makeConnection(overrides = {}) {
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
    ...overrides,
  }
}

test('Settings -> Integrations -> Zotero renders defaults, storage warning, remote local-API disable, test/save/disconnect flow', async ({ page }) => {
  let connState = makeConnection({
    configured: true,
    user_id: '123456',
    has_api_key: true,
    credential_storage: { available: false, reason: 'Configure secure credential storage to enable saving.' },
    local_api_available: false,
    delegated_to_remote: false,
  })
  let localApiProbed = false
  const putBodies = []
  let deleteUrl = null

  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/zotero/connection*', route => {
    const method = route.request().method()
    if (method === 'GET') {
      return route.fulfill({ json: connState })
    }
    if (method === 'PUT') {
      const body = route.request().postDataJSON()
      putBodies.push(body)
      connState = {
        ...connState,
        configured: true,
        user_id: body.user_id ?? connState.user_id,
        group_ids: body.group_ids ?? connState.group_ids,
        allow_group_folder_push: body.allow_group_folder_push ?? connState.allow_group_folder_push,
        enabled: body.enabled ?? connState.enabled,
        auto_sync_interval_min: body.auto_sync_interval_min ?? connState.auto_sync_interval_min,
        remote_delete_policy: body.remote_delete_policy ?? connState.remote_delete_policy,
        local_delete_policy: body.local_delete_policy ?? connState.local_delete_policy,
        sync_auto_tags: body.sync_auto_tags ?? connState.sync_auto_tags,
        push_ai_tags: body.push_ai_tags ?? connState.push_ai_tags,
        has_api_key: Boolean(body.api_key) || connState.has_api_key,
      }
      return route.fulfill({ json: connState })
    }
    if (method === 'DELETE') {
      deleteUrl = route.request().url()
      connState = makeConnection({
        credential_storage: connState.credential_storage,
        local_api_available: false,
      })
      return route.fulfill({ json: { deleted: true, unlinked: false } })
    }
    return route.fallback()
  })
  await page.route('**/api/zotero/test', route => route.fulfill({
    json: {
      ok: true,
      user_id: '777888',
      username: 'ada_researcher',
      access: { user: { library: true, write: true } },
      groups: [
        { id: '9001', name: 'Vision Lab', type: 'Private', num_items: 42 },
      ],
    },
  }))
  await page.route('**/api/zotero/local/**', route => {
    localApiProbed = true
    return route.fulfill({ status: 403, json: { detail: { code: 'zotero_local_unavailable_remote' } } })
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-integrations').click()
  await expect(page.locator('#tab-integrations')).toBeVisible()

  // API key field must NEVER prefill an existing secret, must show saved status badge,
  // and must preserve the "Leave blank to keep existing key" placeholder past i18n MutationObserver
  await expect(page.locator('#zotero-api-key')).toHaveValue('')
  await expect(page.locator('#zotero-api-key-status')).toBeVisible()
  await expect(page.locator('#zotero-api-key')).toHaveAttribute('placeholder', 'Leave blank to keep existing key')
  await page.waitForTimeout(50)
  await expect(page.locator('#zotero-api-key')).toHaveAttribute('placeholder', 'Leave blank to keep existing key')
  await expect(page.locator('#zotero-user-id')).toHaveValue('123456')

  // Credential storage unavailable warning shown and save_credentials disabled + unchecked
  await expect(page.locator('#zotero-credential-storage-notice')).toBeVisible()
  await expect(page.locator('#zotero-credential-storage-notice')).toHaveClass(/is-warning/)
  await expect(page.locator('#zotero-save-credentials')).toBeDisabled()
  await expect(page.locator('#zotero-save-credentials')).not.toBeChecked()

  // Opt-in toggles are all OFF by default; deletion policies have safe defaults
  await expect(page.locator('#zotero-allow-group-folder-push')).not.toBeChecked()
  await expect(page.locator('#zotero-sync-auto-tags')).not.toBeChecked()
  await expect(page.locator('#zotero-push-ai-tags')).not.toBeChecked()
  // Focusing a toggle's hidden checkbox must not scroll the dialog away under the next click.
  expect(await page.locator('#zotero-sync-auto-tags').evaluate(input => {
    input.focus()
    return input.closest('.settings-dialog').scrollTop
  })).toBe(0)
  await expect(page.locator('#zotero-remote-delete-policy')).toHaveValue('trash')
  await expect(page.locator('#zotero-local-delete-policy')).toHaveValue('unlink_only')

  // Local Zotero 7 import is disabled and never probed when local_api_available === false
  await expect(page.locator('#zotero-local-unavailable-banner')).toBeVisible()
  await expect(page.locator('#zotero-local-check-btn')).toBeDisabled()
  await expect(page.locator('#zotero-local-import-btn')).toBeDisabled()
  expect(localApiProbed).toBe(false)

  // Test connection verifies stored key, updates user_id, and lists Group Libraries with pull-only badge
  await page.locator('#zotero-test-btn').click()
  await expect(page.locator('#zotero-test-result')).toContainText('ada_researcher')
  await expect(page.locator('#zotero-user-id')).toHaveValue('777888')
  const groupRow = page.locator('#zotero-groups-list .zotero-group-item[data-group-id="9001"]')
  await expect(groupRow).toBeVisible()
  await expect(groupRow).toContainText('Vision Lab')
  await expect(groupRow.locator('.zotero-group-mode-badge')).toContainText(/pull-only/i)

  // Select group + enable sync_auto_tags and save WITHOUT entering api_key (must omit api_key)
  await groupRow.locator('input[type="checkbox"]').check()
  await page.locator('#zotero-sync-auto-tags').locator('..').click()
  await page.locator('#zotero-save-btn').click()
  await expect.poll(() => putBodies.length).toBe(1)
  expect(Object.hasOwn(putBodies[0], 'api_key')).toBe(false)
  expect(putBodies[0]).toMatchObject({
    user_id: '777888',
    save_credentials: false,
    group_ids: ['9001'],
    allow_group_folder_push: false,
    sync_auto_tags: true,
    push_ai_tags: false,
    remote_delete_policy: 'trash',
    local_delete_policy: 'unlink_only',
  })

  // Disconnect calls DELETE /api/zotero/connection
  await page.locator('#zotero-disconnect-btn').click()
  await page.locator('.custom-confirm-modal .confirm-btn').click()
  await expect.poll(() => deleteUrl).toContain('/api/zotero/connection')
  await expect(page.locator('#zotero-user-id')).toHaveValue('')
})

test('delegated_to_remote displays notice and disables local Zotero mutation controls', async ({ page }) => {
  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/zotero/connection*', route => route.fulfill({
    json: makeConnection({
      configured: true,
      user_id: '123456',
      has_api_key: true,
      local_api_available: false,
      delegated_to_remote: true,
    }),
  }))

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-integrations').click()

  await expect(page.locator('#zotero-delegated-banner')).toBeVisible()
  await expect(page.locator('#zotero-user-id')).toBeDisabled()
  await expect(page.locator('#zotero-api-key')).toBeDisabled()
  await expect(page.locator('#zotero-test-btn')).toBeDisabled()
  await expect(page.locator('#zotero-save-btn')).toBeDisabled()
  await expect(page.locator('#zotero-sync-now-btn')).toBeDisabled()
  await expect(page.locator('#zotero-disconnect-btn')).toBeDisabled()
  await expect(page.locator('#zotero-local-import-btn')).toBeDisabled()
})

test('Sync now shows structured summary including excluded_local_only and Conflict Resolver resolves all 4 conflict kinds safely', async ({ page }) => {
  let connState = makeConnection({
    configured: true,
    user_id: '555123',
    has_api_key: true,
    enabled: true,
    open_conflicts_count: 0,
  })
  let openConflicts = [
    {
      id: 'conf-field-1',
      entity_type: 'item',
      local_id: 'doc-1',
      doc_title: '<img src=x onerror="window.__xss=1">Attention Paper',
      zotero_library: 'user:555123',
      zotero_key: 'ITEM001',
      conflict_kind: 'field_edit',
      base: {
        bibliography: { title: 'Attention', venue: 'ArXiv', year: 2017 },
        user_tags: ['nlp'],
      },
      local: {
        bibliography: { title: 'Attention Is All You Need', venue: 'NeurIPS', year: 2017 },
        user_tags: ['nlp', 'core'],
      },
      remote: {
        bibliography: { title: 'Attention Is All You Need (Zotero)', venue: 'NIPS 2017', year: 2017 },
        user_tags: ['nlp', 'zotero-tag'],
      },
      status: 'open',
      resolution: null,
      created_at: '2026-12-21T05:00:00Z',
      resolved_at: null,
    },
    {
      id: 'conf-note-1',
      entity_type: 'note',
      local_id: 'doc-1',
      doc_title: 'Attention Paper',
      zotero_library: 'user:555123',
      zotero_key: 'NOTE001',
      conflict_kind: 'note_edit',
      base: { note_hash: 'h0' },
      local: { html: '<!-- easypaper-note:v1 doc=doc-1 --><div><p>EasyPaper local memo content</p></div>', hash: 'h1' },
      remote: {
        html: '<p>Zotero remote edit <script>window.__xss=2</script></p>',
        markdown: 'Zotero remote edit takeaway',
        hash: 'h2',
      },
      status: 'open',
      resolution: null,
      created_at: '2026-12-21T05:01:00Z',
      resolved_at: null,
    },
    {
      id: 'conf-rdel-1',
      entity_type: 'item',
      local_id: 'doc-2',
      doc_title: 'Deleted In Zotero Paper',
      zotero_library: 'user:555123',
      zotero_key: 'ITEM002',
      conflict_kind: 'edit_vs_remote_delete',
      base: { bibliography: { title: 'Deleted In Zotero Paper', year: 2024 } },
      local: { bibliography: { title: 'Deleted In Zotero Paper (Edited)', year: 2024 }, user_tags: ['important'] },
      remote: { deleted: true },
      status: 'open',
      resolution: null,
      created_at: '2026-12-21T05:02:00Z',
      resolved_at: null,
    },
    {
      id: 'conf-ldel-1',
      entity_type: 'item',
      local_id: 'doc-3',
      doc_title: 'Trashed Locally Paper',
      zotero_library: 'user:555123',
      zotero_key: 'ITEM003',
      conflict_kind: 'edit_vs_local_delete',
      base: { bibliography: { title: 'Trashed Locally Paper', year: 2025 } },
      local: { deleted: true },
      remote: { version_mismatch: true },
      status: 'open',
      resolution: null,
      created_at: '2026-12-21T05:03:00Z',
      resolved_at: null,
    },
  ]
  const resolvedCalls = []

  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/zotero/connection*', route => route.fulfill({ json: connState }))
  await page.route('**/api/zotero/sync', route => {
    connState = {
      ...connState,
      last_synced_at: '2026-12-21T05:10:00Z',
      last_status: 'ok',
      open_conflicts_count: openConflicts.length,
    }
    return route.fulfill({
      json: {
        pulled: 4,
        pushed: 2,
        merged: 1,
        pending_pdfs: 1,
        conflicts_opened: 4,
        excluded_local_only: 3,
        errors: [],
      },
    })
  })
  await page.route('**/api/zotero/conflicts?*', route => route.fulfill({
    json: { conflicts: openConflicts, count: openConflicts.length },
  }))
  await page.route('**/api/zotero/conflicts/*/resolve', route => {
    const id = route.request().url().split('/conflicts/')[1].split('/resolve')[0]
    const body = route.request().postDataJSON()
    resolvedCalls.push({ id, resolution: body.resolution })
    const found = openConflicts.find(c => c.id === id)
    openConflicts = openConflicts.filter(c => c.id !== id)
    connState = { ...connState, open_conflicts_count: openConflicts.length }
    return route.fulfill({
      json: { ...found, status: 'resolved', resolution: body.resolution, resolved_at: '2026-12-21T05:12:00Z' },
    })
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-integrations').click()

  // Trigger Sync now and verify structured summary including excluded_local_only and conflicts badge
  await page.locator('#zotero-sync-now-btn').click()
  const summary = page.locator('#zotero-sync-summary')
  await expect(summary).toBeVisible()
  await expect(summary.locator('[data-metric="pulled"]')).toContainText('4')
  await expect(summary.locator('[data-metric="pushed"]')).toContainText('2')
  await expect(summary.locator('[data-metric="merged"]')).toContainText('1')
  await expect(summary.locator('[data-metric="pending_pdfs"]')).toContainText('1')
  await expect(summary.locator('[data-metric="conflicts_opened"]')).toContainText('4')
  await expect(summary.locator('[data-metric="excluded_local_only"]')).toContainText('3')

  const openConflictsBtn = page.locator('#zotero-open-conflicts-btn')
  await expect(openConflictsBtn).toBeVisible()
  await expect(page.locator('#zotero-open-conflicts-count')).toHaveText('4')

  // Open Conflict Resolver modal & verify dialog accessibility, Tab focus trap, WCAG 2.2 AA & XSS safety
  await openConflictsBtn.click()
  const modal = page.locator('#zotero-conflict-modal')
  await expect(modal).toBeVisible()
  await expect(modal).toHaveAttribute('role', 'dialog')
  await expect(modal).toHaveAttribute('aria-modal', 'true')
  expect(await page.evaluate(() => window.__xss || 0)).toBe(0)

  // Verify keyboard Tab / Shift+Tab focus trap stays inside the conflict modal
  await page.locator('#zotero-conflict-close-btn').focus()
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('#zotero-conflict-done-btn')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.locator('#zotero-conflict-close-btn')).toBeFocused()

  // Run WCAG 2.2 AA automated accessibility scan on the open Conflict Resolver modal
  const conflictAxe = await new AxeBuilder({ page })
    .include('#zotero-conflict-modal')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(conflictAxe.violations).toEqual([])

  // Field edit conflict shows base / local / remote diff rows and only Keep EasyPaper / Keep Zotero
  const fieldCard = modal.locator('.zotero-conflict-card[data-conflict-id="conf-field-1"]')
  await expect(fieldCard).toContainText('Attention Is All You Need')
  await expect(fieldCard).toContainText('Attention Is All You Need (Zotero)')
  await expect(fieldCard).toContainText('ArXiv')
  await expect(fieldCard.locator('[data-resolution="keep_both"]')).toHaveCount(0)
  await fieldCard.locator('[data-resolution="keep_local"]').click()
  await expect(fieldCard).toHaveCount(0)

  // Focus must remain trapped inside the conflict modal (not dropped to document.body) after non-final resolution
  const activeTagAfterFirstResolve = await page.evaluate(() => ({
    inModal: Boolean(document.getElementById('zotero-conflict-modal')?.contains(document.activeElement)),
    isBody: document.activeElement === document.body,
  }))
  expect(activeTagAfterFirstResolve).toEqual({ inModal: true, isBody: false })
  await page.keyboard.press('Tab')
  const stillInModalAfterTab = await page.evaluate(() =>
    Boolean(document.getElementById('zotero-conflict-modal')?.contains(document.activeElement)),
  )
  expect(stillInModalAfterTab).toBe(true)

  // Note edit conflict shows preservation hint + Keep Both button
  const noteCard = modal.locator('.zotero-conflict-card[data-conflict-id="conf-note-1"]')
  await expect(noteCard).toContainText('EasyPaper local memo content')
  await expect(noteCard).toContainText('Zotero remote edit takeaway')
  await expect(noteCard.locator('.zotero-conflict-note-hint')).toBeVisible()
  await noteCard.locator('[data-resolution="keep_both"]').click()
  await expect(noteCard).toHaveCount(0)

  // Edit vs remote delete & edit vs local delete resolve cleanly
  const rdelCard = modal.locator('.zotero-conflict-card[data-conflict-id="conf-rdel-1"]')
  await rdelCard.locator('[data-resolution="keep_local"]').click()
  await expect(rdelCard).toHaveCount(0)

  const ldelCard = modal.locator('.zotero-conflict-card[data-conflict-id="conf-ldel-1"]')
  await ldelCard.locator('[data-resolution="keep_remote"]').click()
  await expect(ldelCard).toHaveCount(0)

  expect(resolvedCalls).toEqual([
    { id: 'conf-field-1', resolution: 'keep_local' },
    { id: 'conf-note-1', resolution: 'keep_both' },
    { id: 'conf-rdel-1', resolution: 'keep_local' },
    { id: 'conf-ldel-1', resolution: 'keep_remote' },
  ])
  await expect(modal.locator('.zotero-conflict-empty')).toBeVisible()
  await expect(openConflictsBtn).toBeHidden()

  // Escape closes conflict modal cleanly, keeps Settings modal open, and restores focus safely
  await page.keyboard.press('Escape')
  await expect(modal).toBeHidden()
  await expect(page.locator('#settings-modal')).toBeVisible()
  await expect(page.locator('#zotero-sync-now-btn')).toBeFocused()

  // Run WCAG 2.2 AA automated accessibility scan on the Settings -> Integrations Zotero panel
  const settingsAxe = await new AxeBuilder({ page })
    .include('#tab-integrations')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(settingsAxe.violations).toEqual([])
})

test('Zotero 7 Local API panel checks status, loads selective collections, and imports with strict request payload', async ({ page }) => {
  let localStatus = { available: false, reason: 'api_disabled' }
  const importBodies = []

  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/zotero/connection*', route => route.fulfill({
    json: makeConnection({
      local_api_available: true,
      delegated_to_remote: false,
    }),
  }))
  await page.route('**/api/zotero/local/status', route => route.fulfill({ json: localStatus }))
  await page.route('**/api/zotero/local/collections', route => route.fulfill({
    json: {
      collections: [
        { key: 'ROOT1', name: 'Deep Learning', parent_collection: null, num_items: 12 },
        { key: 'SUB1', name: 'Transformers', parent_collection: 'ROOT1', num_items: 5 },
      ],
    },
  }))
  await page.route('**/api/zotero/local/import', route => {
    importBodies.push(route.request().postDataJSON())
    return route.fulfill({
      json: {
        imported: 5,
        merged: 1,
        pending_pdfs: 0,
        collections_synced: 2,
        errors: [],
      },
    })
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-integrations').click()

  // Initial check sees api_disabled -> displays Zotero 7 Settings -> Advanced guidance
  await page.locator('#zotero-local-check-btn').click()
  await expect(page.locator('#zotero-local-status')).toContainText(/Allow other applications/i)
  await expect(page.locator('#zotero-local-import-btn')).toBeDisabled()

  // Enable local API -> re-check -> collections load with hierarchy
  localStatus = { available: true, zotero_version: '7.0.15' }
  await page.locator('#zotero-local-check-btn').click()
  await expect(page.locator('#zotero-local-status')).toContainText('7.0.15')
  const subCol = page.locator('#zotero-local-collections-list .zotero-local-collection-item[data-collection-key="SUB1"]')
  await expect(subCol).toBeVisible()
  await subCol.locator('input[type="checkbox"]').check()

  await page.locator('#zotero-local-import-btn').click()
  await expect.poll(() => importBodies.length).toBe(1)
  // Verify strict Pydantic extra="forbid" schema: ONLY collection_keys and fetch_pdfs
  expect(Object.keys(importBodies[0]).sort()).toEqual(['collection_keys', 'fetch_pdfs'])
  expect(importBodies[0]).toEqual({ collection_keys: ['SUB1'], fetch_pdfs: true })
  await expect(page.locator('#zotero-local-import-summary')).toContainText('5')
})

test('session-only save_credentials opt-out survives tab switching and is omitted on unrelated saves', async ({ page }) => {
  let connState = makeConnection({
    configured: true,
    user_id: '123456',
    has_api_key: true,
    credential_storage: { available: true },
  })
  const putBodies = []

  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/zotero/connection*', route => {
    const method = route.request().method()
    if (method === 'GET') return route.fulfill({ json: connState })
    if (method === 'PUT') {
      const body = route.request().postDataJSON()
      putBodies.push(body)
      connState = {
        ...connState,
        sync_auto_tags: body.sync_auto_tags ?? connState.sync_auto_tags,
      }
      return route.fulfill({ json: connState })
    }
    return route.fallback()
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-integrations').click()
  await expect(page.locator('#zotero-save-credentials')).toBeChecked()
  await expect(page.locator('#zotero-api-key')).toHaveAttribute('placeholder', 'Leave blank to keep existing key')

  // Explicitly uncheck save_credentials and save -> sends save_credentials: false
  await page.locator('#zotero-save-credentials').locator('..').click()
  await expect(page.locator('#zotero-save-credentials')).not.toBeChecked()
  await page.locator('#zotero-save-btn').click()
  await expect.poll(() => putBodies.length).toBe(1)
  expect(putBodies[0].save_credentials).toBe(false)

  // Switch away to General tab and back to Integrations -> refresh() must preserve unchecked opt-out
  await page.locator('#settings-nav-general').click()
  await page.locator('#settings-nav-integrations').click()
  await expect(page.locator('#zotero-save-credentials')).not.toBeChecked()

  // Make an unrelated setting change (leaving api_key blank) -> save_credentials must be omitted
  await page.locator('#zotero-sync-auto-tags').locator('..').click()
  await page.locator('#zotero-save-btn').click()
  await expect.poll(() => putBodies.length).toBe(2)
  expect(Object.hasOwn(putBodies[1], 'save_credentials')).toBe(false)
  expect(putBodies[1].sync_auto_tags).toBe(true)
  await expect(page.locator('#zotero-save-credentials')).not.toBeChecked()
})

test('concurrent conflict resolution keeps in-flight card disabled across re-renders and displays error on failure', async ({ page }) => {
  const connState = makeConnection({
    configured: true,
    user_id: '555123',
    has_api_key: true,
    open_conflicts_count: 2,
  })
  let openConflicts = [
    {
      id: 'conf-a',
      entity_type: 'item',
      local_id: 'doc-a',
      doc_title: 'Conflict Paper A',
      zotero_library: 'user:555123',
      zotero_key: 'ITEM_A',
      conflict_kind: 'field_edit',
      base: { bibliography: { title: 'Base A' } },
      local: { bibliography: { title: 'Local A' } },
      remote: { bibliography: { title: 'Remote A' } },
      status: 'open',
      resolution: null,
      created_at: '2026-12-21T05:00:00Z',
      resolved_at: null,
    },
    {
      id: 'conf-b',
      entity_type: 'item',
      local_id: 'doc-b',
      doc_title: 'Conflict Paper B (Group)',
      zotero_library: 'group:9001',
      zotero_key: 'ITEM_B',
      conflict_kind: 'field_edit',
      base: { bibliography: { title: 'Base B' } },
      local: { bibliography: { title: 'Local B' } },
      remote: { bibliography: { title: 'Remote B' } },
      status: 'open',
      resolution: null,
      created_at: '2026-12-21T05:01:00Z',
      resolved_at: null,
    },
  ]

  let releaseConflictB
  const conflictBStarted = new Promise(resolve => {
    releaseConflictB = resolve
  })
  let resolveBFulfill

  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/zotero/connection*', route => route.fulfill({ json: connState }))
  await page.route('**/api/zotero/conflicts?*', route => route.fulfill({
    json: { conflicts: openConflicts, count: openConflicts.length },
  }))
  await page.route('**/api/zotero/conflicts/conf-a/resolve', route => {
    openConflicts = openConflicts.filter(c => c.id !== 'conf-a')
    return route.fulfill({
      json: { id: 'conf-a', status: 'resolved', resolution: 'keep_local' },
    })
  })
  await page.route('**/api/zotero/conflicts/conf-b/resolve', async route => {
    releaseConflictB()
    await new Promise(resolve => { resolveBFulfill = resolve })
    return route.fulfill({
      status: 409,
      json: {
        detail: {
          code: 'zotero_group_push_disabled',
          params: {},
          fallback: 'Pushing changes to a Zotero Group Library requires enabling allow_group_folder_push.',
        },
      },
    })
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-integrations').click()
  await page.locator('#zotero-open-conflicts-btn').click()

  const modal = page.locator('#zotero-conflict-modal')
  const cardA = modal.locator('.zotero-conflict-card[data-conflict-id="conf-a"]')
  const cardB = modal.locator('.zotero-conflict-card[data-conflict-id="conf-b"]')
  await expect(cardA).toBeVisible()
  await expect(cardB).toBeVisible()

  // Start resolving B (kept in-flight), then resolve A immediately so renderConflictList() runs while B is pending
  await cardB.locator('[data-resolution="keep_local"]').click()
  await conflictBStarted
  await expect(cardB.locator('[data-resolution="keep_local"]')).toBeDisabled()

  await cardA.locator('[data-resolution="keep_local"]').click()
  await expect(cardA).toHaveCount(0)

  // After A's resolution re-rendered the list, B must STILL be disabled while in flight
  await expect(cardB.locator('[data-resolution="keep_local"]')).toBeDisabled()
  await expect(cardB.locator('[data-resolution="keep_remote"]')).toBeDisabled()

  // Now fail B -> error message must appear on the re-rendered card B and buttons must re-enable
  resolveBFulfill()
  await expect(cardB.locator('.zotero-conflict-card-error')).toBeVisible()
  await expect(cardB.locator('.zotero-conflict-card-error')).toContainText(/group/i)
  await expect(cardB.locator('[data-resolution="keep_local"]')).toBeEnabled()
  await expect(cardB.locator('[data-resolution="keep_remote"]')).toBeEnabled()
})

test('locale switch preserves unsaved API key and re-renders sync/local summaries; conflict resolve tolerates refreshLibrary failure', async ({ page }) => {
  let connState = makeConnection({
    configured: true,
    user_id: '555999',
    has_api_key: true,
    enabled: true,
    local_api_available: true,
    open_conflicts_count: 1,
  })
  let openConflicts = [
    {
      id: 'conf-refresh-err',
      entity_type: 'item',
      local_id: 'doc-r1',
      doc_title: 'Conflict Surviving Refresh Failure',
      zotero_library: 'user:555999',
      zotero_key: 'ITEM_R1',
      conflict_kind: 'field_edit',
      base: { bibliography: { title: 'Base' } },
      local: { bibliography: { title: 'Local' } },
      remote: { bibliography: { title: 'Remote' } },
      status: 'open',
      resolution: null,
      created_at: '2026-12-21T06:00:00Z',
      resolved_at: null,
    },
  ]
  let failLibraryRefresh = false

  await mockBaseRoutes(page, {
    documents: [],
    languageSettings: { ui_locale: 'en', default_source_language: 'auto', target_language: 'en' },
  })
  await page.route('**/api/library', route => {
    if (failLibraryRefresh && route.request().method() === 'GET') {
      return route.fulfill({ status: 500, json: { detail: 'Transient library failure' } })
    }
    return route.fallback()
  })
  await page.route('**/api/zotero/connection*', route => route.fulfill({ json: connState }))
  await page.route('**/api/zotero/sync', route => route.fulfill({
    json: { pulled: 3, pushed: 1, merged: 0, pending_pdfs: 1, conflicts_opened: 1, excluded_local_only: 0, errors: [] },
  }))
  await page.route('**/api/zotero/local/status', route => route.fulfill({
    json: { available: true, zotero_version: '7.0.12' },
  }))
  await page.route('**/api/zotero/local/collections', route => route.fulfill({
    json: { collections: [{ key: 'COL_L1', name: 'NLP', parent_collection: null, num_items: 4 }] },
  }))
  await page.route('**/api/zotero/local/import', route => route.fulfill({
    json: { imported: 2, merged: 1, pending_pdfs: 0, collections_synced: 1, errors: [] },
  }))
  await page.route('**/api/zotero/conflicts?*', route => route.fulfill({
    json: { conflicts: openConflicts, count: openConflicts.length },
  }))
  await page.route('**/api/zotero/conflicts/conf-refresh-err/resolve', route => {
    openConflicts = []
    connState = { ...connState, open_conflicts_count: 0 }
    return route.fulfill({ json: { id: 'conf-refresh-err', status: 'resolved', resolution: 'keep_local' } })
  })

  await gotoApp(page)
  await page.locator('#sidebar-settings-btn').click()
  await page.locator('#settings-nav-integrations').click()

  // Trigger sync summary & local import summary in English
  await page.locator('#zotero-sync-now-btn').click()
  await expect(page.locator('#zotero-sync-summary')).toBeVisible()
  await expect(page.locator('#zotero-sync-summary')).toContainText('Pulled')

  await page.locator('#zotero-local-check-btn').click()
  await expect(page.locator('#zotero-local-import-btn')).toBeEnabled()
  await page.locator('#zotero-local-import-btn').click()
  await expect(page.locator('#zotero-local-import-summary')).toBeVisible()
  await expect(page.locator('#zotero-local-import-summary')).toContainText('Imported')

  // Type an unsaved API key draft, then switch UI locale to Korean via settings
  await page.locator('#zotero-api-key').fill('unsaved-draft-key-xyz')
  await page.locator('#settings-nav-general').click()
  await page.locator('#setting-ui-locale').selectOption('ko')
  await page.locator('#settings-nav-integrations').click()

  // Unsaved API key text must be preserved, and both cached summaries re-rendered in Korean!
  await expect(page.locator('#zotero-api-key')).toHaveValue('unsaved-draft-key-xyz')
  await expect(page.locator('#zotero-sync-summary')).not.toContainText('Pulled')
  await expect(page.locator('#zotero-local-import-summary')).not.toContainText('Imported')
  await expect(page.locator('#zotero-sync-summary .zotero-summary-title')).toHaveText(/동기화/)
  await expect(page.locator('#zotero-local-import-summary .zotero-summary-title')).toHaveText(/로컬/)

  // Resolve conflict when subsequent refreshLibrary() throws -> conflict removed & success toast preserved
  failLibraryRefresh = true
  await page.locator('#zotero-open-conflicts-btn').click()
  const modal = page.locator('#zotero-conflict-modal')
  const card = modal.locator('.zotero-conflict-card[data-conflict-id="conf-refresh-err"]')
  await expect(card).toBeVisible()
  await card.locator('[data-resolution="keep_local"]').click()

  await expect(card).toHaveCount(0)
  await expect(modal.locator('.zotero-conflict-card-error')).toHaveCount(0)
  await expect(page.locator('.toast.success').last()).toBeVisible()
})
