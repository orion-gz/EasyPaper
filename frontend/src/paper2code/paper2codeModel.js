/**
 * Pure state, language metadata, filtering, and line-anchor remapping helpers
 * for Paper2Code. Zero DOM or browser dependencies so unit tests run directly
 * in Node.
 */

export const LANGUAGE_OPTIONS = Object.freeze([
  Object.freeze({ id: 'python', label: 'Python', ext: 'py' }),
  Object.freeze({ id: 'cpp', label: 'C++', ext: 'cpp' }),
  Object.freeze({ id: 'c', label: 'C', ext: 'c' }),
  Object.freeze({ id: 'cuda', label: 'CUDA', ext: 'cu' }),
  Object.freeze({ id: 'rust', label: 'Rust', ext: 'rs' }),
  Object.freeze({ id: 'julia', label: 'Julia', ext: 'jl' }),
  Object.freeze({ id: 'typescript', label: 'TypeScript', ext: 'ts' }),
  Object.freeze({ id: 'javascript', label: 'JavaScript', ext: 'js' }),
  Object.freeze({ id: 'java', label: 'Java', ext: 'java' }),
  Object.freeze({ id: 'go', label: 'Go', ext: 'go' }),
  Object.freeze({ id: 'r', label: 'R', ext: 'r' }),
  Object.freeze({ id: 'matlab', label: 'MATLAB', ext: 'm' }),
])

/**
 * Look up language metadata (id, label, ext) by language identifier.
 */
export function getLanguageOption(language) {
  const key = String(language || '').trim().toLowerCase()
  return LANGUAGE_OPTIONS.find((item) => item.id === key) || LANGUAGE_OPTIONS[0]
}

function applySingleLineChange(start, end, change) {
  const fromLine = Math.max(1, Math.trunc(Number(change?.fromLine) || 1))
  const removed = Math.max(0, Math.trunc(Number(change?.removedLines) || 0))
  const inserted = Math.max(0, Math.trunc(Number(change?.insertedLines) || 0))
  const delta = inserted - removed

  if (removed === 0) {
    const nextStart = start >= fromLine ? start + inserted : start
    const nextEnd = end >= fromLine ? end + inserted : end
    return [nextStart, Math.max(nextStart, nextEnd)]
  }

  const delEnd = fromLine + removed - 1

  let nextStart
  if (start < fromLine) {
    nextStart = start
  } else if (start > delEnd) {
    nextStart = start + delta
  } else if (inserted === 0) {
    nextStart = fromLine
  } else {
    nextStart = fromLine + Math.min(start - fromLine, inserted - 1)
  }

  let nextEnd
  if (end < fromLine) {
    nextEnd = end
  } else if (end > delEnd) {
    nextEnd = end + delta
  } else if (inserted === 0) {
    nextEnd = start < fromLine ? Math.max(1, fromLine - 1) : fromLine
  } else {
    nextEnd = fromLine + Math.min(end - fromLine, inserted - 1)
  }

  nextStart = Math.max(1, nextStart)
  nextEnd = Math.max(nextStart, nextEnd)
  return [nextStart, nextEnd]
}

/**
 * Shift and clamp line-comment anchors across one or more sequential line-delta
 * edits while guaranteeing `1 <= line_start <= line_end <= max(1, nextLineCount)`.
 */
export function remapCommentAnchors(comments, changes, nextLineCount) {
  if (!Array.isArray(comments)) return []
  const changeList = Array.isArray(changes) ? changes : []
  const maxLine = Math.max(1, Math.trunc(Number(nextLineCount) || 1))

  return comments.map((comment) => {
    let start = Math.max(1, Math.trunc(Number(comment?.line_start) || 1))
    let end = Math.max(start, Math.trunc(Number(comment?.line_end ?? start) || start))

    for (const change of changeList) {
      ;[start, end] = applySingleLineChange(start, end, change)
    }

    const clampedStart = Math.min(maxLine, Math.max(1, start))
    const clampedEnd = Math.min(maxLine, Math.max(clampedStart, end))
    return {
      ...comment,
      line_start: clampedStart,
      line_end: clampedEnd,
    }
  })
}

/**
 * Return true when a concept has persisted user edits that differ from original_code.
 */
export function isConceptDirty(concept) {
  if (!concept || concept.user_code == null) return false
  return concept.user_code !== (concept.original_code ?? '')
}

function isFullExampleDirty(project) {
  if (!project || project.full_example_user_code == null) return false
  return project.full_example_user_code !== (project.full_example_code ?? '')
}

/**
 * Return true when a Paper2Code project was generated against an older document revision.
 */
export function isProjectStale(project, doc) {
  if (!project || !doc) return false
  const projectRev = Number(project.content_revision) || 1
  const docRev = Number(doc.content_revision) || 1
  return projectRev !== docRev
}

/**
 * Return true if the user has edited concept/full-example code or added line comments.
 */
export function hasUserWork(project, concepts = [], comments = []) {
  if (Array.isArray(comments) && comments.length > 0) return true
  if (isFullExampleDirty(project)) return true
  if (Array.isArray(concepts) && concepts.some(isConceptDirty)) return true
  return false
}

/**
 * Filter Paper2Code paper entries by title, filename, language, framework, or repo URL.
 */
export function filterPapers(papers, query) {
  if (!Array.isArray(papers)) return []
  const needle = String(query ?? '').trim().toLowerCase()
  if (!needle) return [...papers]

  return papers.filter((paper) => {
    const fields = [
      paper?.title,
      paper?.filename,
      paper?.language,
      paper?.framework,
      paper?.suggested_language,
      paper?.suggested_framework,
      paper?.repo_url,
    ]
    return fields.some((value) => String(value || '').toLowerCase().includes(needle))
  })
}

/**
 * Return comments anchored to the active concept or full-example target.
 */
export function commentsForTarget(comments, targetType, conceptId = null) {
  if (!Array.isArray(comments)) return []
  if (targetType === 'full_example') {
    return comments.filter((comment) => comment?.target_type === 'full_example')
  }
  return comments.filter(
    (comment) => comment?.target_type === 'concept' && comment?.p2c_concept_id === conceptId,
  )
}
