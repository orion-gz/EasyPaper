import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeUserTagsList,
  addUserTagToList,
  removeUserTagFromList,
  collectUserTagFilters,
  docMatchesUserTag,
} from '../src/userTags.js'

test('normalizeUserTagsList trims, collapses whitespace, deduplicates case-insensitively, and enforces 64-char / 100-tag limits', () => {
  const longTag = 'a'.repeat(80)
  const normalized = normalizeUserTagsList([
    '  to-read  ',
    'To-Read',
    'survey   2026',
    '',
    '   ',
    null,
    42,
    longTag,
  ])

  assert.deepEqual(normalized, ['to-read', 'survey 2026', 'a'.repeat(64)])

  const overLimit = Array.from({ length: 120 }, (_, i) => `tag-${i}`)
  assert.equal(normalizeUserTagsList(overLimit).length, 100)
})

test('addUserTagToList and removeUserTagFromList update freeform tags without mutating original array', () => {
  const original = ['baseline', 'NeurIPS']
  const added = addUserTagToList(original, '  Follow-Up  ')
  assert.deepEqual(original, ['baseline', 'NeurIPS'])
  assert.deepEqual(added, { tags: ['baseline', 'NeurIPS', 'Follow-Up'], added: true, reason: null })

  const dup = addUserTagToList(added.tags, 'neurips')
  assert.deepEqual(dup, { tags: ['baseline', 'NeurIPS', 'Follow-Up'], added: false, reason: 'duplicate' })

  const empty = addUserTagToList(added.tags, '   ')
  assert.deepEqual(empty, { tags: ['baseline', 'NeurIPS', 'Follow-Up'], added: false, reason: 'empty' })

  const removed = removeUserTagFromList(added.tags, 'NEURIPS')
  assert.deepEqual(removed, ['baseline', 'Follow-Up'])
})

test('collectUserTagFilters and docMatchesUserTag operate solely on metadata.user_tags without conflating ontology categories or paper_tags', () => {
  const docs = [
    {
      id: 'd1',
      metadata: {
        categories: ['NLP', 'Transformers'],
        paper_tags: { primary_topics: [{ name: 'Attention' }] },
        user_tags: ['to-read', 'Survey'],
      },
    },
    {
      id: 'd2',
      metadata: {
        categories: ['Vision'],
        user_tags: ['survey', 'must-cite'],
      },
    },
    {
      id: 'd3',
      metadata: {
        categories: ['to-read'], // ontology category with same text must NOT match user_tags filter
      },
    },
  ]

  const filters = collectUserTagFilters(docs)
  assert.deepEqual(filters, [
    { value: 'must-cite', label: 'must-cite', count: 1 },
    { value: 'Survey', label: 'Survey', count: 2 },
    { value: 'to-read', label: 'to-read', count: 1 },
  ])

  assert.equal(docMatchesUserTag(docs[0], 'survey'), true)
  assert.equal(docMatchesUserTag(docs[1], 'Survey'), true)
  assert.equal(docMatchesUserTag(docs[2], 'to-read'), false, 'ontology categories must not satisfy user_tags filter')
  assert.equal(docMatchesUserTag(docs[0], 'NLP'), false)
  assert.equal(docMatchesUserTag(docs[0], 'Attention'), false)
})
