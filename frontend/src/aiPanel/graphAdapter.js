// The `graph` target: the Research Graph page. One target for the whole graph; each
// question carries the selected node and its papers, or the overview when nothing is selected.
import { streamGraphChatAPI } from '../api.js'
import { t } from '../i18n.js'

export const GRAPH_TARGET_ID = 'graph'

export function createGraphAdapter({ graph, composerTools = null }) {
  // Off screen the graph is the overview: a hidden graph's selection is not what the user is looking at.
  const contextOf = ({ onScreen = true } = {}) => (onScreen && graph()?.isMounted?.() ? graph().getAiContext() || {} : {})

  return {
    kind: 'graph',
    composerTools,
    targetOf(tab) {
      return tab?.kind === 'page' && tab.target === 'graph'
        ? { kind: 'graph', id: GRAPH_TARGET_ID, label: t('chat:panel.targets.graph') }
        : null
    },
    getContext: (target, options) => contextOf(options),
    scopeLabel(target, options) {
      const context = contextOf(options)
      return context.nodeLabel
        ? t('chat:graph.scopeNode', { label: context.nodeLabel, count: context.paperCount || 0 })
        : t('chat:graph.scopeOverview')
    },
    starterPrompt: (target, options) => (contextOf(options).nodeLabel ? t('chat:graph.starterNode') : t('chat:graph.starterOverview')),
    stream({ conversationId, newConversation, messages, context, onToken, onDone, onError, onEvent }) {
      return streamGraphChatAPI({
        kind: 'graph',
        conversation_id: conversationId || undefined,
        new_conversation: newConversation || undefined,
        messages,
        node_id: context.nodeId || null,
        node_type: context.nodeType || null,
        node_label: context.nodeLabel || null,
        primary_doc_id: context.primaryDocId || null,
        related_doc_ids: context.relatedDocIds || [],
        graph_context: context.graphContext || null,
        enable_ui: context.enableUi !== undefined ? Boolean(context.enableUi) : true,
        enable_sandbox_visual: context.enableSandboxVisual !== undefined ? Boolean(context.enableSandboxVisual) : true,
        ui_action: context.uiAction || undefined,
      }, { onToken, onDone, onError, onEvent })
    },
  }
}
