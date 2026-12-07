/**
 * REST & SSE API client for Paper2Code projects, code edits, line comments,
 * and dual-grounded isolated Code AI Chat.
 */

import { errorMessage } from '../i18n.js'

const API_BASE = '/api'

async function parseApiError(res, fallback = 'Request failed') {
  const body = await res.json().catch(() => ({}))
  const detailObj = body?.detail && typeof body.detail === 'object' && !Array.isArray(body.detail)
    ? body.detail
    : (body?.code ? body : null)
  const validationDetail = Array.isArray(body?.detail)
    ? body.detail.map((item) => item?.msg).filter(Boolean).join('; ')
    : ''
  const rawStringDetail = typeof body?.detail === 'string' ? body.detail : ''
  const safeStringDetail = rawStringDetail && !/[가-힣]/.test(rawStringDetail) ? rawStringDetail : ''
  const fallbackText = detailObj?.fallback
    || detailObj?.message
    || safeStringDetail
    || validationDetail
    || fallback
  const message = errorMessage(body, fallbackText) || fallbackText
  const err = new Error(message)
  err.status = res.status
  err.code = detailObj?.code || null
  err.params = detailObj?.params || null
  err.detail = body?.detail ?? null
  err.fallback = detailObj?.fallback ?? null
  return err
}

async function requestJson(path, options = {}, fallbackError = 'Paper2Code request failed') {
  const res = await fetch(`${API_BASE}${path}`, options)
  if (!res.ok) throw await parseApiError(res, fallbackError)
  return res.json()
}

function buildCodePatchBody(options = {}) {
  const reset = Boolean(options?.reset)
  const userCode = options?.userCode !== undefined ? options.userCode : options?.user_code
  const commentAnchors = options?.commentAnchors !== undefined ? options.commentAnchors : options?.comment_anchors
  const body = { reset }

  if (reset) {
    body.user_code = null
  } else if (userCode !== undefined) {
    body.user_code = userCode
  }

  if (Array.isArray(commentAnchors)) {
    body.comment_anchors = commentAnchors.map((anchor) => {
      const lineStart = Number(anchor?.line_start ?? anchor?.lineStart)
      const lineEnd = Number(anchor?.line_end ?? anchor?.lineEnd ?? lineStart)
      return {
        id: anchor.id,
        line_start: lineStart,
        line_end: lineEnd,
      }
    })
  }
  return body
}

function parseSseFrame(rawFrame) {
  const frame = rawFrame.replace(/\r/g, '')
  if (!frame.trim()) return null

  let eventName = 'message'
  const dataLines = []
  for (const line of frame.split('\n')) {
    if (line.startsWith(':')) continue
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim() || 'message'
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart())
    }
  }
  if (!dataLines.length || eventName === 'heartbeat') return null

  const payloadText = dataLines.join('\n')
  if (!payloadText) return null

  let parsed
  try {
    parsed = JSON.parse(payloadText)
  } catch {
    return null
  }

  if (parsed?.type === 'heartbeat') return null
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return { eventName, event: { type: eventName, ...parsed } }
  }
  return { eventName, event: { type: eventName, data: parsed } }
}

async function consumeSseStream(res, { onEvent } = {}) {
  if (!res.body) return null
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let lastEvent = null

  const dispatchFrame = (frameText) => {
    const parsed = parseSseFrame(frameText)
    if (!parsed) return
    lastEvent = parsed.event
    onEvent?.(parsed.event, parsed.eventName)
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop() || ''
      for (const frame of frames) {
        dispatchFrame(frame)
      }
    }
    buffer += decoder.decode()
    if (buffer.trim()) {
      for (const frame of buffer.split(/\r?\n\r?\n/)) {
        dispatchFrame(frame)
      }
    }
    return lastEvent
  } finally {
    reader.releaseLock?.()
  }
}

async function openSseStream(path, { method = 'GET', payload, onEvent, signal, fallbackError } = {}) {
  const init = {
    method,
    signal,
  }
  if (method === 'GET') {
    init.cache = 'no-store'
  } else {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(payload ?? {})
  }
  const res = await fetch(`${API_BASE}${path}`, init)
  if (!res.ok) throw await parseApiError(res, fallbackError)
  return consumeSseStream(res, { onEvent })
}

export async function fetchPaper2CodePapersAPI() {
  return requestJson('/paper2code/papers', { cache: 'no-store' }, 'Failed to load Paper2Code papers')
}

export async function fetchPaper2CodeEligibilityAPI(docId, locale = '') {
  const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/eligibility${query}`,
    { cache: 'no-store' },
    'Failed to check Paper2Code eligibility',
  )
}

export async function fetchPaper2CodeProjectAPI(docId) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}`,
    { cache: 'no-store' },
    'Failed to load Paper2Code project',
  )
}

export async function streamPaper2CodeGenerateAPI(docId, payload = {}, { onEvent, signal } = {}) {
  return openSseStream(`/paper2code/${encodeURIComponent(docId)}/generate`, {
    method: 'POST',
    payload,
    onEvent,
    signal,
    fallbackError: 'Failed to generate Paper2Code project',
  })
}

export async function streamPaper2CodeFullExampleAPI(docId, payload = {}, { onEvent, signal } = {}) {
  return openSseStream(`/paper2code/${encodeURIComponent(docId)}/full-example`, {
    method: 'POST',
    payload,
    onEvent,
    signal,
    fallbackError: 'Failed to generate full runnable example',
  })
}

export async function subscribePaper2CodeEventsAPI(docId, { onEvent, signal } = {}) {
  return openSseStream(`/paper2code/${encodeURIComponent(docId)}/events`, {
    method: 'GET',
    onEvent,
    signal,
    fallbackError: 'Failed to subscribe to Paper2Code events',
  })
}

export async function cancelPaper2CodeTaskAPI(docId) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/cancel`,
    { method: 'POST' },
    'Failed to cancel Paper2Code task',
  )
}

export async function saveConceptCodeAPI(docId, conceptId, options = {}) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/concepts/${encodeURIComponent(conceptId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildCodePatchBody(options)),
    },
    'Failed to save concept code',
  )
}

export async function saveFullExampleCodeAPI(docId, options = {}) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/full-example`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildCodePatchBody(options)),
    },
    'Failed to save full example code',
  )
}

export async function createCommentAPI(docId, payload) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/comments`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    },
    'Failed to create comment',
  )
}

export async function updateCommentAPI(docId, commentId, payload) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/comments/${encodeURIComponent(commentId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload ?? {}),
    },
    'Failed to update comment',
  )
}

export async function deleteCommentAPI(docId, commentId) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/comments/${encodeURIComponent(commentId)}`,
    { method: 'DELETE' },
    'Failed to delete comment',
  )
}

export async function fetchCodeChatHistoryAPI(docId) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/chat/history`,
    { cache: 'no-store' },
    'Failed to load Paper2Code chat history',
  )
}

export async function clearCodeChatHistoryAPI(docId) {
  return requestJson(
    `/paper2code/${encodeURIComponent(docId)}/chat/history`,
    { method: 'DELETE' },
    'Failed to clear Paper2Code chat history',
  )
}

export async function streamCodeChatAPI(docId, payload = {}, { onEvent, signal } = {}) {
  return openSseStream(`/paper2code/${encodeURIComponent(docId)}/chat/stream`, {
    method: 'POST',
    payload,
    onEvent,
    signal,
    fallbackError: 'Failed to stream Paper2Code chat',
  })
}
