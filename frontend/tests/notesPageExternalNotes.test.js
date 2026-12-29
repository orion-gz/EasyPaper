import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeExternalNotesList,
  serializeExternalNotesPayload,
  upsertExternalNote,
  removeExternalNote,
  buildPaperNotesSummary,
  renderDocumentNotesHtml,
} from '../src/documentNotes.js'

const noopT = (key, params = {}) => {
  const labels = {
    'dashboard:notesDocumentNotesTitle': 'Document Notes',
    'dashboard:notesDocumentNotesHint': 'Imported and document-level notes (independent of PDF page memos).',
    'dashboard:notesDocumentNotesAdd': 'Add note',
    'dashboard:notesDocumentNotesEmpty': 'No document notes yet.',
    'dashboard:notesDocumentNotesUntitled': 'Untitled note',
    'dashboard:notesDocumentNotesSourceZotero': 'Zotero',
    'dashboard:notesDocumentNotesSourceBibtex': 'BibTeX',
    'dashboard:notesDocumentNotesSourceManual': 'Manual',
    'dashboard:notesDocumentNotesEdit': 'Edit',
    'dashboard:notesDocumentNotesDelete': 'Delete',
    'dashboard:notesDocumentNotesTitleLabel': 'Title (optional)',
    'dashboard:notesDocumentNotesTitlePlaceholder': 'Note title',
    'dashboard:notesDocumentNotesContentLabel': 'Note content (Markdown)',
    'dashboard:notesDocumentNotesContentPlaceholder': 'Write document-level notes…',
    'dashboard:notesDocumentNotesSave': 'Save',
    'dashboard:notesDocumentNotesCancel': 'Cancel',
  }
  let value = labels[key] || key
  for (const [k, v] of Object.entries(params)) {
    value = value.replaceAll(`{{${k}}}`, String(v))
  }
  return value
}

test('buildPaperNotesSummary keeps external_notes independent of page_<N> memos even when a paper has 0 page memos', () => {
  const doc = {
    id: 'doc-zotero-only',
    filename: 'attention.pdf',
    metadata: {
      title: 'Attention Is All You Need',
      external_notes: [
        {
          id: 'note_z1',
          source: 'zotero',
          title: 'Zotero Reading Summary',
          content_md: 'Self-attention replaces recurrence with scaled dot-product attention.',
          zotero_key: 'ZNOTE991',
          updated_at: '2026-12-20T10:00:00Z',
        },
        {
          id: 'note_b1',
          source: 'bibtex',
          title: '',
          content_md: 'Imported from BibTeX annote field.',
          zotero_key: null,
          updated_at: '2026-12-20T11:00:00Z',
        },
      ],
    },
  }

  const summary = buildPaperNotesSummary({
    doc,
    annotationsByPage: {},
    memosByPage: {},
  })

  assert.equal(summary.counts.memo, 0)
  assert.equal(summary.counts.highlight, 0)
  assert.equal(summary.counts.underline, 0)
  assert.equal(summary.counts.externalNotes, 2)
  assert.equal(summary.items.memo.length, 0)
  assert.equal(summary.items.all.length, 0)
  assert.equal(summary.hasAnyNotes, true)

  assert.equal(summary.externalNotes.length, 2)
  assert.equal(summary.externalNotes[0].source, 'zotero')
  assert.equal(summary.externalNotes[0].title, 'Zotero Reading Summary')
  assert.equal(summary.externalNotes[0].content_md, 'Self-attention replaces recurrence with scaled dot-product attention.')
  assert.equal(summary.externalNotes[0].zotero_key, 'ZNOTE991')
  assert.equal(summary.externalNotes[1].source, 'bibtex')
  assert.equal(summary.externalNotes[1].content_md, 'Imported from BibTeX annote field.')
})

test('buildPaperNotesSummary preserves page_<N> numeric memo parsing and ignores non-numeric memo keys', () => {
  const doc = {
    id: 'doc-mixed',
    filename: 'bert.pdf',
    metadata: {
      title: 'BERT',
      external_notes: [
        {
          id: 'note_m1',
          source: 'manual',
          title: 'Overall Thoughts',
          content_md: 'Bidirectional pretraining.',
          zotero_key: null,
          updated_at: '2026-12-20T12:00:00Z',
        },
      ],
    },
  }

  const summary = buildPaperNotesSummary({
    doc,
    annotationsByPage: {
      page_2: [{ type: 'highlight', text: 'Masked LM objective', color: '#eab308' }],
      external_notes: [{ type: 'highlight', text: 'Should be ignored' }],
    },
    memosByPage: {
      page_1: [{ id: 'memo_1700000000000', content: 'Intro memo', color: 'blue' }],
      page_abc: [{ id: 'memo_bad', content: 'Non-numeric key must be ignored' }],
      external_notes: [{ id: 'memo_ext', content: 'Must not bleed into page memos' }],
    },
  })

  assert.equal(summary.counts.memo, 1)
  assert.equal(summary.counts.highlight, 1)
  assert.equal(summary.counts.underline, 0)
  assert.equal(summary.counts.externalNotes, 1)
  assert.equal(summary.items.memo[0].page, 1)
  assert.equal(summary.items.memo[0].text, 'Intro memo')
  assert.equal(summary.items.highlight[0].page, 2)
  assert.equal(summary.items.all.length, 2)
  assert.equal(summary.externalNotes.length, 1)
  assert.equal(summary.externalNotes[0].title, 'Overall Thoughts')
})

test('upsertExternalNote, removeExternalNote, and serializeExternalNotesPayload preserve source/title/content_md/zotero_key cleanly', () => {
  const initial = normalizeExternalNotesList([
    {
      id: 'note_z1',
      source: 'zotero',
      title: 'Original Zotero Note',
      content_md: 'Initial text',
      zotero_key: 'ZK_ABC123',
      updated_at: '2026-12-19T08:00:00Z',
    },
    {
      id: 'note_empty',
      source: 'manual',
      title: '   ',
      content_md: '   ',
    },
  ])

  // Empty entries are dropped during normalization
  assert.equal(initial.length, 1)
  assert.equal(initial[0].id, 'note_z1')

  // Editing an imported Zotero note preserves its source & zotero_key
  const edited = upsertExternalNote(
    initial,
    { id: 'note_z1', title: 'Updated Zotero Note', content_md: 'Updated **markdown** body' },
    { now: '2026-12-21T05:00:00Z' },
  )
  assert.equal(initial[0].title, 'Original Zotero Note', 'must not mutate input array')
  assert.equal(edited.length, 1)
  assert.equal(edited[0].id, 'note_z1')
  assert.equal(edited[0].source, 'zotero')
  assert.equal(edited[0].zotero_key, 'ZK_ABC123')
  assert.equal(edited[0].title, 'Updated Zotero Note')
  assert.equal(edited[0].content_md, 'Updated **markdown** body')
  assert.equal(edited[0].updated_at, '2026-12-21T05:00:00Z')

  // Adding a manual note appends cleanly
  const added = upsertExternalNote(
    edited,
    { title: 'My Manual Summary', content_md: '- Key point 1\n- Key point 2' },
    { now: '2026-12-21T05:10:00Z' },
  )
  assert.equal(added.length, 2)
  assert.equal(added[1].source, 'manual')
  assert.equal(added[1].zotero_key, null)
  assert.ok(added[1].id.startsWith('note_'))

  // Serializing for PUT /api/library/{doc_id}/external-notes produces canonical objects
  const payload = serializeExternalNotesPayload(added)
  assert.equal(payload.length, 2)
  assert.deepEqual(Object.keys(payload[0]).sort(), ['content_md', 'id', 'source', 'title', 'updated_at', 'zotero_key'])
  assert.equal(payload[0].source, 'zotero')
  assert.equal(payload[0].zotero_key, 'ZK_ABC123')
  assert.equal(payload[1].source, 'manual')
  assert.equal(payload[1].title, 'My Manual Summary')

  // Removing a note leaves remaining notes untouched
  const afterDelete = removeExternalNote(added, 'note_z1')
  assert.equal(afterDelete.length, 1)
  assert.equal(afterDelete[0].title, 'My Manual Summary')
})

test('renderDocumentNotesHtml renders external_notes independently and fails closed when escaping untrusted HTML', () => {
  const html = renderDocumentNotesHtml({
    notes: [
      {
        id: 'note_xss',
        source: 'zotero',
        title: '<script>alert(1)</script> Safe Title',
        content_md: [
          'Key finding with **bold**',
          '<img src=x onerror=alert(2)>',
          '<p title="x"onmouseover=alert(1)>hi</p>',
          '<span style="background:url(javascript:alert(3))">bad</span>',
        ].join('\n\n'),
        zotero_key: 'ZK_SAFE',
        updated_at: '2026-12-21T05:00:00Z',
      },
    ],
    t: noopT,
  })

  assert.match(html, /data-note-id="note_xss"/)
  assert.match(html, /data-note-source="zotero"/)
  assert.match(html, /Zotero/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; Safe Title/)
  assert.doesNotMatch(html, /<script\b/i)

  const bodyMatch = html.match(/<div class="notes-card-text notes-doc-note-body">([\s\S]*?)<\/div>/)
  assert.ok(bodyMatch, 'expected rendered document note body container')
  const bodyHtml = bodyMatch[1]

  // In non-DOM environments, formatMarkdownLatexHtml fails closed via escapeHtml:
  // zero raw HTML tags survive inside the note body.
  assert.equal(bodyHtml.includes('<'), false, 'body must not contain any unescaped HTML tags in non-DOM fallback')
  assert.ok(bodyHtml.includes('&lt;img src=x onerror=alert(2)&gt;'))
  assert.ok(bodyHtml.includes('&lt;p title=&quot;x&quot;onmouseover=alert(1)&gt;hi&lt;/p&gt;'))
  assert.ok(bodyHtml.includes('&lt;span style=&quot;background:url(javascript:alert(3))&quot;&gt;bad&lt;/span&gt;'))
})

test('buildPaperNotesSummary includes the sections of a web document', () => {
  const summary = buildPaperNotesSummary({
    doc: { id: 'web-1', content_kind: 'html_article' },
    annotationsByPage: { section_2: [{ id: 'h1', type: 'highlight', text: 'Second' }] },
    memosByPage: { section_3: [{ id: 'm1', content: 'Web memo' }], section_x: [{ id: 'bad', content: 'ignored' }] },
  })
  assert.deepEqual(summary.counts, { memo: 1, highlight: 1, underline: 0, externalNotes: 0 })
  assert.equal(summary.items.highlight[0].page, 2)
  assert.equal(summary.items.memo[0].page, 3)
})
