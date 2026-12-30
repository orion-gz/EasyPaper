import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createBackgroundTaskMonitor,
  isViewingJobTarget,
  shouldNotifyForJob,
} from '../src/backgroundTaskMonitor.js'

test('isViewingJobTarget suppresses notifications only when user is actively viewing the exact result target', () => {
  // Document translation: viewing same doc -> true, viewing another doc or library -> false
  assert.equal(
    isViewingJobTarget({ kind: 'translate', doc_id: 'doc-1' }, { visibleDocIds: ['doc-1'], visiblePages: [] }),
    true,
  )
  assert.equal(
    isViewingJobTarget({ kind: 'translate', doc_id: 'doc-1' }, { visibleDocIds: ['doc-2'], visiblePages: [] }),
    false,
  )

  // AI chat: side panel open on same conversation -> true; side panel closed -> false; different conv -> false
  const chatJob = {
    kind: 'chat',
    doc_id: 'doc-1',
    meta: { conversation_id: 'conv-1', chat_kind: 'document', target: 'doc-1' },
  }
  assert.equal(
    isViewingJobTarget(chatJob, { sideChat: { isOpen: true, conversationId: 'conv-1', targetKind: 'document', targetId: 'doc-1' } }),
    true,
  )
  assert.equal(
    isViewingJobTarget(chatJob, { sideChat: { isOpen: false, conversationId: 'conv-1', targetKind: 'document', targetId: 'doc-1' } }),
    false,
  )
  assert.equal(
    isViewingJobTarget(chatJob, { sideChat: { isOpen: true, conversationId: 'conv-2', targetKind: 'document', targetId: 'doc-2' } }),
    false,
  )
  // AI Chats inline page showing same conversation -> true
  assert.equal(
    isViewingJobTarget(chatJob, {
      visiblePages: ['chats'],
      inlineChat: { isOpen: true, conversationId: 'conv-1' },
    }),
    true,
  )

  // Paper2Code: viewing Paper2Code on same paper -> true; viewing another paper or home -> false
  assert.equal(
    isViewingJobTarget({ kind: 'paper2code_generate', doc_id: 'doc-1' }, { visiblePages: ['paper2code'], paper2codeDocId: 'doc-1' }),
    true,
  )
  assert.equal(
    isViewingJobTarget({ kind: 'paper2code_generate', doc_id: 'doc-1' }, { visiblePages: ['paper2code'], paper2codeDocId: 'doc-2' }),
    false,
  )

  // Whiteboard: viewing same board -> true; viewing home or another board -> false
  assert.equal(
    isViewingJobTarget({ kind: 'whiteboard_auto_build', meta: { board_id: 'wb-1' } }, { visiblePages: ['whiteboard'], whiteboardId: 'wb-1' }),
    true,
  )
  assert.equal(
    isViewingJobTarget({ kind: 'whiteboard_auto_build', meta: { board_id: 'wb-1' } }, { visiblePages: ['whiteboard'], whiteboardId: null }),
    false,
  )

  // Writing assist: viewing same tool -> true; viewing different tool -> false
  assert.equal(
    isViewingJobTarget({ kind: 'writing', meta: { tool: 'draft' } }, { visiblePages: ['writing'], writingTool: 'draft' }),
    true,
  )
  assert.equal(
    isViewingJobTarget({ kind: 'writing', meta: { tool: 'draft' } }, { visiblePages: ['writing'], writingTool: 'evidence' }),
    false,
  )
})

test('shouldNotifyForJob always surfaces failures and partial_failed, ignores cancelled, and filters active success views', () => {
  const visibleSameDoc = { visibleDocIds: ['doc-1'], visiblePages: [] }
  assert.equal(shouldNotifyForJob({ kind: 'translate', doc_id: 'doc-1', status: 'succeeded' }, visibleSameDoc), false)
  assert.equal(shouldNotifyForJob({ kind: 'translate', doc_id: 'doc-1', status: 'failed' }, visibleSameDoc), true)
  assert.equal(shouldNotifyForJob({ kind: 'translate', doc_id: 'doc-1', status: 'partial_failed' }, visibleSameDoc), true)
  assert.equal(shouldNotifyForJob({ kind: 'translate', doc_id: 'doc-1', status: 'cancelled' }, {}), false)
  assert.equal(
    shouldNotifyForJob({ kind: 'classification', doc_id: 'doc-1', status: 'succeeded', notify_on_success: false }, {}),
    false,
  )
  assert.equal(
    shouldNotifyForJob({ kind: 'classification', doc_id: 'doc-1', status: 'failed', notify_on_success: false }, {}),
    true,
  )
})

test('createBackgroundTaskMonitor seeds historical snapshot without spamming, notifies on new completion, deduplicates, and triggers navigation', () => {
  const notifications = []
  const navigated = []
  const finished = []

  const monitor = createBackgroundTaskMonitor({
    notificationCenter: {
      notify: payload => notifications.push(payload),
      clear: () => { notifications.length = 0 },
    },
    getVisibleContext: () => ({ visibleDocIds: [], visiblePages: ['library'] }),
    onNavigate: job => navigated.push(job),
    onJobFinished: job => finished.push(job),
    translate: (key, params = {}) => {
      if (key === 'common:notifications.status.completed') return `${params.kind} complete`
      if (key === 'common:notifications.kind.chat') return 'AI reply'
      if (key === 'common:notifications.action.openChat') return 'Open chat'
      return key
    },
  })

  // Historical completed job from initial snapshot must NOT trigger a notification
  monitor.handleSnapshot({
    jobs: [{ id: 'old-1', kind: 'chat', status: 'succeeded', title: 'Old Q', meta: { conversation_id: 'c0' } }],
  })
  monitor.handleJobUpdate({ id: 'old-1', kind: 'chat', status: 'succeeded', title: 'Old Q', meta: { conversation_id: 'c0' } })
  assert.equal(notifications.length, 0)

  // New live completion triggers once and deduplicates repeat delivery
  const liveJob = {
    id: 'live-1',
    kind: 'chat',
    status: 'succeeded',
    title: 'Attention Is All You Need',
    meta: { conversation_id: 'c1', chat_kind: 'document', target: 'doc-1' },
  }
  monitor.handleJobUpdate(liveJob)
  monitor.handleJobUpdate(liveJob)
  assert.equal(finished.length, 1)
  assert.equal(notifications.length, 1)
  assert.equal(notifications[0].title, 'AI reply complete')
  assert.equal(notifications[0].target, 'Attention Is All You Need')
  assert.equal(notifications[0].actionLabel, 'Open chat')

  notifications[0].onAction()
  assert.deepEqual(navigated, [liveJob])

  monitor.stop({ clearHistory: true })
  assert.equal(notifications.length, 0)
})
