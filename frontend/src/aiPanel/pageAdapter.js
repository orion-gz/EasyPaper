// The page targets: library, dashboard, reading history and notes. One target per page kind and
// workspace mode; each question carries the page's live selection or visible list.
import { streamPageChatAPI } from '../api.js'
import { t } from '../i18n.js'

export const PAGE_KINDS = ['library', 'dashboard', 'history', 'notes']

/**
 * mode(): 'research' | 'general' (now). label(kind): the page's tab label.
 * context(): the page's live state or null: { selectedDocIds?, visibleDocIds?, periodDays? }
 */
export function createPageAdapter({ kind, mode, label, context, composerTools = null, navigate }) {
  const contextOf = (target, { onScreen = true } = {}) => (onScreen && target?.id === mode() ? context() || {} : {})

  return {
    kind,
    composerTools,
    targetOf: tab => (tab?.kind === 'page' && tab.target === kind ? { kind, id: mode(), label: label(kind) } : null),
    getContext: (target, options) => contextOf(target, options),
    scopeLabel(target, options) {
      const live = contextOf(target, options)
      if (live.selectedDocIds?.length) return t('chat:page.scopeSelected', { count: live.selectedDocIds.length })
      if (live.visibleDocIds?.length) return t('chat:page.scopeVisible', { count: live.visibleDocIds.length })
      if (kind === 'history') return live.periodDays ? t('chat:page.scopeDays', { count: live.periodDays }) : t('chat:page.scopeAllTime')
      return ''
    },
    starterPrompt(target) {
      const general = target?.id === 'general'
      if (kind === 'library') return general ? t('chat:page.starter.libraryGeneral') : t('chat:page.starter.library')
      if (kind === 'dashboard') return general ? t('chat:page.starter.dashboardGeneral') : t('chat:page.starter.dashboard')
      if (kind === 'history') return t('chat:page.starter.history')
      return t('chat:page.starter.notes')
    },
    /** A library answer cites pages of several documents; the citation knows its own. */
    onCitation(_target, { dataset }) {
      if (!dataset.docId) return
      navigate(`#viewer?${new URLSearchParams({
        id: dataset.docId, page: dataset.pageCitation, quote: (dataset.evidenceQuote || '').slice(0, 300), occurrence: '1',
      })}`)
    },
    stream({ target, conversationId, newConversation, regenerateId, messages, context: live = {}, onToken, onDone, onError, onEvent, onJobId }) {
      return streamPageChatAPI({
        kind,
        mode: target.id,
        conversation_id: conversationId || undefined,
        new_conversation: newConversation || undefined,
        regenerate_message_id: regenerateId || undefined,
        messages,
        selected_doc_ids: (live.selectedDocIds || []).slice(0, 500), // server caps; ids order the context and scope the text search
        visible_doc_ids: (live.visibleDocIds || []).slice(0, 5000),
        period_days: live.periodDays ?? null,
      }, { onToken, onDone, onError, onEvent, onJobId })
    },
  }
}
