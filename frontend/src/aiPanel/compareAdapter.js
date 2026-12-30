// The `compare` target: a set of 2–5 papers asked about together. It has no tab;
// library selection, the graph heatmap, the whiteboard and `#compare?ids=` open it.
import { streamCompareChatAPI } from '../api.js'
import { t } from '../i18n.js'

/** docs: [{ id, title }] in any order; the id is the sorted doc ids, as the backend keys it. */
export function compareTarget(docs) {
  const sorted = [...docs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return { kind: 'compare', id: sorted.map(doc => doc.id).join(','), label: sorted.map(doc => doc.title).join(' · ') }
}

/** docTitle(id): a paper's title; a conversation picked from the list carries only ids. */
export function createCompareAdapter({ composerTools = null, docTitle = id => id }) {
  return {
    kind: 'compare',
    composerTools,
    targetOf: () => null,
    getContext: () => ({}),
    // Taking a paper out keeps the conversation: its target stays the full set.
    docs: (target, { excluded } = {}) => target.id.split(',').filter(id => !excluded?.has(id)).map(id => ({ id, title: docTitle(id) })),
    starterPrompt: () => t('chat:compare.promptMethod'),
    stream({ target, conversationId, newConversation, regenerateId, messages, context = {}, onToken, onDone, onError, onEvent, onJobId }) {
      const requestedSkills = context.requestedSkills ?? context.requested_skills
      return streamCompareChatAPI({
        doc_ids: target.id.split(','),
        excluded_doc_ids: context.excludedDocIds || [],
        conversation_id: conversationId || undefined,
        new_conversation: newConversation || undefined,
        regenerate_message_id: regenerateId || undefined,
        messages,
        enable_ui: context.enableUi !== undefined ? Boolean(context.enableUi) : true,
        enable_sandbox_visual: context.enableSandboxVisual !== undefined ? Boolean(context.enableSandboxVisual) : true,
        ui_action: context.uiAction || undefined,
        requested_skills: Array.isArray(requestedSkills) && requestedSkills.length ? requestedSkills : undefined,
        visual_format: context.visualFormat || undefined,
      }, { onToken, onDone, onError, onEvent, onJobId })
    },
  }
}
