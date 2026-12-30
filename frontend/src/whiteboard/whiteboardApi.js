/**
 * API client for Research Whiteboard persistence, Research Graph link suggestions,
 * and AI streaming synthesis into Markdown research notes.
 */

import { t } from '../i18n.js'

const API_BASE = '/api'

// The connection closed before the server said it was done.
function cutOff(partial = '') {
  return Object.assign(new Error(t('errors:network')), { code: 'network', partial })
}

async function parseError(res, fallback) {
  const body = await res.json().catch(() => ({}))
  const detail = typeof body?.detail === 'string'
    ? body.detail
    : body?.detail?.message || body?.fallback || fallback
  const err = new Error(detail)
  err.status = res.status
  err.detail = body?.detail
  return err
}

export async function listWhiteboardsAPI() {
  const res = await fetch(`${API_BASE}/whiteboards`, { cache: 'no-store' })
  if (!res.ok) throw await parseError(res, 'Failed to load whiteboards')
  return res.json()
}

export async function createWhiteboardAPI(payload = {}) {
  const res = await fetch(`${API_BASE}/whiteboards`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw await parseError(res, 'Failed to create whiteboard')
  return res.json()
}

export async function getWhiteboardAPI(boardId) {
  const res = await fetch(`${API_BASE}/whiteboards/${encodeURIComponent(boardId)}`, { cache: 'no-store' })
  if (!res.ok) throw await parseError(res, 'Failed to load whiteboard')
  return res.json()
}

export async function updateWhiteboardAPI(boardId, payload, { keepalive = false } = {}) {
  const res = await fetch(`${API_BASE}/whiteboards/${encodeURIComponent(boardId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive,
  })
  if (!res.ok) throw await parseError(res, 'Failed to save whiteboard')
  return res.json()
}

export async function duplicateWhiteboardAPI(boardId, title) {
  const res = await fetch(`${API_BASE}/whiteboards/${encodeURIComponent(boardId)}/duplicate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(title ? { title } : {}),
  })
  if (!res.ok) throw await parseError(res, 'Failed to duplicate whiteboard')
  return res.json()
}

export async function deleteWhiteboardAPI(boardId) {
  const res = await fetch(`${API_BASE}/whiteboards/${encodeURIComponent(boardId)}`, {
    method: 'DELETE',
  })
  if (!res.ok) throw await parseError(res, 'Failed to delete whiteboard')
  return res.json()
}

export async function fetchSuggestedLinksAPI(docIds) {
  const res = await fetch(`${API_BASE}/whiteboards/suggested-links`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ doc_ids: docIds }),
  })
  if (!res.ok) throw await parseError(res, 'Failed to fetch suggested paper links')
  return res.json()
}

export async function streamSynthesizeNoteAPI(payload, { onToken, onJobId, signal } = {}) {
  const res = await fetch(`${API_BASE}/whiteboards/ai-synthesize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!res.ok) throw await parseError(res, 'Failed to synthesize research note')
  const jobId = res.headers?.get?.('X-Background-Job-Id') || null
  if (jobId) onJobId?.(jobId)
  if (!res.body) return ''

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let accumulated = ''
  let finished = false

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const jsonText = line.slice(5).trim()
      if (!jsonText) continue
      try {
        const event = JSON.parse(jsonText)
        if (event.error) throw new Error(event.error)
        if (event.done) finished = true
        if (event.token || event.restart) {
          accumulated = (event.restart ? '' : accumulated) + event.token // restart: the answer is written anew
          onToken?.(event.token, accumulated)
        }
      } catch (err) {
        if (err instanceof SyntaxError) continue
        throw err
      }
    }
  }
  if (!finished) throw cutOff(accumulated)
  return accumulated
}

export async function fetchDocMemosAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/memos`, { cache: 'no-store' })
  if (!res.ok) return { data: {} }
  return res.json()
}

export async function fetchDocAnnotationsAPI(docId) {
  const res = await fetch(`${API_BASE}/library/${encodeURIComponent(docId)}/annotations`, { cache: 'no-store' })
  if (!res.ok) return { data: {} }
  return res.json()
}

export async function fetchAutoBuildCandidatesAPI(payload = {}) {
  const res = await fetch(`${API_BASE}/whiteboards/ai-auto-build/candidates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) throw await parseError(res, 'Failed to analyze candidate papers')
  return res.json()
}

export async function streamAutoBuildWhiteboardAPI(
  payload,
  { onStage, onCommand, onWarning, onDone, onJobId, signal } = {},
) {
  const res = await fetch(`${API_BASE}/whiteboards/ai-auto-build`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!res.ok) throw await parseError(res, 'Failed to auto-build whiteboard')
  const jobId = res.headers?.get?.('X-Background-Job-Id') || null
  if (jobId) onJobId?.(jobId)
  if (!res.body) return null

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let doneSummary = null

  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop() || ''
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line.startsWith('data:')) continue
      const jsonText = line.slice(5).trim()
      if (!jsonText) continue
      let event
      try {
        event = JSON.parse(jsonText)
      } catch {
        continue
      }
      if (event.type === 'error' || event.error) {
        throw new Error(event.error || event.message || 'Auto-build failed')
      }
      if (event.type === 'stage') {
        onStage?.(event)
      } else if (event.type === 'command' && event.command) {
        onCommand?.(event.command)
      } else if (event.type === 'warning') {
        onWarning?.(event)
      } else if (event.type === 'done') {
        doneSummary = event.summary || {}
        onDone?.(doneSummary)
      }
    }
  }
  if (!doneSummary) throw cutOff()
  return doneSummary
}
