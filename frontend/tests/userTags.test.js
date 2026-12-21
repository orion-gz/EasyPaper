import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeUserTagsList,
  addUserTagToList,
  removeUserTagFromList,
  collectUserTagFilters,
  docMatchesUserTag,
  renderDetailUserTagsSection,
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

function createMockElement(tagName) {
  const attrs = new Map()
  const listeners = new Map()
  const el = {
    tagName: tagName.toUpperCase(),
    className: '',
    type: '',
    value: '',
    placeholder: '',
    title: '',
    disabled: false,
    textContent: '',
    innerHTML: '',
    dataset: {},
    children: [],
    onsubmit: null,
    setAttribute(name, val) { attrs.set(name, String(val)) },
    getAttribute(name) { return attrs.get(name) ?? null },
    append(...nodes) { this.children.push(...nodes) },
    replaceChildren(...nodes) { this.children = [...nodes] },
    addEventListener(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
    },
    querySelectorAll(selector) {
      const cls = selector.startsWith('.') ? selector.slice(1) : null
      const out = []
      const walk = (node) => {
        for (const child of node.children || []) {
          const classes = String(child.className || '').split(/\s+/).filter(Boolean)
          if (cls && classes.includes(cls)) out.push(child)
          walk(child)
        }
      }
      walk(this)
      return out
    },
    querySelector(selector) {
      if (selector === 'button[type="submit"]') {
        return this.children.find(c => c.tagName === 'BUTTON' && c.type === 'submit') || null
      }
      return this.querySelectorAll(selector)[0] || null
    },
  }
  return el
}

test('renderDetailUserTagsSection render-token guard prevents slow Doc A save from overwriting Doc B or leaving controls disabled', async (t) => {
  const prevDocument = globalThis.document
  globalThis.document = { createElement: createMockElement }
  t.after(() => {
    if (prevDocument === undefined) delete globalThis.document
    else globalThis.document = prevDocument
  })

  const listEl = createMockElement('div')
  const formEl = createMockElement('form')
  const inputEl = createMockElement('input')
  const submitBtn = createMockElement('button')
  submitBtn.type = 'submit'
  formEl.append(inputEl, submitBtn)
  const datalistEl = createMockElement('datalist')

  const docA = { id: 'doc-a', metadata: { user_tags: ['alpha'] } }
  const docB = { id: 'doc-b', metadata: { user_tags: ['beta'] } }
  const docC = { id: 'doc-c', metadata: { user_tags: ['gamma'] } }
  const allDocs = [docA, docB, docC]
  const toastCalls = []
  const showToast = (msg, kind) => toastCalls.push({ msg, kind })
  const noopT = (key) => key

  let resolveDocASave
  const docASavePromise = new Promise(resolve => { resolveDocASave = resolve })

  // 1. Mount Doc A and start an in-flight tag save (which disables controls)
  renderDetailUserTagsSection({
    listEl,
    formEl,
    inputEl,
    datalistEl,
    doc: docA,
    allDocs,
    onSaveTags: () => docASavePromise,
    showToast,
    t: noopT,
  })
  inputEl.value = 'alpha-new'
  const submitPromiseA = formEl.onsubmit({ preventDefault() {} })
  assert.equal(inputEl.disabled, true)
  assert.equal(submitBtn.disabled, true)

  // 2. Switch to Doc B while Doc A's save is still pending -> Doc B controls must immediately re-enable
  let rejectDocBSave
  const docBSavePromise = new Promise((_, reject) => { rejectDocBSave = reject })
  renderDetailUserTagsSection({
    listEl,
    formEl,
    inputEl,
    datalistEl,
    doc: docB,
    allDocs,
    onSaveTags: () => docBSavePromise,
    showToast,
    t: noopT,
  })
  assert.equal(inputEl.disabled, false, 'switching documents must re-enable tag input immediately')
  assert.equal(submitBtn.disabled, false, 'switching documents must re-enable Add button immediately')
  assert.deepEqual(listEl.children.map(c => c.dataset.userTag), ['beta'])

  // 3. Resolve stale Doc A save -> must NOT overwrite Doc B chips or suggestions
  resolveDocASave(['alpha', 'alpha-new'])
  await submitPromiseA
  assert.deepEqual(listEl.children.map(c => c.dataset.userTag), ['beta'])
  assert.deepEqual(datalistEl.children.map(o => o.value), ['alpha', 'gamma'])
  assert.equal(inputEl.disabled, false)
  assert.equal(submitBtn.disabled, false)

  // 4. Start a failing save on Doc B, switch to Doc C before rejection -> stale rejection must NOT toast or clobber Doc C
  inputEl.value = 'beta-fail'
  const submitPromiseB = formEl.onsubmit({ preventDefault() {} })
  assert.equal(inputEl.disabled, true)

  renderDetailUserTagsSection({
    listEl,
    formEl,
    inputEl,
    datalistEl,
    doc: docC,
    allDocs,
    onSaveTags: async (tags) => tags,
    showToast,
    t: noopT,
  })
  assert.equal(inputEl.disabled, false)
  assert.deepEqual(listEl.children.map(c => c.dataset.userTag), ['gamma'])

  rejectDocBSave(new Error('Network timeout'))
  await submitPromiseB
  assert.deepEqual(listEl.children.map(c => c.dataset.userTag), ['gamma'])
  assert.equal(toastCalls.length, 0, 'stale Doc B failure must not emit error toast over Doc C')
  assert.equal(inputEl.disabled, false)
  assert.equal(submitBtn.disabled, false)
})
