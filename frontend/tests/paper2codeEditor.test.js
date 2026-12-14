import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorState, Compartment } from '@codemirror/state'
import { undo, undoDepth, redoDepth } from '@codemirror/commands'
import {
  resolveLanguageExtension,
  clampLineRange,
  extractLineDeltaFromTransaction,
  extractLineChangesFromTransaction,
  getSelectionRangeForState,
  createPaper2CodeEditorState,
  createPaper2CodeDocumentState,
  createPaper2CodeEditor,
  buildCommentCardElement,
  buildCommentComposerElement,
} from '../src/paper2code/paper2codeEditor.js'

function createFakeDocument() {
  const makeNode = (tagName) => {
    const node = {
      tagName: String(tagName).toUpperCase(),
      className: '',
      type: '',
      value: '',
      placeholder: '',
      disabled: false,
      dataset: {},
      attributes: new Map(),
      children: [],
      listeners: new Map(),
      _textContent: '',
      setAttribute(name, val) {
        this.attributes.set(name, String(val))
      },
      getAttribute(name) {
        return this.attributes.get(name) ?? null
      },
      append(...items) {
        for (const item of items) {
          if (item == null) continue
          if (typeof item === 'string') {
            this._textContent += item
          } else {
            this.children.push(item)
          }
        }
      },
      replaceChildren(...items) {
        this.children = []
        this._textContent = ''
        this.append(...items)
      },
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      },
      async dispatchEvent(event) {
        const list = this.listeners.get(event.type) || []
        for (const fn of list) await fn(event)
      },
      focus() {
        node.focused = true
      },
      select() {
        node.selected = true
      },
      querySelectorAll(selector) {
        const results = []
        const visit = (cur) => {
          for (const child of cur.children) {
            if (selector.startsWith('.')) {
              const cls = selector.slice(1)
              if (String(child.className).split(/\s+/).includes(cls)) results.push(child)
            } else if (child.tagName.toLowerCase() === selector.toLowerCase()) {
              results.push(child)
            }
            visit(child)
          }
        }
        visit(this)
        return results
      },
    }
    Object.defineProperty(node, 'textContent', {
      get() {
        if (this.children.length === 0) return this._textContent
        return this._textContent + this.children.map((c) => c.textContent).join('')
      },
      set(val) {
        this.children = []
        this._textContent = String(val ?? '')
      },
    })
    Object.defineProperty(node, 'innerHTML', {
      get() {
        throw new Error('Test DOM forbids reading innerHTML')
      },
      set() {
        throw new Error('XSS safety: editor DOM must never assign innerHTML')
      },
    })
    return node
  }

  return {
    createElement(tagName) {
      return makeNode(tagName)
    },
  }
}

test('resolveLanguageExtension supports core domain languages and safe fallback', () => {
  for (const lang of ['python', 'cpp', 'c', 'cuda', 'javascript', 'typescript', 'rust', 'java', ' Python ', 'CUDA']) {
    const ext = resolveLanguageExtension(lang)
    assert.ok(ext !== null && !(Array.isArray(ext) && ext.length === 0), `expected extension for ${lang}`)
    const state = EditorState.create({ doc: 'x = 1', extensions: [ext] })
    assert.equal(state.doc.toString(), 'x = 1')
  }
  for (const fallbackLang of ['julia', 'r', 'matlab', 'go', '', null, undefined, 'unknown-lang']) {
    assert.deepEqual(resolveLanguageExtension(fallbackLang), [])
  }
})

test('clampLineRange prevents out-of-bounds CodeMirror decoration errors (Review Focus #4)', () => {
  assert.deepEqual(clampLineRange(0, 99, 5), { lineStart: 1, lineEnd: 5 })
  assert.deepEqual(clampLineRange(8, 10, 4), { lineStart: 4, lineEnd: 4 })
  assert.deepEqual(clampLineRange(3, 1, 5), { lineStart: 3, lineEnd: 3 })
  assert.deepEqual(clampLineRange(-2, 0, 0), { lineStart: 1, lineEnd: 1 })
  assert.deepEqual(clampLineRange(Number.NaN, undefined, 3), { lineStart: 1, lineEnd: 1 })
})

test('extractLineDeltaFromTransaction computes inserted and removed line counts', () => {
  assert.deepEqual(extractLineDeltaFromTransaction(2, 'a\nb', 'a\nb\nc\nd'), {
    fromLine: 2,
    removedLines: 1,
    insertedLines: 3,
  })
  assert.deepEqual(extractLineDeltaFromTransaction(1, 'hello', 'world'), {
    fromLine: 1,
    removedLines: 0,
    insertedLines: 0,
  })

  // Real CodeMirror transaction support
  const state = EditorState.create({ doc: 'line1\nline2\nline3' })
  const tr = state.update({ changes: { from: state.doc.line(2).from, to: state.doc.line(2).from, insert: 'a\nb\n' } })
  assert.deepEqual(extractLineDeltaFromTransaction(tr), {
    fromLine: 2,
    removedLines: 0,
    insertedLines: 2,
  })
})

test('CodeMirror StateField clamps out-of-range keyLines/comments and remaps anchors across edits (Review Focus #4)', () => {
  const editorStateExt = createPaper2CodeEditorState({
    initialKeyLines: [2, 999, 0],
    initialComments: [
      { id: 'c1', line_start: 2, line_end: 3, content: 'Attention scaling' },
      { id: 'c2', line_start: 50, line_end: 80, content: 'Out of bounds comment' },
    ],
  })

  // 4-line initial document: out-of-bounds anchors clamp safely without throwing
  let state = EditorState.create({
    doc: 'l1\nl2\nl3\nl4',
    extensions: [editorStateExt.extension],
  })
  let snap = editorStateExt.getSnapshot(state)
  assert.deepEqual(
    snap.comments.map((c) => ({ id: c.id, line_start: c.line_start, line_end: c.line_end })),
    [
      { id: 'c1', line_start: 2, line_end: 3 },
      { id: 'c2', line_start: 4, line_end: 4 },
    ],
  )
  // 2 keyLines + 2 comment widgets = 4 decorations (all valid inside doc)
  assert.ok(snap.decorations.size >= 4)

  // Insert 2 lines before line 2 -> c1 shifts to 4..5, c2 shifts to 6..6 (doc now has 6 lines)
  const line2From = state.doc.line(2).from
  state = state.update({ changes: { from: line2From, to: line2From, insert: 'x\ny\n' } }).state
  snap = editorStateExt.getSnapshot(state)
  assert.equal(state.doc.lines, 6)
  assert.deepEqual(
    snap.comments.map((c) => ({ id: c.id, line_start: c.line_start, line_end: c.line_end })),
    [
      { id: 'c1', line_start: 4, line_end: 5 },
      { id: 'c2', line_start: 6, line_end: 6 },
    ],
  )

  // Open inline composer on lines 4..5, then delete lines 2..6 leaving only 1 line
  state = state.update({ effects: editorStateExt.setComposerEffect.of({ lineStart: 4, lineEnd: 5 }) }).state
  assert.ok(editorStateExt.getSnapshot(state).activeComposer !== null)

  const line1End = state.doc.line(1).to
  state = state.update({ changes: { from: line1End, to: state.doc.length, insert: '' } }).state
  snap = editorStateExt.getSnapshot(state)
  assert.equal(state.doc.lines, 1)
  assert.deepEqual(
    snap.comments.map((c) => ({ id: c.id, line_start: c.line_start, line_end: c.line_end })),
    [
      { id: 'c1', line_start: 1, line_end: 1 },
      { id: 'c2', line_start: 1, line_end: 1 },
    ],
  )
  assert.deepEqual(snap.activeComposer, { lineStart: 1, lineEnd: 1 })
})

test('Comment card and composer DOM builders escape untrusted text without innerHTML and wire actions', async (t) => {
  const originalDocument = globalThis.document
  globalThis.document = createFakeDocument()
  t.after(() => {
    globalThis.document = originalDocument
  })

  const xssPayload = '<img src=x onerror="alert(1)"> & "quotes"'
  const comment = { id: 'c_xss', line_start: 2, line_end: 4, content: xssPayload }
  const calls = []

  const card = buildCommentCardElement(comment, {
    lineStart: 2,
    lineEnd: 4,
    labels: {
      linePrefix: 'L',
      edit: 'Edit',
      delete: 'Delete',
      save: 'Save',
      cancel: 'Cancel',
      askAi: 'Ask AI',
      commentAria: 'Line comment',
    },
    onAskComment: (item) => calls.push(['ask', item.id]),
    onDeleteComment: (item) => calls.push(['delete', item.id]),
    onStartEdit: (item) => calls.push(['startEdit', item.id]),
  })

  // Strict textContent rendering: no <img> tag created, payload preserved verbatim
  assert.equal(card.querySelectorAll('img').length, 0)
  const body = card.querySelectorAll('.p2c-cm-comment-body')[0]
  assert.equal(body.textContent, xssPayload)

  const buttons = card.querySelectorAll('button')
  for (const btn of buttons) {
    btn.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} })
  }
  assert.deepEqual(calls, [
    ['ask', 'c_xss'],
    ['startEdit', 'c_xss'],
    ['delete', 'c_xss'],
  ])

  // Inline composer rejects blank submission and submits trimmed content
  const submitted = []
  let cancelled = false
  const composer = buildCommentComposerElement({
    lineStart: 3,
    lineEnd: 5,
    initialContent: '',
    labels: {
      linePrefix: 'L',
      commentPlaceholder: 'Write comment',
      save: 'Save',
      cancel: 'Cancel',
    },
    onSubmit: async (text) => {
      submitted.push(text)
    },
    onCancel: () => {
      cancelled = true
    },
  })

  const textarea = composer.querySelectorAll('textarea')[0]
  const [saveBtn, cancelBtn] = composer.querySelectorAll('button')

  textarea.value = '   '
  await saveBtn.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} })
  assert.equal(submitted.length, 0)

  textarea.value = '  Why divide by sqrt(d_k)?  '
  await saveBtn.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} })
  assert.deepEqual(submitted, ['Why divide by sqrt(d_k)?'])

  await cancelBtn.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} })
  assert.equal(cancelled, true)

  // Inline edit card supports Ctrl+Enter save, Escape cancel, and recovers on rejection
  const editCalls = []
  let editCancelled = false
  let shouldReject = true
  const editCard = buildCommentCardElement(
    { id: 'c_edit', line_start: 5, line_end: 5, content: 'initial note' },
    {
      lineStart: 5,
      lineEnd: 5,
      isEditing: true,
      labels: { linePrefix: 'L', save: 'Save', cancel: 'Cancel', commentAria: 'Line comment' },
      onSaveEdit: async (item, text) => {
        if (shouldReject) throw new Error('network failed')
        editCalls.push([item.id, text])
      },
      onCancelEdit: () => {
        editCancelled = true
      },
    },
  )
  const editTextarea = editCard.querySelectorAll('textarea')[0]
  const [editSaveBtn] = editCard.querySelectorAll('button')
  assert.equal(editTextarea.value, 'initial note')

  // Rejection re-enables buttons so user can retry without losing input
  editTextarea.value = 'updated note'
  await editSaveBtn.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} })
  assert.equal(editSaveBtn.disabled, false)
  assert.equal(editTextarea.disabled, false)
  assert.equal(editCalls.length, 0)

  // Ctrl+Enter submits updated note
  shouldReject = false
  await editTextarea.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    ctrlKey: true,
    preventDefault() {},
    stopPropagation() {},
  })
  assert.deepEqual(editCalls, [['c_edit', 'updated note']])

  await editTextarea.dispatchEvent({
    type: 'keydown',
    key: 'Escape',
    preventDefault() {},
    stopPropagation() {},
  })
  assert.equal(editCancelled, true)
})

test('getSelectionRangeForState, multi-change line deltas, and missing container guard work accurately', () => {
  assert.throws(() => createPaper2CodeEditor(null), TypeError)

  const state = EditorState.create({ doc: 'alpha\nbeta\ngamma' })
  // Empty selection at line 2
  const emptyState = state.update({ selection: { anchor: state.doc.line(2).from } }).state
  assert.deepEqual(getSelectionRangeForState(emptyState), { code: '', lineStart: 2, lineEnd: 2 })

  // Line selection ending right at start of line 3 (trailing newline) stays anchored to line 2
  const line2From = state.doc.line(2).from
  const line3From = state.doc.line(3).from
  const line2SelState = state.update({ selection: { anchor: line2From, head: line3From } }).state
  assert.deepEqual(getSelectionRangeForState(line2SelState), {
    code: 'beta\n',
    lineStart: 2,
    lineEnd: 2,
  })

  // Pressing Enter at end of line 1 inserts below line 1 (fromLine = 2)
  const enterEndTr = state.update({
    changes: { from: state.doc.line(1).to, to: state.doc.line(1).to, insert: '\n' },
  })
  assert.deepEqual(extractLineChangesFromTransaction(enterEndTr), [
    { fromLine: 2, removedLines: 0, insertedLines: 1 },
  ])

  // Backspace joining line 2 onto line 1 merges line 2 into line 1
  const joinTr = state.update({
    changes: { from: state.doc.line(1).to, to: state.doc.line(2).from, insert: '' },
  })
  assert.deepEqual(extractLineChangesFromTransaction(joinTr), [
    { fromLine: 1, removedLines: 2, insertedLines: 1 },
  ])
})

test('createPaper2CodeDocumentState resets undo/redo history across programmatic document switches', () => {
  const editorStateBundle = createPaper2CodeEditorState({
    initialKeyLines: [1],
    initialComments: [{ id: 'cA', line_start: 1, line_end: 1, content: 'Concept A note' }],
  })
  const languageCompartment = new Compartment()

  // Initial Concept A state with a user edit recorded in undo history and an open composer
  let state = createPaper2CodeDocumentState({
    code: 'def concept_a():\n  return 1',
    language: 'python',
    keyLines: [1],
    comments: [{ id: 'cA', line_start: 1, line_end: 1, content: 'Concept A note' }],
    editorStateBundle,
    languageCompartment,
  })
  state = state.update({
    changes: { from: 0, to: state.doc.length, insert: 'def concept_a_edited():\n  return 42' },
    effects: editorStateBundle.setComposerEffect.of({ lineStart: 1, lineEnd: 1 }),
  }).state
  assert.equal(undoDepth(state), 1)
  assert.ok(editorStateBundle.getSnapshot(state).activeComposer !== null)

  // Programmatic switch to Concept B via the same state builder used by setDocument
  let nextState = createPaper2CodeDocumentState({
    code: 'def concept_b():\n  return 2',
    language: 'python',
    keyLines: [2],
    comments: [{ id: 'cB', line_start: 2, line_end: 2, content: 'Concept B note' }],
    editorStateBundle,
    languageCompartment,
  })

  assert.equal(nextState.doc.toString(), 'def concept_b():\n  return 2')
  assert.equal(undoDepth(nextState), 0)
  assert.equal(redoDepth(nextState), 0)
  assert.equal(editorStateBundle.getSnapshot(nextState).activeComposer, null)
  assert.equal(editorStateBundle.getSnapshot(nextState).editingCommentId, null)
  assert.deepEqual(editorStateBundle.getSnapshot(nextState).keyLines, [2])
  assert.deepEqual(
    editorStateBundle.getSnapshot(nextState).comments.map((c) => c.id),
    ['cB'],
  )

  // Running undo on the new document must be a no-op and never revert to Concept A
  const revertedBeforeEdit = undo({ state: nextState, dispatch: (tr) => { nextState = tr.state } })
  assert.equal(revertedBeforeEdit, false)
  assert.equal(nextState.doc.toString(), 'def concept_b():\n  return 2')

  // Subsequent user edits on Concept B undo cleanly back to Concept B's baseline and stop
  nextState = nextState.update({
    changes: { from: 0, to: nextState.doc.length, insert: 'def concept_b_v2():\n  return 99' },
  }).state
  assert.equal(undoDepth(nextState), 1)
  const revertedToB = undo({ state: nextState, dispatch: (tr) => { nextState = tr.state } })
  assert.equal(revertedToB, true)
  assert.equal(nextState.doc.toString(), 'def concept_b():\n  return 2')
  assert.equal(undoDepth(nextState), 0)
  const revertedPastB = undo({ state: nextState, dispatch: (tr) => { nextState = tr.state } })
  assert.equal(revertedPastB, false)
  assert.equal(nextState.doc.toString(), 'def concept_b():\n  return 2')
})
