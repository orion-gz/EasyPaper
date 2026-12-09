// The `document` target: one paper or document tab, backed by its iframe runtime
// (window.__easypaperDocument). The tab may be closed; the conversation still works
// without page context then.
import { streamChatAPI } from '../api.js'
import { t } from '../i18n.js'

export function createDocumentAdapter({ tabs, saveQuoteImage, quoteImageSource, navigate }) {
  const runtimeOf = target => tabs.documentRuntime?.(target.id) || null
  const contextOf = target => runtimeOf(target)?.getAiContext?.() || { docId: target.id }

  return {
    kind: 'document',
    targetOf(tab) {
      return tab?.kind === 'document' ? { kind: 'document', id: tab.target, label: tab.title } : null
    },
    getContext: contextOf,
    stream({ target, conversationId, newConversation, messages, context, image, onToken, onDone, onError, onEvent }) {
      const page = context.page || context.currentPage || null
      return streamChatAPI(target.id, messages, onToken, onDone, onError, image, {
        conversationId, newConversation,
        currentPage: page,
        selectedText: context.selectedText,
        screenContext: page ? { mode: 'viewer', page_num: page, include_visual: null } : undefined,
        verifyEvidence: context.verifyEvidence,
      }, onEvent)
    },
    totalPages: target => Number(contextOf(target).totalPages) || 0,
    onCitation(target, citation) {
      const runtime = runtimeOf(target)
      if (runtime?.openEvidence) return runtime.openEvidence(citation)
      navigate(`#viewer?id=${encodeURIComponent(target.id)}&page=${encodeURIComponent(citation.dataset.pageCitation)}`)
    },
    onMemo: async (target, memoContext, answer) => Boolean(await runtimeOf(target)?.createMemoFromAnswer?.(memoContext, answer)),
    starterPrompt: target => contextOf(target).contentKind === 'html_article' ? t('chat:readerPrompt.section') : t('chat:readerPrompt.page'),
    scopeLabel(target) {
      const context = contextOf(target)
      if (!context.currentPage) return ''
      const location = { page: context.currentPage }
      return context.contentKind === 'html_article' ? t('chat:readerScope.section', location) : t('chat:readerScope.page', location)
    },
    imageSrc: target => quoteImageSource(target.id),
    saveQuoteImage: (target, quoteId, dataUrl) => saveQuoteImage(target.id, quoteId, dataUrl),
  }
}
