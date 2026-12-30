// The `graph` target: the Research Graph page. One target for the whole graph; each
// question carries the selected node and its papers, or the overview when nothing is selected.
import { streamGraphChatAPI } from '../api.js'
import { t } from '../i18n.js'

export const GRAPH_TARGET_ID = 'graph'

export function createGraphAdapter({ graph, composerTools = null }) {
  // Off screen the graph is the overview: a hidden graph's selection is not what the user is looking at.
  // Papers the user took out of the chips are left out; a node never loses all of them, since
  // the server would read every paper of a node sent with none. Without its own paper the node
  // goes too: its label and text (a note, a figure caption) come from that paper.
  const contextOf = ({ onScreen = true, excluded } = {}) => {
    const context = onScreen && graph()?.isMounted?.() ? graph().getAiContext({ excluded }) || {} : {}
    const papers = (context.papers || []).filter(paper => !excluded?.has(paper.id))
    if (!papers.length || papers.length === context.papers.length) return context
    return {
      ...context,
      ...(excluded.has(context.primaryDocId) && { primaryDocId: null, nodeId: null, nodeType: null, nodeLabel: null, graphContext: null }),
      papers,
      relatedDocIds: context.relatedDocIds.filter(id => !excluded.has(id)),
      paperCount: papers.length,
    }
  }

  return {
    kind: 'graph',
    composerTools,
    targetOf(tab) {
      return tab?.kind === 'page' && tab.target === 'graph'
        ? { kind: 'graph', id: GRAPH_TARGET_ID, label: t('chat:panel.targets.graph') }
        : null
    },
    getContext: (target, options) => contextOf(options),
    docs: (target, options) => contextOf(options).papers || [],
    scopeLabel(target, options) {
      const context = contextOf(options)
      if (context.nodeLabel) return t('chat:graph.scopeNode', { label: context.nodeLabel, count: context.paperCount || 0 })
      return context.papers?.length ? t('chat:page.scopeSelected', { count: context.papers.length }) : t('chat:graph.scopeOverview')
    },
    starterPrompt: (target, options) => (contextOf(options).nodeLabel ? t('chat:graph.starterNode') : t('chat:graph.starterOverview')),
    stream({ conversationId, newConversation, regenerateId, messages, context = {}, onToken, onDone, onError, onEvent, onJobId }) {
      const requestedSkills = context.requestedSkills ?? context.requested_skills
      return streamGraphChatAPI({
        kind: 'graph',
        conversation_id: conversationId || undefined,
        new_conversation: newConversation || undefined,
        regenerate_message_id: regenerateId || undefined,
        messages,
        node_id: context.nodeId || null,
        node_type: context.nodeType || null,
        node_label: context.nodeLabel || null,
        primary_doc_id: context.primaryDocId || null,
        related_doc_ids: context.relatedDocIds || [],
        excluded_doc_ids: context.excludedDocIds || [],
        graph_context: context.graphContext || null,
        enable_ui: context.enableUi !== undefined ? Boolean(context.enableUi) : true,
        enable_sandbox_visual: context.enableSandboxVisual !== undefined ? Boolean(context.enableSandboxVisual) : true,
        ui_action: context.uiAction || undefined,
        requested_skills: Array.isArray(requestedSkills) && requestedSkills.length ? requestedSkills : undefined,
        visual_format: context.visualFormat || undefined,
      }, { onToken, onDone, onError, onEvent, onJobId })
    },
  }
}
