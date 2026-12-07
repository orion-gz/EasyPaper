/**
 * CodeMirror 6 interactive code editor with key-line highlights, gutter `+`
 * comment creation, safe line-anchored comment widgets, and line-delta anchor
 * remapping. Zero top-level DOM/CSS side effects so pure helpers and CodeMirror
 * StateField logic can be unit tested directly in Node.
 */

import { Annotation, Compartment, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state'
import {
  Decoration,
  EditorView,
  GutterMarker,
  WidgetType,
  drawSelection,
  gutter,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view'
import { HighlightStyle, bracketMatching, indentOnInput, syntaxHighlighting } from '@codemirror/language'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { python } from '@codemirror/lang-python'
import { cpp } from '@codemirror/lang-cpp'
import { javascript } from '@codemirror/lang-javascript'
import { rust } from '@codemirror/lang-rust'
import { java } from '@codemirror/lang-java'
import { tags } from '@lezer/highlight'
import { remapCommentAnchors } from './paper2codeModel.js'

const DEFAULT_DEBOUNCE_MS = 800

const DEFAULT_LABELS = Object.freeze({
  addComment: 'Add comment',
  edit: 'Edit',
  delete: 'Delete',
  save: 'Save',
  cancel: 'Cancel',
  askAi: 'Ask AI',
  commentPlaceholder: 'Add a comment on this code...',
  linePrefix: 'L',
  commentAria: 'Line comment',
  keyLineLabel: 'Key line',
})

const programmaticDocAnnotation = Annotation.define()
let cachedThemeExtension = null

function resolveLabels(labels = {}) {
  const resolved = { ...DEFAULT_LABELS }
  if (labels && typeof labels === 'object') {
    for (const [key, value] of Object.entries(labels)) {
      if (value !== undefined && value !== null) resolved[key] = String(value)
    }
  }
  return resolved
}

function countNewlines(text) {
  if (!text) return 0
  const str = String(text)
  let count = 0
  for (let i = 0; i < str.length; i += 1) {
    if (str.charCodeAt(i) === 10) count += 1
  }
  return count
}

function formatLineLabel(lineStart, lineEnd, labels) {
  const prefix = labels?.linePrefix ?? 'L'
  if (lineStart === lineEnd) return `${prefix}${lineStart}`
  return `${prefix}${lineStart}\u2013${prefix}${lineEnd}`
}

function scheduleFocus(el, selectAll = false) {
  if (!el || typeof el.focus !== 'function') return
  const run = () => {
    try {
      el.focus()
      if (selectAll && typeof el.select === 'function') el.select()
    } catch {
      // Ignore focus errors if element was detached before callback ran.
    }
  }
  if (typeof globalThis.requestAnimationFrame === 'function') {
    globalThis.requestAnimationFrame(run)
  } else {
    queueMicrotask(run)
  }
}

/**
 * Resolve a CodeMirror 6 language extension for the given identifier, falling
 * back cleanly to plain text (`[]`) for languages without a bundled parser.
 */
export function resolveLanguageExtension(language) {
  const key = String(language ?? '').trim().toLowerCase()
  switch (key) {
    case 'python':
    case 'py':
      return python()
    case 'cpp':
    case 'c++':
    case 'c':
    case 'cuda':
    case 'cu':
    case 'h':
    case 'hpp':
    case 'cuh':
      return cpp()
    case 'javascript':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return javascript({ jsx: key === 'jsx' })
    case 'typescript':
    case 'ts':
    case 'tsx':
      return javascript({ typescript: true, jsx: key === 'tsx' })
    case 'rust':
    case 'rs':
      return rust()
    case 'java':
      return java()
    default:
      return []
  }
}

/**
 * Clamp a 1-based line range `[lineStart, lineEnd]` within `[1, max(1, lineCount)]`
 * so CodeMirror line and block-widget decorations can never throw out-of-range errors.
 */
export function clampLineRange(lineStart, lineEnd, lineCount) {
  const maxLine = Math.max(1, Math.trunc(Number(lineCount) || 1))
  const rawStart = Number(lineStart)
  const parsedStart = Number.isFinite(rawStart) ? Math.trunc(rawStart) : 1
  const clampedStart = Math.min(maxLine, Math.max(1, parsedStart))

  const rawEnd = lineEnd == null ? clampedStart : Number(lineEnd)
  const parsedEnd = Number.isFinite(rawEnd) ? Math.trunc(rawEnd) : clampedStart
  const clampedEnd = Math.min(maxLine, Math.max(clampedStart, parsedEnd))

  return { lineStart: clampedStart, lineEnd: clampedEnd }
}

/**
 * Extract sequential `{ fromLine, removedLines, insertedLines }` hunks from a
 * CodeMirror transaction for `remapCommentAnchors`.
 */
export function extractLineChangesFromTransaction(tr) {
  if (!tr || !tr.changes || !tr.startState?.doc || !tr.newDoc) return []
  const oldDoc = tr.startState.doc
  const newDoc = tr.newDoc
  const changes = []

  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    const removedText = oldDoc.sliceString(fromA, toA)
    const insertedText = inserted.toString()
    const removedNewlines = countNewlines(removedText)
    const insertedNewlines = countNewlines(insertedText)
    if (removedNewlines === 0 && insertedNewlines === 0) return

    const newLine = newDoc.lineAt(fromB)
    const oldLine = oldDoc.lineAt(fromA)

    if (removedNewlines === 0) {
      if (fromA === toA && fromB === newLine.from) {
        changes.push({ fromLine: newLine.number, removedLines: 0, insertedLines: insertedNewlines })
      } else if (fromA === toA && fromB === newLine.to && insertedText.startsWith('\n')) {
        changes.push({ fromLine: newLine.number + 1, removedLines: 0, insertedLines: insertedNewlines })
      } else if (fromA < toA) {
        changes.push({ fromLine: newLine.number, removedLines: 1, insertedLines: 1 + insertedNewlines })
      } else {
        changes.push({ fromLine: newLine.number + 1, removedLines: 0, insertedLines: insertedNewlines })
      }
      return
    }

    if (insertedNewlines === 0 && fromA === oldLine.to && removedText.startsWith('\n')) {
      changes.push({
        fromLine: newLine.number,
        removedLines: removedNewlines + 1,
        insertedLines: 1,
      })
      return
    }

    changes.push({
      fromLine: newLine.number,
      removedLines: removedNewlines,
      insertedLines: insertedNewlines,
    })
  })

  return changes
}

/**
 * Compute `{ fromLine, removedLines, insertedLines }` either from raw text
 * slices `(fromLine, removedText, insertedText)` or from a CodeMirror Transaction.
 */
export function extractLineDeltaFromTransaction(fromLineOrTr, removedText, insertedText) {
  if (typeof fromLineOrTr === 'object' && fromLineOrTr !== null && fromLineOrTr.changes) {
    const changes = extractLineChangesFromTransaction(fromLineOrTr)
    if (changes.length === 0) return { fromLine: 1, removedLines: 0, insertedLines: 0 }
    if (changes.length === 1) return changes[0]
    return {
      fromLine: changes[0].fromLine,
      removedLines: changes.reduce((sum, item) => sum + item.removedLines, 0),
      insertedLines: changes.reduce((sum, item) => sum + item.insertedLines, 0),
    }
  }

  const fromLine = Math.max(1, Math.trunc(Number(fromLineOrTr) || 1))
  return {
    fromLine,
    removedLines: countNewlines(removedText),
    insertedLines: countNewlines(insertedText),
  }
}

function createActionButton(className, text, onClick) {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = `p2c-cm-comment-btn ${className}`.trim()
  btn.textContent = text
  btn.addEventListener('click', (event) => {
    event.preventDefault?.()
    event.stopPropagation?.()
    onClick?.(event)
  })
  return btn
}

function wireTextareaShortcuts(textarea, { onSubmit, onCancel }) {
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault?.()
      event.stopPropagation?.()
      onCancel?.()
      return
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault?.()
      event.stopPropagation?.()
      onSubmit?.()
    }
  })
}

function createCommentFormNodes({ initialContent, labels, onSubmit, onCancel }) {
  const textarea = document.createElement('textarea')
  textarea.className = 'p2c-cm-comment-textarea'
  textarea.rows = 3
  textarea.placeholder = labels.commentPlaceholder
  textarea.value = String(initialContent ?? '')

  const footer = document.createElement('div')
  footer.className = 'p2c-cm-comment-composer-actions'

  let pending = false
  let saveBtn
  let cancelBtn

  const handleSubmit = async () => {
    if (pending) return
    const trimmed = String(textarea.value ?? '').trim()
    if (!trimmed) {
      textarea.focus?.()
      return
    }
    pending = true
    saveBtn.disabled = true
    cancelBtn.disabled = true
    textarea.disabled = true
    let failed = false
    try {
      await onSubmit?.(trimmed)
    } catch {
      failed = true
    } finally {
      pending = false
      saveBtn.disabled = false
      cancelBtn.disabled = false
      textarea.disabled = false
      if (failed) textarea.focus?.()
    }
  }

  const handleCancel = () => {
    if (pending) return
    onCancel?.()
  }

  saveBtn = createActionButton('p2c-cm-comment-save', labels.save, handleSubmit)
  cancelBtn = createActionButton('p2c-cm-comment-cancel', labels.cancel, handleCancel)
  wireTextareaShortcuts(textarea, { onSubmit: handleSubmit, onCancel: handleCancel })

  footer.append(saveBtn, cancelBtn)
  return { textarea, footer }
}

function createCommentHeaderNode(lineText) {
  const header = document.createElement('div')
  header.className = 'p2c-cm-comment-header'

  const lineBadge = document.createElement('span')
  lineBadge.className = 'p2c-cm-comment-line'
  lineBadge.textContent = lineText
  header.append(lineBadge)
  return header
}

/**
 * Render an anchored comment card (or inline edit form) using safe DOM APIs
 * (`textContent` / `value` only — never `innerHTML`).
 */
export function buildCommentCardElement(comment, options = {}) {
  const labels = resolveLabels(options.labels)
  const lineStart = options.lineStart ?? comment?.line_start ?? 1
  const lineEnd = options.lineEnd ?? comment?.line_end ?? lineStart
  const lineText = formatLineLabel(lineStart, lineEnd, labels)
  const isEditing = Boolean(options.isEditing)

  const card = document.createElement('div')
  card.className = isEditing ? 'p2c-cm-comment-card is-editing' : 'p2c-cm-comment-card'
  card.setAttribute('role', 'article')
  card.setAttribute('aria-label', `${labels.commentAria} ${lineText}`)
  if (comment?.id != null) {
    card.dataset.commentId = String(comment.id)
  }

  const header = createCommentHeaderNode(lineText)

  if (!isEditing) {
    const actions = document.createElement('div')
    actions.className = 'p2c-cm-comment-actions'

    const askBtn = createActionButton('p2c-cm-comment-ask', labels.askAi, () => {
      options.onAskComment?.(comment)
    })
    const editBtn = createActionButton('p2c-cm-comment-edit', labels.edit, () => {
      options.onStartEdit?.(comment)
    })
    const deleteBtn = createActionButton('p2c-cm-comment-delete', labels.delete, () => {
      options.onDeleteComment?.(comment)
    })

    actions.append(askBtn, editBtn, deleteBtn)
    header.append(actions)

    const body = document.createElement('div')
    body.className = 'p2c-cm-comment-body'
    body.textContent = String(comment?.content ?? '')

    card.append(header, body)
    return card
  }

  const { textarea, footer } = createCommentFormNodes({
    initialContent: comment?.content ?? '',
    labels,
    onSubmit: (trimmed) => options.onSaveEdit?.(comment, trimmed),
    onCancel: () => options.onCancelEdit?.(comment),
  })
  card.append(header, textarea, footer)
  return card
}

/**
 * Render the inline comment composer widget using safe DOM APIs only.
 */
export function buildCommentComposerElement(options = {}) {
  const labels = resolveLabels(options.labels)
  const lineStart = options.lineStart ?? 1
  const lineEnd = options.lineEnd ?? lineStart
  const lineText = formatLineLabel(lineStart, lineEnd, labels)

  const wrapper = document.createElement('div')
  wrapper.className = 'p2c-cm-comment-composer'
  wrapper.setAttribute('role', 'form')
  wrapper.setAttribute('aria-label', `${labels.addComment} ${lineText}`)

  const header = createCommentHeaderNode(lineText)
  const { textarea, footer } = createCommentFormNodes({
    initialContent: options.initialContent ?? '',
    labels,
    onSubmit: options.onSubmit,
    onCancel: options.onCancel,
  })
  wrapper.append(header, textarea, footer)
  return wrapper
}

class CommentCardWidget extends WidgetType {
  constructor({ comment, lineStart, lineEnd, isEditing, labels, handlers }) {
    super()
    this.comment = comment
    this.lineStart = lineStart
    this.lineEnd = lineEnd
    this.isEditing = Boolean(isEditing)
    this.labels = labels
    this.handlers = handlers
  }

  eq(other) {
    if (!(other instanceof CommentCardWidget)) return false
    return (
      other.comment?.id === this.comment?.id &&
      other.comment?.content === this.comment?.content &&
      other.lineStart === this.lineStart &&
      other.lineEnd === this.lineEnd &&
      other.isEditing === this.isEditing &&
      other.labels === this.labels
    )
  }

  updateDOM(dom, _view, from) {
    if (
      !this.isEditing ||
      !(from instanceof CommentCardWidget) ||
      !from.isEditing ||
      from.comment?.id !== this.comment?.id ||
      !dom._p2cCommentRef
    ) {
      return false
    }
    dom._p2cCommentRef.current = this.comment
    const badge = dom.querySelector?.('.p2c-cm-comment-line')
    if (!badge) return false
    const lineText = formatLineLabel(this.lineStart, this.lineEnd, this.labels)
    badge.textContent = lineText
    dom.setAttribute?.('aria-label', `${this.labels.commentAria} ${lineText}`)
    return true
  }

  toDOM() {
    const commentRef = { current: this.comment }
    const dom = buildCommentCardElement(this.comment, {
      lineStart: this.lineStart,
      lineEnd: this.lineEnd,
      isEditing: this.isEditing,
      labels: this.labels,
      onAskComment: () => this.handlers?.onAskComment?.(commentRef.current),
      onStartEdit: () => this.handlers?.onStartEdit?.(commentRef.current),
      onSaveEdit: (_c, nextContent) => this.handlers?.onSaveEdit?.(commentRef.current, nextContent),
      onCancelEdit: () => this.handlers?.onCancelEdit?.(commentRef.current),
      onDeleteComment: () => this.handlers?.onDeleteComment?.(commentRef.current),
    })
    dom._p2cCommentRef = commentRef
    if (this.isEditing) {
      const textarea = dom.querySelector?.('.p2c-cm-comment-textarea')
      scheduleFocus(textarea, false)
    }
    return dom
  }

  ignoreEvent() {
    return true
  }
}

class CommentComposerWidget extends WidgetType {
  constructor({ lineStart, lineEnd, labels, handlers }) {
    super()
    this.lineStart = lineStart
    this.lineEnd = lineEnd
    this.labels = labels
    this.handlers = handlers
  }

  eq(other) {
    if (!(other instanceof CommentComposerWidget)) return false
    return (
      other.lineStart === this.lineStart &&
      other.lineEnd === this.lineEnd &&
      other.labels === this.labels
    )
  }

  updateDOM(dom) {
    const badge = dom.querySelector?.('.p2c-cm-comment-line')
    if (!badge || !dom._p2cRange) return false
    dom._p2cRange.lineStart = this.lineStart
    dom._p2cRange.lineEnd = this.lineEnd
    badge.textContent = formatLineLabel(this.lineStart, this.lineEnd, this.labels)
    dom.setAttribute?.('aria-label', `${this.labels.addComment} ${badge.textContent}`)
    return true
  }

  toDOM() {
    const rangeRef = { lineStart: this.lineStart, lineEnd: this.lineEnd }
    const dom = buildCommentComposerElement({
      lineStart: this.lineStart,
      lineEnd: this.lineEnd,
      labels: this.labels,
      onSubmit: (content) => this.handlers?.onSubmitComposer?.(rangeRef.lineStart, rangeRef.lineEnd, content),
      onCancel: () => this.handlers?.onCancelComposer?.(),
    })
    dom._p2cRange = rangeRef
    const textarea = dom.querySelector?.('.p2c-cm-comment-textarea')
    scheduleFocus(textarea, false)
    return dom
  }

  ignoreEvent() {
    return true
  }
}

function sanitizeKeyLines(keyLines, lineCount) {
  if (!Array.isArray(keyLines)) return []
  const seen = new Set()
  const out = []
  for (const raw of keyLines) {
    if (raw == null || raw === '') continue
    const num = Number(raw)
    if (!Number.isFinite(num)) continue
    const { lineStart } = clampLineRange(num, num, lineCount)
    if (!seen.has(lineStart)) {
      seen.add(lineStart)
      out.push(lineStart)
    }
  }
  out.sort((a, b) => a - b)
  return out
}

function clampComments(comments, lineCount) {
  if (!Array.isArray(comments)) return []
  return comments
    .filter((comment) => comment && typeof comment === 'object')
    .map((comment) => {
      const clamped = clampLineRange(comment.line_start, comment.line_end, lineCount)
      return {
        ...comment,
        line_start: clamped.lineStart,
        line_end: clamped.lineEnd,
      }
    })
}

function clampComposer(composer, lineCount) {
  if (!composer || typeof composer !== 'object') return null
  return clampLineRange(composer.lineStart, composer.lineEnd, lineCount)
}

function remapKeyLines(keyLines, lineChanges, lineCount) {
  if (!Array.isArray(keyLines) || keyLines.length === 0) return []
  const mapped = remapCommentAnchors(
    keyLines.map((ln) => ({ line_start: ln, line_end: ln })),
    lineChanges,
    lineCount,
  )
  return sanitizeKeyLines(
    mapped.map((item) => item.line_start),
    lineCount,
  )
}

function buildDecorationsForDoc(doc, { keyLines, comments, activeComposer, editingCommentId, labels, handlers }) {
  const decos = []
  const keyLineAttr = labels?.keyLineLabel ? { 'data-key-line': labels.keyLineLabel } : {}

  for (const lineNum of keyLines) {
    const { lineStart } = clampLineRange(lineNum, lineNum, doc.lines)
    const line = doc.line(lineStart)
    decos.push(
      Decoration.line({
        attributes: {
          class: 'p2c-cm-key-line',
          ...keyLineAttr,
        },
      }).range(line.from),
    )
  }

  const orderedComments = [...comments].sort((a, b) => {
    if (a.line_end !== b.line_end) return a.line_end - b.line_end
    if (a.line_start !== b.line_start) return a.line_start - b.line_start
    return String(a.id ?? '').localeCompare(String(b.id ?? ''))
  })

  for (const comment of orderedComments) {
    const clamped = clampLineRange(comment.line_start, comment.line_end, doc.lines)
    const anchorLine = doc.line(clamped.lineEnd)
    const isEditing = editingCommentId != null && comment.id === editingCommentId
    decos.push(
      Decoration.widget({
        widget: new CommentCardWidget({
          comment,
          lineStart: clamped.lineStart,
          lineEnd: clamped.lineEnd,
          isEditing,
          labels,
          handlers,
        }),
        block: true,
        side: 1,
      }).range(anchorLine.to),
    )
  }

  if (activeComposer) {
    const clamped = clampLineRange(activeComposer.lineStart, activeComposer.lineEnd, doc.lines)
    const anchorLine = doc.line(clamped.lineEnd)
    decos.push(
      Decoration.widget({
        widget: new CommentComposerWidget({
          lineStart: clamped.lineStart,
          lineEnd: clamped.lineEnd,
          labels,
          handlers,
        }),
        block: true,
        side: 2,
      }).range(anchorLine.to),
    )
  }

  return Decoration.set(decos, true)
}

/**
 * Create a self-contained CodeMirror 6 StateField + effects bundle that tracks
 * key lines, line-anchored comments, and the inline comment composer across
 * document edits while guaranteeing every decoration is clamped within `doc.lines`.
 */
export function createPaper2CodeEditorState(options = {}) {
  const setCommentsEffect = StateEffect.define()
  const setKeyLinesEffect = StateEffect.define()
  const setComposerEffect = StateEffect.define()
  const setEditingCommentEffect = StateEffect.define()

  const initialLabels = resolveLabels(options.labels)
  const handlers = options.handlers || {}

  const createInitialValue = (state, overrideOpts = {}) => {
    const lineCount = state.doc.lines
    const keyLines = sanitizeKeyLines(
      overrideOpts.keyLines !== undefined ? overrideOpts.keyLines : options.initialKeyLines,
      lineCount,
    )
    const comments = clampComments(
      overrideOpts.comments !== undefined ? overrideOpts.comments : options.initialComments,
      lineCount,
    )
    const activeComposer = clampComposer(
      overrideOpts.composer !== undefined ? overrideOpts.composer : options.initialComposer,
      lineCount,
    )
    const editingCommentId = null
    return {
      keyLines,
      comments,
      activeComposer,
      editingCommentId,
      decorations: buildDecorationsForDoc(state.doc, {
        keyLines,
        comments,
        activeComposer,
        editingCommentId,
        labels: initialLabels,
        handlers,
      }),
    }
  }

  const stateField = StateField.define({
    create(state) {
      return createInitialValue(state)
    },
    update(value, tr) {
      let { keyLines, comments, activeComposer, editingCommentId } = value
      let dirty = false

      if (tr.docChanged) {
        const lineChanges = extractLineChangesFromTransaction(tr)
        const nextLineCount = tr.newDoc.lines
        comments = remapCommentAnchors(comments, lineChanges, nextLineCount)
        keyLines = remapKeyLines(keyLines, lineChanges, nextLineCount)
        if (activeComposer) {
          const mapped = remapCommentAnchors(
            [{ line_start: activeComposer.lineStart, line_end: activeComposer.lineEnd }],
            lineChanges,
            nextLineCount,
          )[0]
          activeComposer = clampComposer(
            { lineStart: mapped.line_start, lineEnd: mapped.line_end },
            nextLineCount,
          )
        }
        dirty = true
      }

      for (const effect of tr.effects) {
        if (effect.is(setKeyLinesEffect)) {
          keyLines = sanitizeKeyLines(effect.value, tr.newDoc.lines)
          dirty = true
        } else if (effect.is(setCommentsEffect)) {
          comments = clampComments(effect.value, tr.newDoc.lines)
          if (editingCommentId != null && !comments.some((c) => c.id === editingCommentId)) {
            editingCommentId = null
          }
          dirty = true
        } else if (effect.is(setComposerEffect)) {
          activeComposer = clampComposer(effect.value, tr.newDoc.lines)
          dirty = true
        } else if (effect.is(setEditingCommentEffect)) {
          editingCommentId = effect.value ?? null
          dirty = true
        }
      }

      if (!dirty) return value

      return {
        keyLines,
        comments,
        activeComposer,
        editingCommentId,
        decorations: buildDecorationsForDoc(tr.newDoc, {
          keyLines,
          comments,
          activeComposer,
          editingCommentId,
          labels: initialLabels,
          handlers,
        }),
      }
    },
    provide: (field) => EditorView.decorations.from(field, (val) => val.decorations),
  })

  return {
    extension: stateField,
    stateField,
    initExtension(overrideOpts = {}) {
      return stateField.init((state) => createInitialValue(state, overrideOpts))
    },
    setCommentsEffect,
    setKeyLinesEffect,
    setComposerEffect,
    setEditingCommentEffect,
    getSnapshot(state) {
      return state.field(stateField)
    },
  }
}

/**
 * Create a fresh CodeMirror `EditorState` with an empty undo/redo `history()`
 * stack so programmatic document switches never leak undo history across concepts.
 */
export function createPaper2CodeDocumentState({
  code = '',
  language = '',
  keyLines = [],
  comments = [],
  editorStateBundle,
  languageCompartment,
  extraExtensions = [],
} = {}) {
  const bundle = editorStateBundle || createPaper2CodeEditorState({ initialKeyLines: keyLines, initialComments: comments })
  const langCompartment = languageCompartment || new Compartment()
  return EditorState.create({
    doc: String(code ?? ''),
    extensions: [
      history(),
      langCompartment.of(resolveLanguageExtension(language)),
      bundle.initExtension({ keyLines, comments, composer: null }),
      ...extraExtensions,
    ],
  })
}

function getPaper2CodeTheme() {
  if (cachedThemeExtension) return cachedThemeExtension
  const editorTheme = EditorView.theme({
    '&': {
      backgroundColor: 'var(--bg-secondary, var(--bg-surface, #0d0b16))',
      color: 'var(--text-primary, #f3f4f6)',
      border: '1px solid var(--border-color, var(--border-strong, rgba(255, 255, 255, 0.1)))',
      borderRadius: 'var(--radius-md, 10px)',
      fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
      fontSize: '13px',
      lineHeight: '1.6',
      '--p2c-syn-comment': '#8b949e',
      '--p2c-syn-keyword': '#c084fc',
      '--p2c-syn-string': '#86efac',
      '--p2c-syn-number': '#fbbf24',
      '--p2c-syn-function': '#60a5fa',
      '--p2c-syn-type': '#2dd4bf',
      '--p2c-syn-variable': '#e5e7eb',
      '--p2c-syn-self': '#f472b6',
      '--p2c-syn-operator': '#93c5fd',
      '--p2c-syn-meta': '#f59e0b',
    },
    'body.light-theme &': {
      '--p2c-syn-comment': '#64748b',
      '--p2c-syn-keyword': '#7c3aed',
      '--p2c-syn-string': '#15803d',
      '--p2c-syn-number': '#b45309',
      '--p2c-syn-function': '#1d4ed8',
      '--p2c-syn-type': '#0f766e',
      '--p2c-syn-variable': '#0f172a',
      '--p2c-syn-self': '#be185d',
      '--p2c-syn-operator': '#2563eb',
      '--p2c-syn-meta': '#c2410c',
    },
    '&.cm-focused': {
      outline: 'none',
      borderColor: 'var(--accent, var(--accent-mid, #2563eb))',
    },
    '.cm-scroller': {
      fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
      overflow: 'auto',
    },
    '.cm-content': {
      padding: '10px 0',
      caretColor: 'var(--accent, var(--accent-mid, #2563eb))',
    },
    '.cm-gutters': {
      backgroundColor: 'var(--bg-elevated, rgba(23, 20, 38, 0.75))',
      color: 'var(--text-muted, #9ca3af)',
      borderRight: '1px solid var(--border-color, var(--border-strong, rgba(255, 255, 255, 0.1)))',
      userSelect: 'none',
    },
    '.cm-activeLineGutter': {
      backgroundColor: 'var(--bg-hover, rgba(39, 34, 64, 0.8))',
      color: 'var(--text-primary, #f3f4f6)',
    },
    '.cm-activeLine': {
      backgroundColor: 'var(--control-accent-soft, rgba(37, 99, 235, 0.08))',
    },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
      backgroundColor: 'var(--control-accent-soft, rgba(37, 99, 235, 0.24))',
    },
    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: 'var(--accent, var(--accent-mid, #2563eb))',
    },
    '.cm-line.p2c-cm-key-line': {
      borderLeft: '3px solid var(--accent, var(--accent-mid, #2563eb))',
      backgroundColor: 'var(--control-accent-soft, rgba(37, 99, 235, 0.12))',
      paddingLeft: '6px',
    },
    '.p2c-cm-comment-gutter .cm-gutterElement': {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '0 4px',
    },
    '.p2c-cm-gutter-add-btn': {
      width: '18px',
      height: '18px',
      borderRadius: '4px',
      border: '1px solid transparent',
      background: 'transparent',
      color: 'var(--text-muted, #9ca3af)',
      fontSize: '13px',
      lineHeight: '1',
      cursor: 'pointer',
      opacity: '0.45',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      transition: 'opacity 0.12s ease, background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease',
    },
    '.cm-gutterElement:hover .p2c-cm-gutter-add-btn, .p2c-cm-gutter-add-btn:focus-visible': {
      opacity: '1',
      color: 'var(--control-accent-text, #93c5fd)',
      backgroundColor: 'var(--control-accent-soft, rgba(37, 99, 235, 0.16))',
      borderColor: 'var(--control-accent-border, #3b82f6)',
    },
    '.p2c-cm-comment-card, .p2c-cm-comment-composer': {
      margin: '6px 14px 8px 18px',
      padding: '10px 12px',
      borderRadius: 'var(--radius-sm, 6px)',
      border: '1px solid var(--border-color, var(--border-strong, rgba(255, 255, 255, 0.1)))',
      borderLeft: '3px solid var(--accent, var(--accent-mid, #2563eb))',
      backgroundColor: 'var(--bg-elevated, rgba(23, 20, 38, 0.85))',
      color: 'var(--text-primary, #f3f4f6)',
      fontFamily: "var(--font-body, -apple-system, BlinkMacSystemFont, system-ui, sans-serif)",
      fontSize: '12.5px',
      lineHeight: '1.5',
      whiteSpace: 'normal',
    },
    '.p2c-cm-comment-header': {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '8px',
      marginBottom: '6px',
    },
    '.p2c-cm-comment-line': {
      fontFamily: "var(--font-mono, 'JetBrains Mono', monospace)",
      fontSize: '11px',
      fontWeight: '600',
      padding: '1px 6px',
      borderRadius: '4px',
      backgroundColor: 'var(--control-accent-soft, rgba(37, 99, 235, 0.16))',
      color: 'var(--control-accent-text, #93c5fd)',
    },
    '.p2c-cm-comment-actions, .p2c-cm-comment-composer-actions': {
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      flexWrap: 'wrap',
    },
    '.p2c-cm-comment-composer-actions': {
      marginTop: '8px',
      justifyContent: 'flex-end',
    },
    '.p2c-cm-comment-btn': {
      border: '1px solid var(--border-color, var(--border-strong, rgba(255, 255, 255, 0.12)))',
      borderRadius: '5px',
      background: 'var(--bg-surface, transparent)',
      color: 'var(--text-secondary, #a1a1aa)',
      padding: '2px 8px',
      fontSize: '11px',
      cursor: 'pointer',
    },
    '.p2c-cm-comment-btn:hover': {
      backgroundColor: 'var(--bg-hover, rgba(39, 34, 64, 0.8))',
      color: 'var(--text-primary, #f3f4f6)',
    },
    '.p2c-cm-comment-btn.p2c-cm-comment-save': {
      backgroundColor: 'var(--accent, var(--accent-mid, #2563eb))',
      borderColor: 'var(--accent, var(--accent-mid, #2563eb))',
      color: '#ffffff',
    },
    '.p2c-cm-comment-btn.p2c-cm-comment-delete:hover': {
      color: 'var(--danger-text, #f87171)',
      borderColor: 'var(--error, #ef4444)',
    },
    '.p2c-cm-comment-body': {
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
      color: 'var(--text-primary, #f3f4f6)',
    },
    '.p2c-cm-comment-textarea': {
      width: '100%',
      minHeight: '60px',
      resize: 'vertical',
      padding: '8px 10px',
      borderRadius: '6px',
      border: '1px solid var(--border-color, var(--border-strong, rgba(255, 255, 255, 0.14)))',
      backgroundColor: 'var(--bg-secondary, var(--bg-base, #06050a))',
      color: 'var(--text-primary, #f3f4f6)',
      fontFamily: 'inherit',
      fontSize: '12.5px',
      lineHeight: '1.5',
    },
    '.p2c-cm-comment-textarea:focus': {
      outline: 'none',
      borderColor: 'var(--accent, var(--accent-mid, #2563eb))',
    },
  })

  const highlightStyle = HighlightStyle.define([
    { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment], color: 'var(--p2c-syn-comment)', fontStyle: 'italic' },
    {
      tag: [
        tags.keyword,
        tags.controlKeyword,
        tags.definitionKeyword,
        tags.moduleKeyword,
        tags.operatorKeyword,
        tags.modifier,
      ],
      color: 'var(--p2c-syn-keyword)',
      fontWeight: '500',
    },
    { tag: [tags.string, tags.docString, tags.character, tags.special(tags.string)], color: 'var(--p2c-syn-string)' },
    { tag: [tags.number, tags.integer, tags.float, tags.bool, tags.null, tags.atom], color: 'var(--p2c-syn-number)' },
    {
      tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName],
      color: 'var(--p2c-syn-function)',
    },
    { tag: [tags.typeName, tags.className, tags.namespace, tags.definition(tags.className)], color: 'var(--p2c-syn-type)' },
    { tag: [tags.variableName, tags.propertyName, tags.attributeName], color: 'var(--p2c-syn-variable)' },
    { tag: [tags.self, tags.definition(tags.variableName)], color: 'var(--p2c-syn-self)' },
    { tag: [tags.operator, tags.punctuation, tags.bracket, tags.separator], color: 'var(--p2c-syn-operator)' },
    { tag: [tags.meta, tags.annotation, tags.processingInstruction], color: 'var(--p2c-syn-meta)' },
    { tag: tags.invalid, color: 'var(--error, #ef4444)', textDecoration: 'underline wavy' },
  ])

  cachedThemeExtension = [editorTheme, syntaxHighlighting(highlightStyle)]
  return cachedThemeExtension
}

class AddCommentGutterMarker extends GutterMarker {
  constructor(titleText) {
    super()
    this.titleText = titleText
  }

  eq(other) {
    return other instanceof AddCommentGutterMarker && other.titleText === this.titleText
  }

  toDOM() {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'p2c-cm-gutter-add-btn'
    btn.textContent = '+'
    btn.title = this.titleText
    btn.setAttribute('aria-label', this.titleText)
    return btn
  }
}

/**
 * Compute `{ code, lineStart, lineEnd }` for the main selection in a CodeMirror
 * EditorState, trimming trailing line-boundary selections cleanly.
 */
export function getSelectionRangeForState(state) {
  const sel = state.selection.main
  if (sel.empty) {
    const lineNum = state.doc.lineAt(sel.head).number
    return { code: '', lineStart: lineNum, lineEnd: lineNum }
  }
  const lineStart = state.doc.lineAt(sel.from).number
  const endLine = state.doc.lineAt(sel.to)
  const lineEnd =
    sel.to > sel.from && sel.to === endLine.from
      ? Math.max(lineStart, state.doc.lineAt(sel.to - 1).number)
      : endLine.number
  return {
    code: state.sliceDoc(sel.from, sel.to),
    lineStart,
    lineEnd,
  }
}

/**
 * Mount a CodeMirror 6 Paper2Code editor into `containerEl`.
 */
export function createPaper2CodeEditor(containerEl, options = {}) {
  if (!containerEl) {
    throw new TypeError('containerEl is required to create Paper2Code editor')
  }

  const labels = resolveLabels(options.labels)
  const debounceMs = Number.isFinite(Number(options.debounceMs)) ? Math.max(0, Number(options.debounceMs)) : DEFAULT_DEBOUNCE_MS
  const languageCompartment = new Compartment()

  let currentLanguage = String(options.language ?? '')
  let debounceTimer = null
  let pendingSave = null
  let destroyed = false
  let view = null

  const clearPendingSave = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    pendingSave = null
  }

  const emitPendingSave = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    const payload = pendingSave
    pendingSave = null
    if (payload && !destroyed) {
      options.onCodeChange?.(payload.code, payload.commentAnchors)
    }
  }

  const openComposer = (lineStart, lineEnd = lineStart) => {
    if (!view || destroyed) return
    const clamped = clampLineRange(lineStart, lineEnd, view.state.doc.lines)
    view.dispatch({
      effects: [
        editorStateBundle.setEditingCommentEffect.of(null),
        editorStateBundle.setComposerEffect.of(clamped),
      ],
    })
  }

  const closeComposer = () => {
    if (!view || destroyed) return
    view.dispatch({
      effects: editorStateBundle.setComposerEffect.of(null),
    })
  }

  const handlers = {
    onAskComment: (comment) => {
      options.onAskComment?.(comment)
    },
    onStartEdit: (comment) => {
      if (!view || destroyed || !comment) return
      view.dispatch({
        effects: [
          editorStateBundle.setComposerEffect.of(null),
          editorStateBundle.setEditingCommentEffect.of(comment.id ?? null),
        ],
      })
    },
    onSaveEdit: async (comment, nextContent) => {
      await options.onEditComment?.(comment, nextContent)
      if (view && !destroyed) {
        view.dispatch({
          effects: editorStateBundle.setEditingCommentEffect.of(null),
        })
      }
    },
    onCancelEdit: () => {
      if (!view || destroyed) return
      view.dispatch({
        effects: editorStateBundle.setEditingCommentEffect.of(null),
      })
    },
    onDeleteComment: (comment) => {
      options.onDeleteComment?.(comment)
    },
    onSubmitComposer: async (lineStart, lineEnd, content) => {
      await options.onRequestAddComment?.({ lineStart, lineEnd, content })
      closeComposer()
    },
    onCancelComposer: () => {
      closeComposer()
    },
  }

  const editorStateBundle = createPaper2CodeEditorState({
    initialKeyLines: options.keyLines,
    initialComments: options.comments,
    labels,
    handlers,
  })

  const addCommentMarker = new AddCommentGutterMarker(labels.gutterAddTitle || labels.addComment)

  const commentGutter = gutter({
    class: 'p2c-cm-comment-gutter',
    lineMarker: () => addCommentMarker,
    initialSpacer: () => addCommentMarker,
    domEventHandlers: {
      mousedown(_cmView, _lineBlock, event) {
        if (event.button == null || event.button === 0) {
          event.preventDefault?.()
          return true
        }
        return false
      },
      click(cmView, lineBlock, event) {
        event.preventDefault?.()
        const lineNum = cmView.state.doc.lineAt(lineBlock.from).number
        const sel = getSelectionRangeForState(cmView.state)
        const spansSelectedLine = sel.code.length > 0 && lineNum >= sel.lineStart && lineNum <= sel.lineEnd
        const lineStart = spansSelectedLine ? sel.lineStart : lineNum
        const lineEnd = spansSelectedLine ? sel.lineEnd : lineNum
        openComposer(lineStart, lineEnd)
        return true
      },
    },
  })

  const updateListener = EditorView.updateListener.of((update) => {
    if (destroyed) return

    const isProgrammatic = update.transactions.some((tr) => Boolean(tr.annotation(programmaticDocAnnotation)))
    if (update.docChanged && !isProgrammatic) {
      const snapshot = editorStateBundle.getSnapshot(update.state)
      pendingSave = {
        code: update.state.doc.toString(),
        commentAnchors: snapshot.comments.map((c) => ({ ...c })),
      }
      if (debounceTimer !== null) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(emitPendingSave, debounceMs)
    }

    if (update.selectionSet || update.docChanged) {
      options.onSelectionChange?.(getSelectionRangeForState(update.state))
    }
  })

  const refreshPendingCommentAnchors = () => {
    if (!pendingSave || !view) return
    const snapshot = editorStateBundle.getSnapshot(view.state)
    pendingSave = {
      code: view.state.doc.toString(),
      commentAnchors: snapshot.comments.map((c) => ({ ...c })),
    }
  }

  const baseExtensions = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    highlightActiveLine(),
    keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
    getPaper2CodeTheme(),
    commentGutter,
    updateListener,
  ]

  const state = createPaper2CodeDocumentState({
    code: options.code ?? '',
    language: currentLanguage,
    keyLines: options.keyLines,
    comments: options.comments,
    editorStateBundle,
    languageCompartment,
    extraExtensions: baseExtensions,
  })

  if (typeof containerEl.replaceChildren === 'function') {
    containerEl.replaceChildren()
  }
  view = new EditorView({ state, parent: containerEl })

  return {
    setDocument({ code, language, keyLines, comments } = {}) {
      if (!view || destroyed) return

      if (code !== undefined) {
        clearPendingSave()
        const prevSnapshot = editorStateBundle.getSnapshot(view.state)
        if (language !== undefined) {
          currentLanguage = String(language ?? '')
        }
        const nextState = createPaper2CodeDocumentState({
          code: String(code ?? ''),
          language: currentLanguage,
          keyLines: keyLines !== undefined ? keyLines : prevSnapshot.keyLines,
          comments: comments !== undefined ? comments : prevSnapshot.comments,
          editorStateBundle,
          languageCompartment,
          extraExtensions: baseExtensions,
        })
        view.setState(nextState)
        options.onSelectionChange?.(getSelectionRangeForState(view.state))
        return
      }

      const effects = [
        editorStateBundle.setComposerEffect.of(null),
        editorStateBundle.setEditingCommentEffect.of(null),
      ]
      if (language !== undefined && String(language ?? '') !== currentLanguage) {
        currentLanguage = String(language ?? '')
        effects.push(languageCompartment.reconfigure(resolveLanguageExtension(currentLanguage)))
      }
      if (keyLines !== undefined) {
        effects.push(editorStateBundle.setKeyLinesEffect.of(keyLines))
      }
      if (comments !== undefined) {
        effects.push(editorStateBundle.setCommentsEffect.of(comments))
      }

      view.dispatch({
        effects,
        annotations: [programmaticDocAnnotation.of(true), Transaction.addToHistory.of(false)],
      })
      refreshPendingCommentAnchors()
    },

    setComments(comments) {
      if (!view || destroyed) return
      view.dispatch({
        effects: editorStateBundle.setCommentsEffect.of(comments),
        annotations: Transaction.addToHistory.of(false),
      })
      refreshPendingCommentAnchors()
    },

    getCode() {
      if (!view) return ''
      return view.state.doc.toString()
    },

    getSelectedCode() {
      if (!view) return { code: '', lineStart: 1, lineEnd: 1 }
      return getSelectionRangeForState(view.state)
    },

    focusLine(lineNum) {
      if (!view || destroyed) return
      const { lineStart } = clampLineRange(lineNum, lineNum, view.state.doc.lines)
      const line = view.state.doc.line(lineStart)
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
      })
      view.focus()
    },

    openComposer,
    closeComposer,
    flush: emitPendingSave,
    cancelPendingSave: clearPendingSave,

    destroy() {
      if (destroyed) return
      destroyed = true
      clearPendingSave()
      view?.destroy()
      view = null
    },
  }
}
