// The `document` target: one paper or document tab, backed by its iframe runtime
// (window.__easypaperDocument). With no open tab the conversation still works, with
// whole-document context and the page count read from the library record.
import { streamChatAPI } from '../api.js'
import { t } from '../i18n.js'

export function createDocumentAdapter({ tabs, composerTools = null, loadDocument, saveQuoteImage, quoteImageSource, navigate }) {
  const runtimeOf = target => tabs.documentRuntime?.(target.id) || null
  const pageCounts = new Map()
  // Off screen (another tab focused, or the AI Chats page) the conversation gets the whole document.
  const contextOf = (target, { onScreen = true } = {}) => {
    const live = runtimeOf(target)?.getAiContext?.()
    return live && onScreen ? live : { docId: target.id, totalPages: live?.totalPages ?? pageCounts.get(target.id) }
  }

  return {
    kind: 'document',
    composerTools,
    targetOf(tab) {
      return tab?.kind === 'document' ? { kind: 'document', id: tab.target, label: tab.title } : null
    },
    getContext: contextOf,
    docs: target => (target.label ? [{ id: target.id, title: target.label }] : []),
    /** Resolves once a closed tab's page count is known, so citations can link. */
    prepare(target) {
      if (runtimeOf(target) || pageCounts.has(target.id)) return null
      return loadDocument(target.id).then(doc => { pageCounts.set(target.id, Number(doc?.total_pages) || 0) })
    },
    stream({ target, conversationId, newConversation, regenerateId, messages, context = {}, image, onToken, onDone, onError, onEvent, onJobId }) {
      const page = context.page || context.currentPage || null
      return streamChatAPI(target.id, messages, onToken, onDone, onError, image, {
        conversationId, newConversation, regenerateId,
        currentPage: page,
        selectedText: context.selectedText,
        screenContext: page ? { mode: 'viewer', page_num: page, include_visual: null } : { mode: 'standalone', include_visual: false },
        verifyEvidence: context.verifyEvidence,
        enableUi: context.enableUi,
        enableSandboxVisual: context.enableSandboxVisual,
        uiAction: context.uiAction,
        requestedSkills: context.requestedSkills ?? context.requested_skills,
        visualFormat: context.visualFormat,
      }, onEvent, onJobId)
    },
    totalPages: target => Number(contextOf(target).totalPages) || 0,
    onCitation(target, citation) {
      const runtime = runtimeOf(target)
      if (runtime?.openEvidence) return runtime.openEvidence(citation)
      const params = new URLSearchParams({ id: target.id, page: citation.dataset.pageCitation })
      if (citation.dataset.evidenceQuote) params.set('quote', citation.dataset.evidenceQuote)
      params.set('occurrence', citation.dataset.evidenceOccurrence || '1')
      navigate(`#viewer?${params}`)
    },
    onMemo: async (target, memoContext, answer) => Boolean(await runtimeOf(target)?.createMemoFromAnswer?.(memoContext, answer)),
    starterPrompt: target => contextOf(target).contentKind === 'html_article' ? t('chat:readerPrompt.section') : t('chat:readerPrompt.page'),
    scopeLabel(target, options) {
      const context = contextOf(target, options)
      if (!context.currentPage) return ''
      const location = { page: context.currentPage }
      return context.contentKind === 'html_article' ? t('chat:readerScope.section', location) : t('chat:readerScope.page', location)
    },
    imageSrc: target => quoteImageSource(target.id),
    saveQuoteImage: (target, quoteId, dataUrl) => saveQuoteImage(target.id, quoteId, dataUrl),
  }
}
