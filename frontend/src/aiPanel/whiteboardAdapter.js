// The `whiteboard` target: one board. Each question carries the selection, else what is
// on screen, else the whole board; a board that is not on screen sends the whole board.
// A paper the user took out of the chips goes out with everything that came from it.
import { streamGraphChatAPI } from '../api.js'
import { t } from '../i18n.js'
import { normalizeBoardState, serializeBoardForAi } from '../whiteboard/whiteboardModel.js'

export function createWhiteboardAdapter({ board, loadBoard, composerTools = null, docTitle = id => id }) {
  const saved = new Map()
  const live = target => {
    const context = board()
    return context && context.boardId === target?.id ? context : null
  }

  const stateOf = target => live(target)?.state || saved.get(target.id)
  const contextOf = (target, { onScreen = true, excluded } = {}) => {
    const context = onScreen ? live(target) : null
    const state = stateOf(target)
    if (!state) return {}
    const itemIds = context?.itemIds || null
    const rest = serializeBoardForAi(state, itemIds, { excluded })
    // A view whose only papers were taken out elsewhere shows them again: the last one always stays.
    const sent = excluded?.size && !rest.docIds.length ? serializeBoardForAi(state, itemIds) : rest
    return { ...sent, scope: context?.scope || 'board', count: context?.count || 0 }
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
    getContext: contextOf,
    docs(target, options) {
      const groups = Object.values(stateOf(target)?.groups || {})
      return (contextOf(target, options).docIds || []).map(id => ({ id, title: groups.find(group => group.docId === id)?.title || docTitle(id) }))
    },
    scopeLabel(target, { onScreen = true } = {}) {
      const context = onScreen ? live(target) : null
      if (context?.scope === 'selection') return t('chat:whiteboard.scopeSelection', { count: context.count })
      return context?.scope === 'visible' ? t('chat:whiteboard.scopeVisible') : t('chat:whiteboard.scopeBoard')
    },
    stream({ target, conversationId, newConversation, regenerateId, messages, context, onToken, onDone, onError, onEvent, onJobId }) {
      return streamGraphChatAPI({
        kind: 'whiteboard',
        board_id: target.id,
        conversation_id: conversationId || undefined,
        new_conversation: newConversation || undefined,
        regenerate_message_id: regenerateId || undefined,
        messages,
        related_doc_ids: context.docIds || [],
        excluded_doc_ids: context.excludedDocIds || [],
        graph_context: context.text || null,
      }, { onToken, onDone, onError, onEvent, onJobId })
    },
  }
}
