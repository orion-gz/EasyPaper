// The `whiteboard` target: one board. Each question carries the selection, else what is
// on screen, else the whole board; a board that is not on screen sends the whole board.
import { streamGraphChatAPI } from '../api.js'
import { t } from '../i18n.js'
import { normalizeBoardState, serializeBoardForAi } from '../whiteboard/whiteboardModel.js'

export function createWhiteboardAdapter({ board, loadBoard, composerTools = null }) {
  const saved = new Map()
  const live = target => {
    const context = board()
    return context && context.boardId === target?.id ? context : null
  }

  return {
    kind: 'whiteboard',
    composerTools,
    targetOf(tab) {
      const context = tab?.kind === 'page' && tab.target === 'whiteboard' ? board() : null
      return context ? { kind: 'whiteboard', id: context.boardId, label: context.title } : null
    },
    async prepare(target) {
      if (live(target) || saved.has(target.id)) return
      const detail = await loadBoard(target.id)
      saved.set(target.id, normalizeBoardState(detail.state))
    },
    getContext(target, { onScreen = true } = {}) {
      const board = live(target)
      const context = onScreen ? board : null
      const state = board?.state || saved.get(target.id)
      if (!state) return {}
      return { ...serializeBoardForAi(state, context?.itemIds || null), scope: context?.scope || 'board', count: context?.count || 0 }
    },
    scopeLabel(target, { onScreen = true } = {}) {
      const context = onScreen ? live(target) : null
      if (context?.scope === 'selection') return t('chat:whiteboard.scopeSelection', { count: context.count })
      return context?.scope === 'visible' ? t('chat:whiteboard.scopeVisible') : t('chat:whiteboard.scopeBoard')
    },
    stream({ target, conversationId, newConversation, messages, context, onToken, onDone, onError, onEvent }) {
      return streamGraphChatAPI({
        kind: 'whiteboard',
        board_id: target.id,
        conversation_id: conversationId || undefined,
        new_conversation: newConversation || undefined,
        messages,
        related_doc_ids: context.docIds || [],
        graph_context: context.text || null,
      }, { onToken, onDone, onError, onEvent })
    },
  }
}
