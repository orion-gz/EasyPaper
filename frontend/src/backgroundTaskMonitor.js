import { streamBackgroundJobEventsAPI } from './api.js'
import { t as defaultT } from './i18n.js'

const TERMINAL_STATUSES = new Set(['succeeded', 'partial_failed', 'failed', 'cancelled'])

function resolveKindLabel(kind, t) {
  switch (kind) {
    case 'translate':
    case 'translate_page':
      return t('common:notifications.kind.translate')
    case 'chat':
      return t('common:notifications.kind.chat')
    case 'paper2code_generate':
    case 'paper2code_full_example':
      return t('common:notifications.kind.paper2code')
    case 'whiteboard_auto_build':
    case 'whiteboard_synthesize':
      return t('common:notifications.kind.whiteboard')
    case 'writing':
      return t('common:notifications.kind.writing')
    case 'parse':
      return t('common:notifications.kind.parse')
    case 'web_import':
      return t('common:notifications.kind.webImport')
    case 'primer':
      return t('common:notifications.kind.primer')
    case 'chapter_summary':
    case 'full_summary':
      return t('common:notifications.kind.summary')
    case 'keywords':
    case 'summary':
    case 'insight_page':
      return t('common:notifications.kind.insight')
    case 'figure_explanations':
      return t('common:notifications.kind.figure')
    case 'reparse_preview':
      return t('common:notifications.kind.reparse')
    case 'easy_english':
      return t('common:notifications.kind.easyEnglish')
    case 'zotero_sync':
    case 'zotero_local_import':
      return t('common:notifications.kind.zotero')
    default:
      return String(kind || '')
  }
}

function resolveActionLabel(job, t) {
  switch (job.kind) {
    case 'chat':
      return t('common:notifications.action.openChat')
    case 'whiteboard_auto_build':
    case 'whiteboard_synthesize':
      return t('common:notifications.action.openBoard')
    case 'reparse_preview':
      return t('common:notifications.action.openCompare')
    case 'writing':
      return t('common:notifications.action.openWriting')
    case 'zotero_sync':
    case 'zotero_local_import':
      return job.status === 'failed' || (job.meta?.conflicts || 0) > 0
        ? t('common:notifications.action.openSettings')
        : t('common:notifications.action.openLibrary')
    default:
      return t('common:notifications.action.open')
  }
}

function resolveStatusTitle(status, kindLabel, t) {
  if (status === 'failed') return t('common:notifications.status.failed', { kind: kindLabel })
  if (status === 'partial_failed') return t('common:notifications.status.partialFailed', { kind: kindLabel })
  return t('common:notifications.status.completed', { kind: kindLabel })
}

function formatMeta(job, t) {
  const meta = job.meta || {}
  if (job.kind === 'translate' || job.kind === 'keywords' || job.kind === 'summary' || job.kind === 'figure_explanations') {
    const total = Number(meta.total_pages || 0)
    const done = Number(meta.completed_pages || 0)
    if (total > 0) return t('common:notifications.meta.pages', { done, total })
  }
  if ((job.kind === 'translate_page' || job.kind === 'insight_page' || job.kind === 'easy_english') && meta.page_num) {
    return t('common:notifications.meta.page', { page: meta.page_num })
  }
  if (job.kind === 'zotero_sync' || job.kind === 'zotero_local_import') {
    const count = Number(meta.imported || 0) + Number(meta.updated || 0)
    if (count > 0) return t('common:notifications.meta.items', { count })
  }
  if (job.kind === 'writing') {
    const count = Number(meta.item_count || meta.sentence_count || 0)
    if (count > 0) return t('common:notifications.meta.items', { count })
  }
  return ''
}

function formatDetail(job, t) {
  if (job.status === 'partial_failed') {
    const failed = Number(job.meta?.failed_pages || 0)
    if (failed > 0) return t('common:notifications.detail.partialPages', { failed })
  }
  if (job.status === 'failed' && job.error) {
    if (typeof job.error === 'string') return job.error
    if (typeof job.error.message === 'string' && job.error.message) return job.error.message
    if (typeof job.error.fallback === 'string' && job.error.fallback) return job.error.fallback
  }
  return ''
}

export function isViewingJobTarget(job, visible = {}) {
  if (!job || !visible) return false
  const visibleDocIds = new Set(visible.visibleDocIds || [])
  const visiblePages = new Set(visible.visiblePages || [])
  const meta = job.meta || {}
  const docId = job.doc_id || meta.doc_id || null

  switch (job.kind) {
    case 'translate':
    case 'translate_page':
    case 'parse':
    case 'easy_english':
    case 'insight_page':
    case 'keywords':
    case 'summary':
    case 'figure_explanations':
    case 'chapter_summary':
    case 'full_summary':
      return Boolean(docId && visibleDocIds.has(docId))
    case 'primer':
      return Boolean(docId && visibleDocIds.has(docId) && visible.primerOpenDocId === docId)
    case 'reparse_preview':
      return Boolean(visible.reparseModalOpen)
    case 'web_import':
      return Boolean(docId && visibleDocIds.has(docId))
    case 'chat': {
      const convId = meta.conversation_id || null
      const chatKind = meta.chat_kind || null
      const target = meta.target || docId || null
      const side = visible.sideChat
      if (side?.isOpen) {
        if (convId && side.conversationId === convId) return true
        if (!convId && chatKind && side.targetKind === chatKind && side.targetId === target) return true
      }
      const inline = visible.inlineChat
      if (visiblePages.has('chats') && inline?.isOpen) {
        if (convId && inline.conversationId === convId) return true
        if (!convId && chatKind && inline.targetKind === chatKind && inline.targetId === target) return true
      }
      return false
    }
    case 'paper2code_generate':
    case 'paper2code_full_example':
      return Boolean(visiblePages.has('paper2code') && docId && visible.paper2codeDocId === docId)
    case 'whiteboard_auto_build':
    case 'whiteboard_synthesize':
      return Boolean(
        visiblePages.has('whiteboard')
        && meta.board_id
        && visible.whiteboardId === meta.board_id
      )
    case 'writing':
      return Boolean(
        visiblePages.has('writing')
        && (!meta.tool || visible.writingTool === meta.tool)
      )
    case 'zotero_sync':
    case 'zotero_local_import':
      return Boolean(visible.zoteroSettingsOpen)
    default:
      return false
  }
}

export function shouldNotifyForJob(job, visible = {}) {
  if (!job || !TERMINAL_STATUSES.has(job.status)) return false
  if (job.status === 'cancelled') return false
  if (job.notify === false) return false
  if (job.status === 'failed' || job.status === 'partial_failed') return true
  if (job.notify_on_success === false) return false
  return !isViewingJobTarget(job, visible)
}

export function createBackgroundTaskMonitor({
  notificationCenter,
  streamEvents = streamBackgroundJobEventsAPI,
  getVisibleContext = () => ({}),
  onNavigate = null,
  onJobFinished = null,
  onSnapshot = null,
  translate = defaultT,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id),
} = {}) {
  let running = false
  let controller = null
  let reconnectTimer = null
  let backoffMs = 1500
  const seenTerminal = new Set()

  function clearReconnect() {
    if (reconnectTimer !== null) {
      clearTimer(reconnectTimer)
      reconnectTimer = null
    }
  }

  function handleSnapshot(payload) {
    const jobs = Array.isArray(payload?.jobs) ? payload.jobs : []
    for (const job of jobs) {
      if (job?.id && TERMINAL_STATUSES.has(job.status)) {
        seenTerminal.add(`${job.id}:${job.status}`)
      }
    }
    onSnapshot?.(jobs)
  }

  function handleJobUpdate(job) {
    if (!job?.id || !TERMINAL_STATUSES.has(job.status)) return
    const terminalKey = `${job.id}:${job.status}`
    if (seenTerminal.has(terminalKey)) return
    seenTerminal.add(terminalKey)
    if (seenTerminal.size > 400) {
      const oldest = seenTerminal.values().next().value
      if (oldest) seenTerminal.delete(oldest)
    }

    onJobFinished?.(job)

    const visible = getVisibleContext()
    if (!shouldNotifyForJob(job, visible)) return

    const kindLabel = resolveKindLabel(job.kind, translate)
    const tone = job.status === 'failed' ? 'error' : job.status === 'partial_failed' ? 'warning' : 'success'
    const title = resolveStatusTitle(job.status, kindLabel, translate)
    const meta = formatMeta(job, translate)
    const detail = formatDetail(job, translate)
    const actionLabel = onNavigate ? resolveActionLabel(job, translate) : ''

    notificationCenter?.notify({
      id: job.id,
      kind: job.kind,
      tone,
      title,
      target: job.title || '',
      detail,
      meta,
      kindLabel,
      actionLabel,
      onAction: onNavigate ? () => onNavigate(job) : null,
    })
  }

  async function connectLoop() {
    while (running) {
      controller = new AbortController()
      const openedAt = Date.now()
      try {
        await streamEvents({
          signal: controller.signal,
          onSnapshot: payload => {
            handleSnapshot(payload)
          },
          onJobUpdate: job => {
            backoffMs = 1500
            handleJobUpdate(job)
          },
        })
        if (Date.now() - openedAt >= 3000) backoffMs = 1500
      } catch (err) {
        if (!running || err?.name === 'AbortError') break
        if (err?.status === 401 || err?.status === 403) {
          running = false
          break
        }
      } finally {
        controller = null
      }
      if (!running) break
      await new Promise(resolve => {
        reconnectTimer = setTimer(() => {
          reconnectTimer = null
          resolve()
        }, backoffMs)
      })
      backoffMs = Math.min(30_000, backoffMs * 2)
    }
  }

  function start() {
    if (running) return
    running = true
    backoffMs = 1500
    void connectLoop()
  }

  function stop({ clearHistory = false } = {}) {
    running = false
    clearReconnect()
    controller?.abort()
    controller = null
    if (clearHistory) {
      seenTerminal.clear()
      notificationCenter?.clear?.()
    }
  }

  return {
    start,
    stop,
    handleSnapshot,
    handleJobUpdate,
    isRunning: () => running,
  }
}
