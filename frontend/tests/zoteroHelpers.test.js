import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLocalImportPayload,
  buildZoteroConnectionPayload,
  computeFieldEditDiffRows,
  extractConflictNotePreview,
  formatConflictFieldValue,
  orderLocalCollectionsTree,
  parseSyncErrorCode,
} from '../src/zoteroHelpers.js'

test('buildZoteroConnectionPayload omits blank api_key and forces save_credentials=false when storage unavailable', () => {
  const payload = buildZoteroConnectionPayload(
    {
      user_id: ' 123456 ',
      api_key: '   ',
      save_credentials: true,
      group_ids: ['9001', '9001', ' 9002 ', ''],
      allow_group_folder_push: false,
      enabled: true,
      auto_sync_interval_min: '30',
      remote_delete_policy: 'trash',
      local_delete_policy: 'unlink_only',
      prefer_local_api: true,
      sync_notes: true,
      sync_tags: true,
      sync_auto_tags: false,
      push_ai_tags: false,
      sync_collections: true,
      sync_pdfs: true,
    },
    { credentialStorageAvailable: false },
  )

  assert.equal(Object.hasOwn(payload, 'api_key'), false)
  assert.equal(payload.user_id, '123456')
  assert.equal(payload.save_credentials, false)
  assert.deepEqual(payload.group_ids, ['9001', '9002'])
  assert.equal(payload.auto_sync_interval_min, 30)
  assert.equal(payload.allow_group_folder_push, false)
  assert.equal(payload.sync_auto_tags, false)
  assert.equal(payload.push_ai_tags, false)
  assert.equal(payload.remote_delete_policy, 'trash')
  assert.equal(payload.local_delete_policy, 'unlink_only')
})

test('buildZoteroConnectionPayload includes non-empty api_key and preserves save_credentials when storage available', () => {
  const payload = buildZoteroConnectionPayload(
    {
      user_id: '42',
      api_key: ' secret-key-123 ',
      save_credentials: true,
      group_ids: [],
      allow_group_folder_push: true,
      enabled: false,
      auto_sync_interval_min: 0,
      remote_delete_policy: 'unlink_only',
      local_delete_policy: 'mirror_trash',
      prefer_local_api: false,
      sync_notes: true,
      sync_tags: true,
      sync_auto_tags: true,
      push_ai_tags: true,
      sync_collections: false,
      sync_pdfs: false,
    },
    { credentialStorageAvailable: true },
  )

  assert.equal(payload.api_key, 'secret-key-123')
  assert.equal(payload.save_credentials, true)
  assert.equal(payload.auto_sync_interval_min, 0)
  assert.equal(payload.allow_group_folder_push, true)
  assert.equal(payload.sync_auto_tags, true)
  assert.equal(payload.push_ai_tags, true)
  assert.equal(payload.remote_delete_policy, 'unlink_only')
  assert.equal(payload.local_delete_policy, 'mirror_trash')
})

test('buildZoteroConnectionPayload omits save_credentials on blank api_key unless explicitly toggled or storage unavailable', () => {
  const baseState = {
    user_id: '42',
    api_key: '',
    save_credentials: true,
    group_ids: [],
    allow_group_folder_push: false,
    enabled: true,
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
  }

  // Blank api_key + storage available + not dirty -> omit save_credentials
  const omitted = buildZoteroConnectionPayload(baseState, {
    credentialStorageAvailable: true,
    saveCredentialsDirty: false,
  })
  assert.equal(Object.hasOwn(omitted, 'api_key'), false)
  assert.equal(Object.hasOwn(omitted, 'save_credentials'), false)

  // Blank api_key + storage available + explicitly toggled to false -> send save_credentials: false
  const explicitOptOut = buildZoteroConnectionPayload(
    { ...baseState, save_credentials: false },
    { credentialStorageAvailable: true, saveCredentialsDirty: true },
  )
  assert.equal(Object.hasOwn(explicitOptOut, 'api_key'), false)
  assert.equal(explicitOptOut.save_credentials, false)

  // Blank api_key + storage available + explicitly toggled to true -> send save_credentials: true
  const explicitOptIn = buildZoteroConnectionPayload(
    { ...baseState, save_credentials: true },
    { credentialStorageAvailable: true, saveCredentialsDirty: true },
  )
  assert.equal(explicitOptIn.save_credentials, true)

  // Non-empty api_key + storage available + not dirty -> sends save_credentials matching checkbox
  const withNewKey = buildZoteroConnectionPayload(
    { ...baseState, api_key: 'new-key', save_credentials: false },
    { credentialStorageAvailable: true, saveCredentialsDirty: false },
  )
  assert.equal(withNewKey.api_key, 'new-key')
  assert.equal(withNewKey.save_credentials, false)
})

test('computeFieldEditDiffRows isolates conflicting bibliography, user_tags, and collection fields', () => {
  const conflict = {
    conflict_kind: 'field_edit',
    base: {
      bibliography: { title: 'Attention', year: 2017, venue: 'NeurIPS', authors: ['Ashish Vaswani'] },
      user_tags: ['transformers'],
      primary_collection_key: 'COL_A',
    },
    local: {
      bibliography: { title: 'Attention Is All You Need (Local)', year: 2017, venue: 'NeurIPS', authors: ['Ashish Vaswani'] },
      user_tags: ['transformers', 'must-read'],
      primary_collection_key: 'COL_B',
    },
    remote: {
      bibliography: { title: 'Attention Is All You Need (Zotero)', year: 2017, venue: 'NeurIPS', authors: ['Ashish Vaswani'] },
      user_tags: ['transformers', 'must-read'],
      primary_collection_key: 'COL_C',
    },
  }

  const rows = computeFieldEditDiffRows(conflict)
  assert.deepEqual(rows.map(r => r.field), ['title', 'primary_collection_key'])
  assert.equal(rows[0].base, 'Attention')
  assert.equal(rows[0].local, 'Attention Is All You Need (Local)')
  assert.equal(rows[0].remote, 'Attention Is All You Need (Zotero)')
  assert.equal(rows[1].base, 'COL_A')
  assert.equal(rows[1].local, 'COL_B')
  assert.equal(rows[1].remote, 'COL_C')
})

test('formatConflictFieldValue formats arrays, numbers, and empty values cleanly', () => {
  assert.equal(formatConflictFieldValue(['A. Vaswani', 'N. Shazeer']), 'A. Vaswani, N. Shazeer')
  assert.equal(formatConflictFieldValue(2017), '2017')
  assert.equal(formatConflictFieldValue(''), '—')
  assert.equal(formatConflictFieldValue(null), '—')
  assert.equal(formatConflictFieldValue([]), '—')
})

test('extractConflictNotePreview strips managed comments and HTML tags without leaking markup', () => {
  const fromMarkdown = extractConflictNotePreview({
    markdown: '### Remote Summary\nKey finding.',
    html: '<div><script>alert(1)</script><p>Ignored</p></div>',
  })
  assert.equal(fromMarkdown, '### Remote Summary\nKey finding.')

  const fromHtml = extractConflictNotePreview({
    html: '<!-- easypaper-note:v1 doc=doc-1 --><div><h2>EasyPaper Notes</h2><p>Line 1<br/>Line 2</p><script>evil()</script></div>',
  })
  assert.match(fromHtml, /EasyPaper Notes/)
  assert.match(fromHtml, /Line 1/)
  assert.match(fromHtml, /Line 2/)
  assert.doesNotMatch(fromHtml, /easypaper-note:v1/)
  assert.doesNotMatch(fromHtml, /<script|evil\(\)/)
})

test('buildLocalImportPayload emits strictly collection_keys and fetch_pdfs', () => {
  const allPayload = buildLocalImportPayload({ selectedCollectionKeys: [], importAll: true, fetchPdfs: true })
  assert.deepEqual(Object.keys(allPayload).sort(), ['collection_keys', 'fetch_pdfs'])
  assert.equal(allPayload.collection_keys, null)
  assert.equal(allPayload.fetch_pdfs, true)

  const selectedPayload = buildLocalImportPayload({
    selectedCollectionKeys: ['COL1', 'COL2', 'COL1'],
    importAll: false,
    fetchPdfs: false,
  })
  assert.deepEqual(selectedPayload, { collection_keys: ['COL1', 'COL2'], fetch_pdfs: false })
})

test('orderLocalCollectionsTree nests child collections and handles cycles safely', () => {
  const ordered = orderLocalCollectionsTree([
    { key: 'CHILD', name: 'Attention', parent_collection: 'ROOT', num_items: 4 },
    { key: 'ROOT', name: 'NLP', parent_collection: null, num_items: 10 },
    { key: 'CYC_A', name: 'Cycle A', parent_collection: 'CYC_B', num_items: 1 },
    { key: 'CYC_B', name: 'Cycle B', parent_collection: 'CYC_A', num_items: 1 },
  ])
  assert.equal(ordered[0].key, 'ROOT')
  assert.equal(ordered[0].depth, 0)
  assert.equal(ordered[1].key, 'CHILD')
  assert.equal(ordered[1].depth, 1)
  assert.equal(ordered.length, 4)
})

test('parseSyncErrorCode extracts JSON error payloads and plain fallback strings safely', () => {
  assert.deepEqual(
    parseSyncErrorCode('{"code":"zotero_rate_limited","backoff_seconds":30}'),
    { code: 'zotero_rate_limited', params: { backoff_seconds: 30 }, fallback: '' },
  )
  assert.deepEqual(
    parseSyncErrorCode('Plain network error'),
    { code: null, params: {}, fallback: 'Plain network error' },
  )
  assert.equal(parseSyncErrorCode(null), null)
})
