import { icon } from './icons.js'
import { formatTranslationHtml } from './textFormat.js'
import { renderMemoMarkdownHtml } from './memoMarkdown.js'
import { getLocale, t } from './i18n.js'
import {
  NODE_TYPE_ORDER,
  NODE_TYPE_SPECS,
  EDGE_TYPE_ORDER,
  EDGE_TYPE_SPECS,
  USER_LINK_RELATIONS,
  GRAPH_LENS_ORDER,
  COLOR_BY_MODES,
  DEFAULT_PHYSICS_CONFIG,
  createDefaultNodeTypeVisibility,
  createDefaultEdgeTypeVisibility,
  getLensPreset,
  computeCitationLineage,
  nodeShapeSvg,
  edgeSampleSvg,
  enrichGraphElements,
  computeGraphSummary,
  extractStructuredTagGroups,
  computeTagFilteredSubgraphIds,
  categorizePaperRelations,
  buildRecommendationGhostElements,
  collectGapNodeIds,
  collectGraphChatContext,
  computeSearchSubgraph,
  pushNavHistory,
} from './researchGraphModel.js'

const RG_ZOOM_IN_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>'
const RG_ZOOM_OUT_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"/></svg>'

const RG_NODE_TYPE_LABELS = {
  paper: () => t('common:researchGraph.nodeType.paper'),
  concept: () => t('common:researchGraph.nodeType.concept'),
  tag: () => t('common:researchGraph.nodeType.tag'),
  note: () => t('common:researchGraph.nodeType.note'),
  figure: () => t('common:researchGraph.nodeType.figure'),
  recommendation: () => t('common:researchGraph.nodeType.recommendation'),
}

const RG_EDGE_TYPE_LABELS = {
  user_link: () => t('common:researchGraph.edgeType.user_link'),
  citation: () => t('common:researchGraph.edgeType.citation'),
  bib_coupling: () => t('common:researchGraph.edgeType.bib_coupling'),
  same_domain: () => t('common:researchGraph.edgeType.same_domain'),
  same_method: () => t('common:researchGraph.edgeType.same_method'),
  suggested_link: () => t('common:researchGraph.edgeType.suggested_link'),
  category: () => t('common:researchGraph.edgeType.category'),
  similar_to: () => t('common:researchGraph.edgeType.similar_to'),
  has_concept: () => t('common:researchGraph.edgeType.has_concept'),
  tagged_with: () => t('common:researchGraph.edgeType.tagged_with'),
  notes_on: () => t('common:researchGraph.edgeType.notes_on'),
  shows_figure: () => t('common:researchGraph.edgeType.shows_figure'),
  recommended_for: () => t('common:researchGraph.edgeType.recommended_for'),
}

const RG_USER_LINK_RELATION_LABELS = {
  related: () => t('common:researchGraph.userLink.relRelated'),
  extends: () => t('common:researchGraph.userLink.relExtends'),
  contrasts: () => t('common:researchGraph.userLink.relContrasts'),
  baseline: () => t('common:researchGraph.userLink.relBaseline'),
}

const RG_LENS_LABELS = {
  landscape: () => t('common:researchGraph.lens.landscape'),
  lineage: () => t('common:researchGraph.lens.lineage'),
  activity: () => t('common:researchGraph.lens.activity'),
  full: () => t('common:researchGraph.lens.full'),
}

const RG_COLOR_BY_LABELS = {
  folder: () => t('common:researchGraph.groups.byFolder'),
  domain: () => t('common:researchGraph.groups.byDomain'),
  method: () => t('common:researchGraph.groups.byMethod'),
  topic: () => t('common:researchGraph.groups.byTopic'),
  status: () => t('common:researchGraph.groups.byStatus'),
}

function getGraphNodeTypeMeta(type) {
  if (type === 'recommendation') {
    return {
      type: 'recommendation',
      label: RG_NODE_TYPE_LABELS.recommendation(),
      color: 'var(--control-accent, #3987e5)',
      shape: 'hexagon',
      icon: 'sparkles',
    }
  }
  const spec = NODE_TYPE_SPECS[type]
  if (!spec) {
    return { type, label: type || '', color: 'var(--text-tertiary)', shape: 'ellipse', icon: 'fileText' }
  }
  const labelFn = RG_NODE_TYPE_LABELS[type]
  return {
    type: spec.type,
    label: labelFn ? labelFn() : type,
    color: `var(${spec.colorVar}, ${spec.fallback})`,
    shape: spec.shape,
    icon: spec.icon,
  }
}

function getGraphEdgeTypeLabel(type) {
  const labelFn = RG_EDGE_TYPE_LABELS[type]
  return labelFn ? labelFn() : (type || '')
}

function getUserLinkRelationLabel(rel) {
  const fn = RG_USER_LINK_RELATION_LABELS[rel]
  return fn ? fn() : RG_USER_LINK_RELATION_LABELS.related()
}

function getAllRelationLabelsMap() {
  return {
    related: getUserLinkRelationLabel('related'),
    extends: getUserLinkRelationLabel('extends'),
    contrasts: getUserLinkRelationLabel('contrasts'),
    baseline: getUserLinkRelationLabel('baseline'),
    same_domain: getGraphEdgeTypeLabel('same_domain'),
    same_method: getGraphEdgeTypeLabel('same_method'),
    bib_coupling: getGraphEdgeTypeLabel('bib_coupling'),
  }
}

function getTierLabelsMap() {
  return {
    foundational: t('common:researchGraph.lens.tierFoundational'),
    followup: t('common:researchGraph.lens.tierFollowup'),
    tierPrefix: t('common:researchGraph.lens.tierPrefix'),
  }
}

function getGraphTagRoleLabel(role) {
  if (role === 'primary_topic') return t('common:researchGraph.tagGroup.primary_topic')
  if (role === 'domain') return t('common:researchGraph.tagGroup.domain')
  if (role === 'method') return t('common:researchGraph.tagGroup.method')
  return t('common:researchGraph.tagGroup.legacy')
}

function formatGroupDisplayName(group) {
  if (!group) return ''
  if (group.label === '__unfiled__') return t('common:researchGraph.groups.unfiled')
  if (group.label === '__untagged__') return t('common:researchGraph.groups.untagged')
  if (group.label === '__status_favorite__') return t('common:researchGraph.legend.statusFavorite')
  if (group.label === '__status_read__') return t('common:researchGraph.legend.statusRead')
  if (group.label === '__status_reading__') return t('common:researchGraph.groups.statusReading')
  if (group.label === '__status_unread__') return t('common:researchGraph.legend.statusUnread')
  return group.label || ''
}

function formatGraphLoadedRelativeTime(date) {
  if (!date) return ''
  const diffSec = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000))
  if (diffSec < 60) return t('common:researchGraph.overview.justNow')
  const locale = getLocale() || 'en'
  const rtf = typeof Intl !== 'undefined' && Intl.RelativeTimeFormat
    ? new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
    : null
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return rtf ? rtf.format(-diffMin, 'minute') : `${diffMin}m`
  const diffHour = Math.round(diffMin / 60)
  if (diffHour < 24) return rtf ? rtf.format(-diffHour, 'hour') : `${diffHour}h`
  const diffDay = Math.round(diffHour / 24)
  return rtf ? rtf.format(-diffDay, 'day') : `${diffDay}d`
}

function computeGraphDataSignature(data) {
  const nodes = Array.isArray(data?.nodes) ? data.nodes : []
  const edges = Array.isArray(data?.edges) ? data.edges : []
  const nodeIds = nodes.map(n => String(n?.id ?? '')).sort()
  const edgeKeys = edges
    .map(e => `${e?.source ?? ''}|${e?.target ?? ''}|${e?.type ?? ''}|${e?.ref_num ?? ''}|${e?.category ?? ''}|${e?.shared_domain ?? ''}|${e?.shared_method ?? ''}|${e?.shared_ref_count ?? ''}|${e?.verified ? 'v' : ''}|${e?.relation ?? ''}`)
    .sort()
  const syncKey = data?.sync_status
    ? `${data.sync_status.synced_papers ?? 0}/${data.sync_status.total_papers ?? 0}/${data.sync_status.pending_papers ?? 0}/${data.sync_status.pending_tags ?? 0}/${data.sync_status.pending_relations ?? 0}/${data.sync_status.domain_edges ?? 0}/${data.sync_status.method_edges ?? 0}/${data.sync_status.bib_coupling_edges ?? 0}/${data.sync_status.verified_edges ?? 0}/${data.sync_status.suggested_edges ?? 0}`
    : ''
  return `${nodeIds.length}:${edgeKeys.length}:${syncKey}:${nodeIds.join(',')}|${edgeKeys.join(',')}`
}

export function createResearchGraphController(deps) {
  const {
    $,
    escapeHtml,
    renderBoldText,
    truncateForList,
    bindSlidingIndicator,
    enableAutoAnimate,
    isMinimalUi,
    isWorkspacePageVisible,
    getFavoriteIds,
    isFavoriteDoc,
    toggleFavoriteDoc,
    loadMemos,
    loadAnnotations,
    getTranslationOptions,
    adaptiveBriefingSummary,
    showToast,
    openFromLibrary,
    openLibraryDetailPanel,
    openAnnotationTarget,
    openGraphPaperChatDrawer,
    launchCompareByDocIds,
    openWhiteboardForSeed,
    switchGraphSubView,
    onHeatmapLocaleRefresh,
    COMPARE_MIN_DOCS,
    COMPARE_MAX_DOCS,
    // API & chat formatting functions
    mountChatModelPicker,
    streamGraphChatAPI,
    formatChatHtml,
    decorateCodeBlocks,
    installCodeCopy,
    chatMessageText,
    fetchLibraryGraph,
    fetchLibraryDoc,
    fetchGraphNodeQuestions,
    searchGraphNodes,
    upsertLibraryGraphLink,
    deleteLibraryGraphLink,
    respondLibraryGraphSuggestion,
    resyncLibraryGraph,
    fetchLibraryGaps,
    fetchPrimer,
    fetchReadingRecommendations,
    fetchCachedReadingRecommendations,
    importURL,
    invalidateLibraryGetCache,
    // DOM elements
    libraryGraphSection,
    libraryGraphView,
    libraryGraphRow,
    libraryGraphCanvas,
    libraryGraphDetailPanel,
    libraryGraphSearchInput,
    libraryGraphPendingBanner,
    libraryGraphViewToggleGraph,
    libraryGraphViewToggleHeatmap,
    libraryHeatmapList,
    libraryRecommendationsBtn,
    libraryRecommendationsList,
    chatDrawerEl,
  } = deps

  let graphEngine = null
  let pollTimeout = null
  let layoutReady = false

  // State
  let activeSubView = 'graph'
  let activeLens = 'landscape'
  let colorBy = 'folder'
  let colorByUserChosen = false
  let physicsConfig = { ...DEFAULT_PHYSICS_CONFIG }
  let nodeVisibility = { ...createDefaultNodeTypeVisibility(), ...getLensPreset('landscape').nodeTypes }
  let edgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...getLensPreset('landscape').edgeTypes }
  let hideLeafNodes = true
  let unreadOnly = false
  let folderFilter = 'all'
  let tagFilter = 'all'
  let localGraphActive = false
  let localGraphDepth = 1
  let perspectiveSubgraph = null // { query, nodeIds } | null
  let resyncingGraph = false
  let connectMode = false
  let settingsOpen = false
  let inspectorCollapsed = true
  let inspectorTab = 'details' // 'details' | 'chat'
  let inspectorDetailsPane = null
  let inspectorChatPane = null
  let fullscreenActive = false

  // Right-sidebar Graph AI Q&A state
  let graphChatThreads = new Map() // threadKey -> { threadId, messages, excludedDocIds, sourcesExpanded }
  let graphChatContext = null
  let graphChatActiveStream = null
  let graphChatStreamState = null // { threadKey, accumulatedText, replyBubble }
  let graphChatThreadSeq = 0

  let lastGraphData = null
  let graphLoadedAt = null
  let selectedNodeId = null
  let selectedEdge = null
  let pathFinderMode = false
  let pathStartNode = null
  let lastPathResult = null
  let gapsOverlayActive = false
  let cachedGaps = null
  let ghostRecsVisible = false
  let cachedRecommendations = null
  let isRecommendationsExpanded = false
  let navHistory = []
  let navIndex = -1
  let suppressHistoryPush = false
  let multiSelectedPapers = []
  let searchMatchIds = []
  let searchMatchIndex = -1
  let searchRequestSeq = 0
  let gapsRequestSeq = 0
  let lastGraphSignature = ''
  let pendingDataReady = null
  let pendingDocCount = 0
  let requestEpoch = 0
  let pollErrorStreak = 0
  let searchTimer = null
  let pendingLinkModalState = null // { sourceDocId, targetDocId, relation, note, isEdit }

  function setSettingsOpen(open, { restoreFocus = false } = {}) {
    settingsOpen = Boolean(open)
    const pop = $('rg-settings-popover')
    if (pop) pop.classList.toggle('hidden', !settingsOpen)
    const btn = $('rg-settings-toggle-btn')
    if (btn) {
      btn.setAttribute('aria-expanded', String(settingsOpen))
      btn.classList.toggle('is-active', settingsOpen)
      if (!settingsOpen && restoreFocus) btn.focus()
    }
    if (settingsOpen && lastGraphData) {
      renderSettingsPopover()
    }
  }

  function getDetailsContainer() {
    return inspectorDetailsPane || libraryGraphDetailPanel
  }

  function getGraphChatThreadKey(nodeId = selectedNodeId) {
    return nodeId || '__overview__'
  }

  function getOrCreateGraphChatThread(threadKey) {
    let thread = graphChatThreads.get(threadKey)
    if (!thread) {
      graphChatThreadSeq += 1
      thread = {
        threadId: `t${graphChatThreadSeq}`,
        messages: [],
        excludedDocIds: new Set(),
        sourcesExpanded: false,
      }
      graphChatThreads.set(threadKey, thread)
    }
    return thread
  }

  function abortGraphChatStream({ keepPartial = true, notify = false } = {}) {
    if (!graphChatActiveStream) return
    const abortFn = graphChatActiveStream
    const active = graphChatStreamState
    graphChatActiveStream = null
    graphChatStreamState = null
    try { abortFn() } catch { /* ignore abort errors */ }
    if (active) {
      const thread = graphChatThreads.get(active.threadKey)
      if (thread) {
        if (keepPartial && active.accumulatedText.trim()) {
          thread.messages.push({ role: 'assistant', content: active.accumulatedText.trim() })
        } else if (thread.messages.length > 0 && thread.messages[thread.messages.length - 1].role === 'user') {
          thread.messages.pop()
        }
      }
    }
    updateGraphChatComposerState(false)
    if (notify) showToast(t('common:researchGraph.chat.stopped'), 'info')
  }

  function formatGraphChatRelationBadge(paper) {
    if (!paper) return ''
    switch (paper.relationType) {
      case 'user_link': {
        const rel = getUserLinkRelationLabel(paper.relationDetail || 'related')
        return `${t('common:researchGraph.chat.relUserLink')}: ${rel}`
      }
      case 'cites':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relCites')} ${paper.relationDetail}`
          : t('common:researchGraph.chat.relCites')
      case 'cited_by':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relCitedBy')} ${paper.relationDetail}`
          : t('common:researchGraph.chat.relCitedBy')
      case 'bib_coupling':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relBibCoupling')} (${paper.relationDetail})`
          : t('common:researchGraph.chat.relBibCoupling')
      case 'domain_and_method':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relBothAxes')}: ${paper.relationDetail}`
          : t('common:researchGraph.chat.relBothAxes')
      case 'same_domain':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relSameDomain')}: ${paper.relationDetail}`
          : t('common:researchGraph.chat.relSameDomain')
      case 'same_method':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relSameMethod')}: ${paper.relationDetail}`
          : t('common:researchGraph.chat.relSameMethod')
      case 'category':
        return paper.relationDetail || t('common:researchGraph.chat.relSharedTopic')
      case 'suggested_link':
        return t('common:researchGraph.edgeType.suggested_link')
      case 'shared_concept':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relSharedConcept')}: ${paper.relationDetail}`
          : t('common:researchGraph.chat.relSharedConcept')
      case 'shared_tag':
        return paper.relationDetail || t('common:researchGraph.chat.relSharedTag')
      case 'has_concept':
        return t('common:researchGraph.chat.relConceptPaper')
      case 'tagged_with':
        return t('common:researchGraph.chat.relTagPaper')
      case 'similar_to':
        return paper.relationDetail
          ? `${t('common:researchGraph.chat.relSimilarConcept')}: ${paper.relationDetail}`
          : t('common:researchGraph.chat.relSimilarConcept')
      case 'recommended_for':
        return t('common:researchGraph.chat.relRecSource')
      default:
        return t('common:researchGraph.chat.relHubPaper')
    }
  }

  function getActiveGraphChatDocSelection(ctx, thread) {
    if (!ctx) return { primaryDocId: null, relatedDocIds: [], totalPapers: 0 }
    const excluded = thread?.excludedDocIds || new Set()
    const primaryDocId = ctx.primaryDocId || null
    const relatedDocIds = (ctx.relatedPapers || [])
      .filter(p => p.docId && p.docId !== primaryDocId && !excluded.has(p.docId))
      .map(p => p.docId)
    const totalPapers = (primaryDocId ? 1 : 0) + relatedDocIds.length
    return { primaryDocId, relatedDocIds, totalPapers }
  }

  function getGraphChatStarterPrompts(ctx) {
    if (!ctx) return []
    if (ctx.scope === 'paper') {
      if ((ctx.relatedPapers || []).length > 0) {
        const prompts = [t('common:researchGraph.chat.starterPaperCompare')]
        if ((ctx.cites || []).length > 0) {
          prompts.push(t('common:researchGraph.chat.starterPaperPrereq'))
        }
        prompts.push(t('common:researchGraph.chat.starterPaperSynthesis'))
        return prompts
      }
      return [
        t('common:researchGraph.chat.starterPaperSolo'),
        t('common:researchGraph.chat.starterPaperSynthesis'),
      ]
    }
    if (ctx.scope === 'concept' || ctx.scope === 'tag') {
      return [
        t('common:researchGraph.chat.starterConcept'),
        t('common:researchGraph.chat.starterOverviewFlow'),
      ]
    }
    if (ctx.scope === 'note' || ctx.scope === 'figure') {
      return [
        t('common:researchGraph.chat.starterNoteFigure'),
        t('common:researchGraph.chat.starterPaperCompare'),
      ]
    }
    return [
      t('common:researchGraph.chat.starterOverviewFlow'),
      t('common:researchGraph.chat.starterOverviewOrder'),
    ]
  }

  function syncGraphChatContext(activeNodeOverride = undefined) {
    const resolvedNode = activeNodeOverride !== undefined
      ? activeNodeOverride
      : (selectedNodeId ? (graphEngine?.getNodeData?.(selectedNodeId) || lastGraphData?.nodes?.find(n => n.id === selectedNodeId) || null) : null)
    const nodeId = resolvedNode?.id || (activeNodeOverride === null ? null : selectedNodeId)
    const prevKey = graphChatContext?.focusNode?.id || '__overview__'
    const nextKey = getGraphChatThreadKey(nodeId)
    if (graphChatActiveStream && graphChatStreamState && graphChatStreamState.threadKey !== nextKey) {
      abortGraphChatStream({ keepPartial: true, notify: false })
    }
    graphChatContext = collectGraphChatContext(lastGraphData || { nodes: [], edges: [] }, nodeId, {
      maxRelatedPapers: 5,
      activeNode: resolvedNode,
    })
    renderGraphChatContextCard()
    if (prevKey !== nextKey || !graphChatActiveStream) {
      renderGraphChatMessages()
    }
    updateGraphChatPlaceholder()
  }

  function updateGraphChatPlaceholder() {
    const input = $('rg-chat-input')
    if (!input) return
    const ctx = graphChatContext
    if (ctx?.focusNode?.label) {
      input.placeholder = t('common:researchGraph.chat.placeholderNode', {
        label: truncateForList(ctx.focusNode.label, 24),
      })
    } else {
      input.placeholder = t('common:researchGraph.chat.placeholderOverview')
    }
    const hint = $('rg-chat-hint')
    if (hint) hint.textContent = t('common:researchGraph.chat.shortcutHint')
  }

  function updateGraphChatComposerState(isGenerating) {
    const input = $('rg-chat-input')
    const sendBtn = $('rg-chat-send-btn')
    if (input) input.disabled = Boolean(isGenerating)
    if (sendBtn) {
      const label = isGenerating
        ? (t('chat:composer.stop') || 'Stop')
        : (t('chat:composer.send') || 'Send')
      sendBtn.dataset.state = isGenerating ? 'streaming' : 'idle'
      sendBtn.title = label
      sendBtn.setAttribute('aria-label', label)
      sendBtn.innerHTML = isGenerating
        ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>'
        : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>'
    }
  }

  function renderGraphChatContextCard() {
    const card = $('rg-chat-context-card')
    if (!card) return
    const ctx = graphChatContext || collectGraphChatContext(lastGraphData || { nodes: [], edges: [] }, selectedNodeId)
    const threadKey = getGraphChatThreadKey(ctx.focusNode?.id || null)
    const thread = getOrCreateGraphChatThread(threadKey)
    const { primaryDocId, totalPapers } = getActiveGraphChatDocSelection(ctx, thread)

    const focusMeta = ctx.focusNode
      ? getGraphNodeTypeMeta(ctx.focusNode.type)
      : { color: 'var(--control-accent)', shape: 'ellipse', label: t('common:researchGraph.brief.title'), icon: 'network' }
    const focusTitle = ctx.focusNode?.label || t('common:researchGraph.chat.overviewTitle')

    const summaryText = totalPapers === 1
      ? t('common:researchGraph.chat.contextSummarySingle')
      : t('common:researchGraph.chat.contextSummary', { papers: totalPapers })

    const dataBadges = []
    if (ctx.concepts.length > 0) dataBadges.push(t('common:researchGraph.chat.dataConcepts', { count: ctx.concepts.length }))
    if (ctx.tags.length > 0) dataBadges.push(t('common:researchGraph.chat.dataTags', { count: ctx.tags.length }))
    if (ctx.notes.length > 0) dataBadges.push(t('common:researchGraph.chat.dataMemos', { count: ctx.notes.length }))
    if (ctx.figures.length > 0) dataBadges.push(t('common:researchGraph.chat.dataFigures', { count: ctx.figures.length }))
    const citationTotal = (ctx.cites?.length || 0) + (ctx.citedBy?.length || 0)
    if (citationTotal > 0) dataBadges.push(t('common:researchGraph.chat.dataCitations', { count: citationTotal }))
    if ((ctx.userLinks?.length || 0) > 0) dataBadges.push(t('common:researchGraph.chat.dataLinks', { count: ctx.userLinks.length }))

    const canClear = thread.messages.length > 0 && !graphChatActiveStream

    const primaryChipHtml = ctx.primaryPaper
      ? `
        <span class="rg-chat-source-chip is-primary" role="listitem" title="${escapeHtml(ctx.primaryPaper.label || '')}">
          <span class="rg-chat-source-primary-tag">${escapeHtml(t('common:researchGraph.chat.primaryBadge'))}</span>
          <span class="rg-chat-source-chip-title">${escapeHtml(ctx.primaryPaper.label || '')}</span>
        </span>
      `
      : ''

    const relatedChipsHtml = (ctx.relatedPapers || []).map(rp => {
      const checked = !thread.excludedDocIds.has(rp.docId)
      const relBadge = formatGraphChatRelationBadge(rp)
      const chipTooltip = relBadge ? `${rp.label} (${relBadge})` : rp.label
      return `
        <span class="rg-chat-source-chip${checked ? '' : ' is-excluded'}" role="listitem">
          <button type="button" class="rg-chat-source-chip-toggle" data-rg-chat-toggle-doc="${escapeHtml(rp.docId)}" aria-pressed="${checked}" aria-label="${escapeHtml(t('common:researchGraph.chat.excludePaperAria'))}" title="${escapeHtml(chipTooltip)}">
            <span class="rg-chat-source-chip-title">${escapeHtml(rp.label)}</span>
          </button>
          <button type="button" class="rg-chat-source-focus-btn" data-rg-focus-node="${escapeHtml(rp.nodeId)}" title="${escapeHtml(t('common:researchGraph.chat.focusPaperBtn'))}" aria-label="${escapeHtml(t('common:researchGraph.chat.focusPaperBtn'))}">${icon('target', 11)}</button>
        </span>
      `
    }).join('')

    const hasPaperChips = Boolean(primaryChipHtml || relatedChipsHtml)

    card.innerHTML = `
      <div class="rg-chat-context-head">
        <div class="rg-chat-context-focus">
          <span class="rg-shape-wrap">${ctx.focusNode ? nodeShapeSvg(focusMeta.shape, focusMeta.color, 11) : icon('network', 13)}</span>
          <span class="rg-chat-context-title" title="${escapeHtml(focusTitle)}">${escapeHtml(focusTitle)}</span>
        </div>
        ${canClear ? `
          <button type="button" id="rg-chat-clear-btn" class="rg-chat-clear-btn" title="${escapeHtml(t('common:researchGraph.chat.clearThread'))}">
            ${icon('refreshCw', 11)}<span>${escapeHtml(t('common:researchGraph.chat.clearThread'))}</span>
          </button>
        ` : ''}
      </div>
      <div class="rg-chat-context-meta-row">
        <span class="rg-chat-summary-pill">${escapeHtml(summaryText)}</span>
        ${dataBadges.length ? `<span class="rg-chat-data-inline" aria-label="${escapeHtml(t('common:researchGraph.chat.dataHeading'))}" title="${escapeHtml(dataBadges.join(' · '))}">${escapeHtml(dataBadges.slice(0, 3).join(' · '))}</span>` : ''}
      </div>
      ${hasPaperChips ? `
        <div class="rg-chat-source-chips" role="list" aria-label="${escapeHtml(t('common:researchGraph.chat.sourcesHeading'))}">
          ${primaryChipHtml}
          ${relatedChipsHtml}
        </div>
      ` : ''}
    `

    $('rg-chat-clear-btn')?.addEventListener('click', () => {
      if (graphChatActiveStream) return
      graphChatThreadSeq += 1
      thread.threadId = `t${graphChatThreadSeq}`
      thread.messages = []
      renderGraphChatContextCard()
      renderGraphChatMessages()
    })

    card.querySelectorAll('[data-rg-chat-toggle-doc]').forEach(btn => {
      btn.addEventListener('click', () => {
        const docId = btn.dataset.rgChatToggleDoc
        if (!docId) return
        if (thread.excludedDocIds.has(docId)) thread.excludedDocIds.delete(docId)
        else thread.excludedDocIds.add(docId)
        renderGraphChatContextCard()
      })
    })
  }

  function createGraphChatMessageElement(role, content, { isHtml = false, isError = false } = {}) {
    const msgEl = document.createElement('div')
    msgEl.className = `rg-chat-msg rg-chat-msg--${role}`
    const bubble = document.createElement('div')
    bubble.className = 'rg-chat-bubble'
    if (isHtml) {
      bubble.innerHTML = content
      if (decorateCodeBlocks) decorateCodeBlocks(bubble)
    } else {
      bubble.textContent = content
    }
    msgEl.appendChild(bubble)

    if (role === 'assistant' && content && !isError) {
      const actions = document.createElement('div')
      actions.className = 'rg-chat-msg-actions'
      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.className = 'rg-chat-copy-btn'
      copyBtn.innerHTML = `${icon('clipboard', 11)}<span>${escapeHtml(t('common:researchGraph.chat.copy'))}</span>`
      copyBtn.addEventListener('click', () => {
        const plain = chatMessageText ? chatMessageText(bubble) : bubble.innerText
        if (navigator.clipboard) {
          navigator.clipboard.writeText(plain).then(
            () => showToast(t('common:researchGraph.chat.copied'), 'success'),
            () => showToast(t('common:researchGraph.chat.copyError'), 'error'),
          )
        }
      })
      actions.appendChild(copyBtn)
      msgEl.appendChild(actions)
    }
    return { msgEl, bubble }
  }

  function renderGraphChatMessages() {
    const container = $('rg-chat-messages')
    if (!container) return
    const ctx = graphChatContext || collectGraphChatContext(lastGraphData || { nodes: [], edges: [] }, selectedNodeId)
    const threadKey = getGraphChatThreadKey(ctx.focusNode?.id || null)
    const thread = getOrCreateGraphChatThread(threadKey)
    const { primaryDocId, relatedDocIds, totalPapers } = getActiveGraphChatDocSelection(ctx, thread)

    container.innerHTML = ''
    if (thread.messages.length === 0) {
      if (totalPapers === 0) {
        container.innerHTML = `
          <div class="rg-chat-empty">
            <p class="rg-chat-empty-lead">${escapeHtml(t('common:researchGraph.chat.noPapers'))}</p>
          </div>
        `
        return
      }
      const leadText = primaryDocId
        ? (relatedDocIds.length > 0
          ? t('common:researchGraph.chat.emptyLeadPaper', { count: relatedDocIds.length })
          : t('common:researchGraph.chat.emptyLeadSingle'))
        : t('common:researchGraph.chat.emptyLeadGroup', { count: totalPapers })
      const starters = getGraphChatStarterPrompts(ctx)
      container.innerHTML = `
        <div class="rg-chat-empty" data-rg-chat-empty>
          <p class="rg-chat-empty-lead">${escapeHtml(leadText)}</p>
          <p class="rg-chat-empty-hint">${escapeHtml(t('common:researchGraph.chat.clickNodeHint'))}</p>
          <div class="rg-chat-starters">
            ${starters.map(q => `<button type="button" class="rg-chat-starter-btn" data-rg-chat-starter="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}
          </div>
        </div>
      `
      return
    }

    for (const msg of thread.messages) {
      const rendered = msg.role === 'assistant' && formatChatHtml
        ? createGraphChatMessageElement('assistant', formatChatHtml(msg.content), { isHtml: true })
        : createGraphChatMessageElement(msg.role, msg.content, { isHtml: false })
      container.appendChild(rendered.msgEl)
    }
    container.scrollTop = container.scrollHeight
  }

  function sendGraphChatMessage(promptOverride = null) {
    if (!streamGraphChatAPI) return
    if (graphChatActiveStream) return
    const input = $('rg-chat-input')
    const container = $('rg-chat-messages')
    if (!container) return
    const text = (promptOverride != null ? String(promptOverride) : (input?.value || '')).trim()
    if (!text) return

    const ctx = graphChatContext || collectGraphChatContext(lastGraphData || { nodes: [], edges: [] }, selectedNodeId)
    const threadKey = getGraphChatThreadKey(ctx.focusNode?.id || null)
    const thread = getOrCreateGraphChatThread(threadKey)
    const { primaryDocId, relatedDocIds, totalPapers } = getActiveGraphChatDocSelection(ctx, thread)
    if (totalPapers === 0) {
      showToast(t('common:researchGraph.chat.noPapers'), 'warning')
      return
    }

    if (input) {
      input.value = ''
      input.style.height = 'auto'
    }

    container.querySelector('[data-rg-chat-empty]')?.remove()
    thread.messages.push({ role: 'user', content: text })
    const userEl = createGraphChatMessageElement('user', text)
    container.appendChild(userEl.msgEl)

    // Typing indicator
    const typingEl = document.createElement('div')
    typingEl.className = 'rg-chat-msg rg-chat-msg--assistant rg-chat-typing'
    typingEl.innerHTML = `<div class="rg-chat-bubble"><div class="typing-container" role="status" aria-live="polite"><svg class="typing-spinner" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg><span class="typing-text">${escapeHtml(t('common:legacy.ui.1046') || 'AI is preparing a response')}</span></div></div>`
    container.appendChild(typingEl)
    container.scrollTop = container.scrollHeight

    updateGraphChatComposerState(true)
    renderGraphChatContextCard()

    let firstToken = true
    let accumulatedText = ''
    let replyBubble = null
    let replyMsgEl = null
    graphChatStreamState = { threadKey, accumulatedText: '', replyBubble: null }

    const activePayload = {
      nodeId: ctx.focusNode?.id || null,
      nodeType: ctx.focusNode?.type || ctx.scope,
      nodeLabel: ctx.focusNode?.label || null,
      primaryDocId,
      relatedDocIds,
      graphContext: ctx.graphContextText || null,
      threadId: thread.threadId,
      messages: thread.messages,
    }

    graphChatActiveStream = streamGraphChatAPI(
      activePayload,
      (token) => {
        if (firstToken) {
          if (!token.trim()) return
          typingEl.remove()
          const created = createGraphChatMessageElement('assistant', '', { isHtml: true })
          replyMsgEl = created.msgEl
          replyBubble = created.bubble
          container.appendChild(replyMsgEl)
          if (graphChatStreamState) graphChatStreamState.replyBubble = replyBubble
          firstToken = false
        }
        accumulatedText += token
        if (graphChatStreamState) graphChatStreamState.accumulatedText = accumulatedText
        if (replyBubble) {
          replyBubble.innerHTML = formatChatHtml ? formatChatHtml(accumulatedText) : escapeHtml(accumulatedText)
          if (decorateCodeBlocks) decorateCodeBlocks(replyBubble)
        }
        container.scrollTop = container.scrollHeight
      },
      () => {
        typingEl.remove()
        graphChatActiveStream = null
        graphChatStreamState = null
        const clean = accumulatedText.trim()
        if (clean) {
          thread.messages.push({ role: 'assistant', content: clean })
          if (replyMsgEl && replyBubble) {
            const finalized = createGraphChatMessageElement(
              'assistant',
              formatChatHtml ? formatChatHtml(clean) : escapeHtml(clean),
              { isHtml: true },
            )
            replyMsgEl.replaceWith(finalized.msgEl)
          }
        }
        updateGraphChatComposerState(false)
        renderGraphChatContextCard()
        container.scrollTop = container.scrollHeight
        input?.focus()
      },
      (err) => {
        typingEl.remove()
        graphChatActiveStream = null
        graphChatStreamState = null
        const errMsg = escapeHtml(err?.message || t('common:researchGraph.gaps.error'))
        if (firstToken) {
          if (thread.messages.length > 0 && thread.messages[thread.messages.length - 1].role === 'user') {
            thread.messages.pop()
          }
          const errEl = createGraphChatMessageElement(
            'assistant',
            `<span class="chat-error-text">${icon('alertTriangle', 13, 'style="vertical-align:-2px;margin-right:4px"')}${escapeHtml(t('common:researchGraph.chat.errorPrefix'))}: ${errMsg}</span>`,
            { isHtml: true, isError: true },
          )
          container.appendChild(errEl.msgEl)
        } else if (replyBubble) {
          replyBubble.innerHTML += `<br><br><span class="chat-error-text">[${errMsg}]</span>`
        }
        updateGraphChatComposerState(false)
        renderGraphChatContextCard()
        container.scrollTop = container.scrollHeight
        input?.focus()
      },
    )
  }

  function setInspectorTab(tab, { focusInput = false } = {}) {
    const nextTab = tab === 'chat' ? 'chat' : 'details'
    inspectorTab = nextTab
    const detailsTabBtn = $('rg-inspector-tab-details')
    const chatTabBtn = $('rg-inspector-tab-chat')
    if (detailsTabBtn) {
      detailsTabBtn.classList.toggle('is-active', inspectorTab === 'details')
      detailsTabBtn.setAttribute('aria-selected', String(inspectorTab === 'details'))
    }
    if (chatTabBtn) {
      chatTabBtn.classList.toggle('is-active', inspectorTab === 'chat')
      chatTabBtn.setAttribute('aria-selected', String(inspectorTab === 'chat'))
    }
    if (inspectorDetailsPane) inspectorDetailsPane.classList.toggle('hidden', inspectorTab !== 'details')
    if (inspectorChatPane) inspectorChatPane.classList.toggle('hidden', inspectorTab !== 'chat')
    const hudAskBtn = $('rg-ask-ai-btn')
    if (hudAskBtn) {
      const active = !inspectorCollapsed && inspectorTab === 'chat'
      hudAskBtn.classList.toggle('is-active', active)
      hudAskBtn.setAttribute('aria-pressed', String(active))
    }
    if (inspectorTab === 'chat') {
      syncGraphChatContext()
      if (focusInput) {
        requestAnimationFrame(() => $('rg-chat-input')?.focus())
      }
    }
  }

  function setInspectorCollapsed(collapsed) {
    inspectorCollapsed = Boolean(collapsed)
    if (libraryGraphRow) libraryGraphRow.classList.toggle('rg-inspector-collapsed', inspectorCollapsed)
    const toggleBtn = $('rg-inspector-toggle-btn')
    if (toggleBtn) {
      const label = inspectorCollapsed
        ? t('common:researchGraph.inspector.expand')
        : t('common:researchGraph.inspector.collapse')
      toggleBtn.title = label
      toggleBtn.setAttribute('aria-label', label)
      toggleBtn.setAttribute('aria-expanded', String(!inspectorCollapsed))
      toggleBtn.classList.toggle('is-active', !inspectorCollapsed)
    }
    const hudAskBtn = $('rg-ask-ai-btn')
    if (hudAskBtn) {
      const active = !inspectorCollapsed && inspectorTab === 'chat'
      hudAskBtn.classList.toggle('is-active', active)
      hudAskBtn.setAttribute('aria-pressed', String(active))
    }
    const detailsTarget = getDetailsContainer()
    if (!inspectorCollapsed && !selectedNodeId && !selectedEdge && !lastPathResult && !gapsOverlayActive && detailsTarget) {
      detailsTarget.innerHTML = renderGraphDetailEmptyState(lastGraphData)
    }
    if (!inspectorCollapsed && inspectorTab === 'chat') {
      syncGraphChatContext()
    }
  }

  function setFullscreen(active) {
    fullscreenActive = Boolean(active)
    if (libraryGraphSection) libraryGraphSection.classList.toggle('rg-fullscreen', fullscreenActive)
    const fsBtn = $('rg-fullscreen-btn')
    if (fsBtn) {
      const label = t('common:researchGraph.tools.fullscreen')
      fsBtn.title = label
      fsBtn.setAttribute('aria-label', label)
      fsBtn.setAttribute('aria-pressed', String(fullscreenActive))
      fsBtn.innerHTML = icon(fullscreenActive ? 'shrink' : 'expand', 14)
    }
    if (graphEngine && !graphEngine.destroyed()) {
      requestAnimationFrame(() => {
        if (graphEngine && !graphEngine.destroyed()) graphEngine.resize()
      })
    }
  }

  function setConnectMode(active) {
    connectMode = Boolean(active)
    if (connectMode && pathFinderMode) setPathFinderMode(false)
    graphEngine?.setConnectMode?.(connectMode)
    const btn = $('rg-connect-mode-btn')
    if (btn) {
      btn.setAttribute('aria-pressed', String(connectMode))
      btn.classList.toggle('is-active', connectMode)
    }
    updateCanvasBanner()
  }

  function updateCanvasStatsChip() {
    const el = $('rg-canvas-stats')
    if (!el || !graphEngine || graphEngine.destroyed()) return
    const stats = graphEngine.getVisibleStats()
    el.innerHTML = `
      <span>${escapeHtml(t('common:researchGraph.preview.statsChip', { papers: stats.visiblePapers, edges: stats.visibleEdges }))}</span>
      <span class="rg-stats-sep" aria-hidden="true">·</span>
      <span class="rg-stats-hint">${escapeHtml(t('common:researchGraph.preview.dragHint'))}</span>
    `
  }

  function setPerspectiveSubgraph(next) {
    perspectiveSubgraph = next && next.nodeIds && next.nodeIds.size > 0 ? next : null
    if (perspectiveSubgraph && localGraphActive) {
      localGraphActive = false
      graphEngine?.setLocalGraph?.({ active: false, centerId: null })
    }
    graphEngine?.setCustomFocusIds?.(perspectiveSubgraph ? perspectiveSubgraph.nodeIds : null)
    const subBtn = $('rg-search-subgraph-btn')
    if (subBtn) {
      subBtn.setAttribute('aria-pressed', String(Boolean(perspectiveSubgraph)))
      subBtn.classList.toggle('is-active', Boolean(perspectiveSubgraph))
    }
    updateCanvasBanner()
    updateCanvasStatsChip()
  }

  async function handleSuggestionAction({ sourceDocId, targetDocId, action, relation = 'related', note = '' }) {
    if (!respondLibraryGraphSuggestion || !sourceDocId || !targetDocId) return null
    try {
      const res = await respondLibraryGraphSuggestion({
        sourceDocId,
        targetDocId,
        action,
        relation,
        note,
      })
      const srcNodeId = `paper:${sourceDocId}`
      const tgtNodeId = `paper:${targetDocId}`
      if (lastGraphData) {
        const removableTypes = action === 'dismiss'
          ? new Set(['suggested_link', 'same_domain', 'same_method', 'bib_coupling'])
          : new Set(['suggested_link'])
        lastGraphData.edges = (lastGraphData.edges || []).filter(
          e => !(
            removableTypes.has(e.type) && (
              (e.source === srcNodeId && e.target === tgtNodeId) ||
              (e.source === tgtNodeId && e.target === srcNodeId)
            )
          ),
        )
        if (action === 'accept' && res?.edge) {
          lastGraphData.edges = lastGraphData.edges.filter(
            e => !(e.source === res.edge.source && e.target === res.edge.target && e.type === 'user_link'),
          )
          lastGraphData.edges.push(res.edge)
        }
        if (lastGraphData.sync_status) {
          lastGraphData.sync_status.suggested_edges = Math.max(
            0,
            (lastGraphData.edges || []).filter(e => e.type === 'suggested_link').length,
          )
          lastGraphData.sync_status.domain_edges = (lastGraphData.edges || []).filter(e => e.type === 'same_domain').length
          lastGraphData.sync_status.method_edges = (lastGraphData.edges || []).filter(e => e.type === 'same_method').length
          lastGraphData.sync_status.bib_coupling_edges = (lastGraphData.edges || []).filter(e => e.type === 'bib_coupling').length
        }
        lastGraphSignature = computeGraphDataSignature(lastGraphData)
      }
      graphEngine?.removeEdge?.(srcNodeId, tgtNodeId, 'suggested_link')
      if (action === 'dismiss') {
        graphEngine?.removeEdge?.(srcNodeId, tgtNodeId, 'same_domain')
        graphEngine?.removeEdge?.(srcNodeId, tgtNodeId, 'same_method')
        graphEngine?.removeEdge?.(srcNodeId, tgtNodeId, 'bib_coupling')
      }
      if (action === 'accept' && res?.edge) {
        graphEngine?.upsertEdge?.(res.edge)
      }
      updateCanvasStatsChip()
      syncGraphChatContext()
      if (selectedNodeId && graphEngine) {
        const cur = graphEngine.getNodeData(selectedNodeId)
        if (cur) {
          const { neighbors, edges } = graphEngine.getNeighborsAndEdges(selectedNodeId)
          suppressHistoryPush = true
          showGraphDetailPanel(cur, neighbors, edges)
          suppressHistoryPush = false
        }
      } else if (action === 'accept' && res?.edge && graphEngine) {
        const srcNode = graphEngine.getNodeData(res.edge.source)
        const tgtNode = graphEngine.getNodeData(res.edge.target)
        if (srcNode && tgtNode) showGraphEdgeDetailPanel(res.edge, srcNode, tgtNode)
      } else {
        selectedEdge = null
        const detailsTarget = getDetailsContainer()
        if (detailsTarget) detailsTarget.innerHTML = renderGraphDetailEmptyState(lastGraphData)
      }
      showToast(
        action === 'accept'
          ? t('common:researchGraph.suggestion.accepted')
          : t('common:researchGraph.suggestion.dismissed'),
        action === 'accept' ? 'success' : 'info',
      )
      return res
    } catch (err) {
      console.error('[ResearchGraph] Failed to respond to suggestion:', err)
      showToast(t('common:researchGraph.suggestion.error'), 'error')
      return null
    }
  }

  async function handleGraphResync(docId = null) {
    if (!resyncLibraryGraph || resyncingGraph) return
    resyncingGraph = true
    try {
      const res = await resyncLibraryGraph(docId)
      if (docId) {
        showToast(t('common:researchGraph.sync.paperResynced'), 'success')
        const focusAfter = `paper:${docId}`
        await render({ fresh: true })
        focusNodeById(focusAfter, { recordHistory: false })
      } else {
        const count = Array.isArray(res?.queued) ? res.queued.length : 0
        showToast(t('common:researchGraph.sync.allQueued', { count }), 'info')
        await render({ fresh: true })
      }
    } catch (err) {
      console.error('[ResearchGraph] Resync failed:', err)
      showToast(t('common:researchGraph.sync.resyncError'), 'error')
    } finally {
      resyncingGraph = false
    }
  }

  function formatCitationRelationLabel(rel) {
    if (rel === 'extends') return getUserLinkRelationLabel('extends')
    if (rel === 'contrasts') return getUserLinkRelationLabel('contrasts')
    if (rel === 'baseline') return getUserLinkRelationLabel('baseline')
    return t('common:researchGraph.citationRel.background')
  }

  function formatCitationMatchMethod(method) {
    if (method === 'doi') return 'DOI'
    if (method === 'arxiv') return 'arXiv'
    if (method === 'title') return t('common:researchGraph.citationRel.matchTitle')
    return ''
  }

  function updateCanvasBanner() {
    const banner = $('rg-canvas-banner')
    if (!banner) return

    if (connectMode) {
      banner.innerHTML = `
        ${icon('link2', 13)}
        <span class="rg-canvas-banner-text">${escapeHtml(t('common:researchGraph.userLink.connectBanner'))}</span>
        <button type="button" id="rg-banner-cancel-connect" class="rg-canvas-banner-btn">${escapeHtml(t('common:researchGraph.path.cancel'))}</button>
      `
      banner.classList.remove('hidden')
      $('rg-banner-cancel-connect')?.addEventListener('click', () => setConnectMode(false))
      return
    }

    if (pathFinderMode) {
      const text = pathStartNode
        ? t('common:researchGraph.path.pickEnd', { label: truncateForList(pathStartNode.label || '', 26) })
        : t('common:researchGraph.path.pickStart')
      banner.innerHTML = `
        ${icon('gitBranch', 13)}
        <span class="rg-canvas-banner-text">${escapeHtml(text)}</span>
        <button type="button" id="rg-banner-cancel-path" class="rg-canvas-banner-btn">${escapeHtml(t('common:researchGraph.path.cancel'))}</button>
      `
      banner.classList.remove('hidden')
      $('rg-banner-cancel-path')?.addEventListener('click', () => setPathFinderMode(false))
      return
    }

    if (perspectiveSubgraph && perspectiveSubgraph.nodeIds?.size > 0) {
      const qLabel = truncateForList(perspectiveSubgraph.query || '', 22)
      banner.innerHTML = `
        ${icon('filter', 13)}
        <span class="rg-canvas-banner-text">${escapeHtml(t('common:researchGraph.perspective.banner', { query: qLabel, count: perspectiveSubgraph.nodeIds.size }))}</span>
        <button type="button" id="rg-banner-exit-perspective" class="rg-canvas-banner-btn">${escapeHtml(t('common:researchGraph.local.exit'))}</button>
      `
      banner.classList.remove('hidden')
      $('rg-banner-exit-perspective')?.addEventListener('click', () => setPerspectiveSubgraph(null))
      return
    }

    if (localGraphActive && selectedNodeId && graphEngine) {
      const node = graphEngine.getNodeData(selectedNodeId)
      const label = truncateForList(node?.label || '', 22)
      banner.innerHTML = `
        ${icon('target', 13)}
        <span class="rg-canvas-banner-text">${escapeHtml(t('common:researchGraph.local.banner', { label, depth: localGraphDepth }))}</span>
        <div class="rg-local-depth-pills" role="group">
          ${[1, 2, 3].map(d => `<button type="button" class="rg-local-depth-btn${localGraphDepth === d ? ' is-active' : ''}" data-rg-local-depth="${d}">${escapeHtml(t('common:researchGraph.local.depth', { depth: d }))}</button>`).join('')}
        </div>
        <button type="button" id="rg-banner-exit-local" class="rg-canvas-banner-btn">${escapeHtml(t('common:researchGraph.local.exit'))}</button>
      `
      banner.classList.remove('hidden')
      banner.querySelectorAll('[data-rg-local-depth]').forEach(btn => {
        btn.addEventListener('click', () => {
          localGraphDepth = Number(btn.dataset.rgLocalDepth) || 1
          graphEngine?.setLocalGraph({ active: true, centerId: selectedNodeId, depth: localGraphDepth })
          updateCanvasBanner()
          updateCanvasStatsChip()
          syncInspectorLocalControls()
        })
      })
      $('rg-banner-exit-local')?.addEventListener('click', () => {
        localGraphActive = false
        graphEngine?.setLocalGraph({ active: false, centerId: null })
        updateCanvasBanner()
        updateCanvasStatsChip()
        syncInspectorLocalControls()
      })
      return
    }

    banner.classList.add('hidden')
    banner.innerHTML = ''
  }

  function syncInspectorLocalControls() {
    const localBtn = $('rg-local-graph-btn')
    if (localBtn) {
      localBtn.setAttribute('aria-pressed', String(localGraphActive))
      localBtn.classList.toggle('is-active', localGraphActive)
    }
    libraryGraphDetailPanel?.querySelectorAll('[data-rg-inspector-depth]').forEach(btn => {
      btn.setAttribute('aria-pressed', String(localGraphActive && Number(btn.dataset.rgInspectorDepth) === localGraphDepth))
    })
  }

  function renderHoverPreview(nodeData) {
    const card = $('rg-hover-preview')
    const statsChip = $('rg-canvas-stats')
    if (!card) return
    if (!nodeData) {
      card.classList.add('hidden')
      card.innerHTML = ''
      if (statsChip) statsChip.classList.remove('hidden')
      return
    }
    if (statsChip) statsChip.classList.add('hidden')

    const meta = getGraphNodeTypeMeta(nodeData.type)
    if (nodeData.type === 'paper') {
      const folderPill = nodeData.folder_name
        ? `<span class="rg-preview-pill"><span class="rg-group-dot" style="background:${escapeHtml(nodeData.folder_color || 'var(--control-accent)')}"></span>${escapeHtml(nodeData.folder_name)}</span>`
        : ''
      const yearPill = nodeData.year ? `<span class="rg-preview-meta-txt">${escapeHtml(nodeData.year)}</span>` : ''
      const statusText = nodeData.isFavorite
        ? t('common:researchGraph.legend.statusFavorite')
        : nodeData.isRead
          ? t('common:researchGraph.legend.statusRead')
          : Number(nodeData.reading_seconds || 0) > 0 || Number(nodeData.pages_read || 0) > 0
            ? t('common:researchGraph.groups.statusReading')
            : t('common:researchGraph.legend.statusUnread')
      const prereqBadge = nodeData.isUnreadPrerequisite
        ? `<span class="rg-preview-prereq-pill">${escapeHtml(t('common:researchGraph.preview.unreadPrereq'))}</span>`
        : ''
      const mins = Math.round(Number(nodeData.reading_seconds || 0) / 60)
      const statChips = []
      if (mins > 0) statChips.push(`<span>${icon('clock', 11)}${escapeHtml(t('common:researchGraph.preview.readingTime', { mins }))}</span>`)
      if (nodeData.total_pages > 0 && nodeData.pages_read > 0) {
        statChips.push(`<span>${icon('bookOpen', 11)}${escapeHtml(t('common:researchGraph.preview.pagesProgress', { read: Math.min(nodeData.pages_read, nodeData.total_pages), total: nodeData.total_pages }))}</span>`)
      }
      if (Number(nodeData.memo_count || 0) > 0) statChips.push(`<span>${icon('edit3', 11)}${nodeData.memo_count}</span>`)
      if (Number(nodeData.highlight_count || 0) > 0) statChips.push(`<span>${icon('highlighter', 11)}${nodeData.highlight_count}</span>`)
      if (Number(nodeData.question_count || 0) > 0) statChips.push(`<span>${icon('messageCircle', 11)}${nodeData.question_count}</span>`)
      const latestMemo = Array.isArray(nodeData.recent_memos) && nodeData.recent_memos.length > 0 ? nodeData.recent_memos[0] : null

      card.innerHTML = `
        <div class="rg-preview-head">
          ${folderPill}
          <span class="rg-preview-status">${escapeHtml(statusText)}</span>
          ${yearPill}
          ${prereqBadge}
        </div>
        <div class="rg-preview-title">${escapeHtml(nodeData.label || '')}</div>
        ${nodeData.summary ? `<div class="rg-preview-summary">${formatTranslationHtml(nodeData.summary)}</div>` : ''}
        ${latestMemo ? `<div class="rg-preview-memo">${icon('edit3', 11)}<span>${formatTranslationHtml(latestMemo.content)}</span></div>` : ''}
        ${statChips.length ? `<div class="rg-preview-stats">${statChips.join('')}</div>` : ''}
      `
    } else if (nodeData.type === 'concept' || nodeData.type === 'tag') {
      const neighbors = graphEngine?.getNeighborsAndEdges(nodeData.id)?.neighbors || []
      const paperCount = neighbors.filter(n => n.type === 'paper').length
      card.innerHTML = `
        <div class="rg-preview-head">
          <span class="rg-preview-pill">${nodeShapeSvg(meta.shape, meta.color, 10)}${escapeHtml(meta.label)}</span>
          ${nodeData.question_count ? `<span class="rg-preview-meta-txt">${icon('messageCircle', 11)} ${nodeData.question_count}</span>` : ''}
        </div>
        <div class="rg-preview-title">${escapeHtml(nodeData.label || '')}</div>
        ${paperCount >= COMPARE_MIN_DOCS ? `<p class="rg-preview-hint">${escapeHtml(t('common:researchGraph.preview.clickClusterHint', { count: paperCount }))}</p>` : ''}
      `
    } else if (nodeData.type === 'note') {
      card.innerHTML = `
        <div class="rg-preview-head">
          <span class="rg-preview-pill">${nodeShapeSvg(meta.shape, meta.color, 10)}${escapeHtml(meta.label)}</span>
          ${nodeData.page != null ? `<span class="rg-preview-meta-txt">${escapeHtml(t('common:researchGraph.note.pageLabel', { page: nodeData.page }))}</span>` : ''}
        </div>
        <div class="rg-preview-summary">${formatTranslationHtml(nodeData.content || nodeData.label || '')}</div>
      `
    } else {
      card.innerHTML = `
        <div class="rg-preview-head">
          <span class="rg-preview-pill">${nodeShapeSvg(meta.shape, meta.color, 10)}${escapeHtml(meta.label)}</span>
        </div>
        <div class="rg-preview-title">${escapeHtml(nodeData.label || '')}</div>
        ${nodeData.caption || nodeData.reason ? `<div class="rg-preview-summary">${formatTranslationHtml(nodeData.caption || nodeData.reason || '')}</div>` : ''}
      `
    }
    card.classList.remove('hidden')
  }

  function updateMultiSelectionBar() {
    const bar = $('rg-selection-bar')
    if (!bar) return
    const count = multiSelectedPapers.length
    if (count < 2) {
      bar.classList.add('hidden')
      bar.innerHTML = ''
      return
    }
    const canCompare = count >= COMPARE_MIN_DOCS && count <= COMPARE_MAX_DOCS
    bar.innerHTML = `
      <span class="rg-selection-count">${escapeHtml(t('common:researchGraph.selection.count', { count }))}</span>
      ${!canCompare ? `<span class="rg-detail-empty">${escapeHtml(t('common:researchGraph.selection.hint'))}</span>` : ''}
      <button type="button" id="rg-multi-compare-btn" class="rg-selection-compare-btn"${canCompare ? '' : ' disabled'}>${icon('compare', 13)}<span>${escapeHtml(t('common:researchGraph.actions.comparePapers', { count: Math.min(count, COMPARE_MAX_DOCS) }))}</span></button>
      ${count === 2 ? `<button type="button" id="rg-multi-link-btn" class="rg-selection-link-btn">${icon('link2', 13)}<span>${escapeHtml(t('common:researchGraph.userLink.connectTwo'))}</span></button>` : ''}
      <button type="button" id="rg-multi-clear-btn" class="rg-selection-clear-btn">${escapeHtml(t('common:researchGraph.selection.clear'))}</button>
    `
    bar.classList.remove('hidden')
    $('rg-multi-compare-btn')?.addEventListener('click', () => {
      launchCompareByDocIds(multiSelectedPapers.map(p => p.doc_id))
    })
    $('rg-multi-link-btn')?.addEventListener('click', () => {
      if (multiSelectedPapers.length === 2) {
        openPaperLinkModal({
          sourceDocId: multiSelectedPapers[0].doc_id,
          targetDocId: multiSelectedPapers[1].doc_id,
        })
      }
    })
    $('rg-multi-clear-btn')?.addEventListener('click', () => {
      graphEngine?.clearMultiSelection?.()
      multiSelectedPapers = []
      updateMultiSelectionBar()
    })
  }

  // ── Inline User Paper Link Modal ──────────────────────────────────────────
  function closePaperLinkModal() {
    pendingLinkModalState = null
    const modal = $('rg-link-modal')
    if (modal) {
      modal.classList.add('hidden')
      modal.innerHTML = ''
    }
  }

  function openPaperLinkModal({ sourceDocId, targetDocId = '', relation = 'related', note = '', isEdit = false } = {}) {
    const modal = $('rg-link-modal')
    if (!modal || !lastGraphData) return
    const papers = (lastGraphData.nodes || []).filter(n => n.type === 'paper')
    const sourcePaper = papers.find(p => p.doc_id === sourceDocId)
    if (!sourcePaper) return
    const candidateTargets = papers.filter(p => p.doc_id !== sourceDocId)
    if (candidateTargets.length === 0) return

    const chosenTarget = targetDocId || candidateTargets[0].doc_id
    pendingLinkModalState = { sourceDocId, targetDocId: chosenTarget, relation, note, isEdit }

    const targetSelectHtml = targetDocId && isEdit
      ? `<div class="rg-link-endpoint-pill">${escapeHtml(papers.find(p => p.doc_id === targetDocId)?.label || targetDocId)}</div>`
      : `
        <select id="rg-link-target-select" class="rg-filter-select rg-link-select">
          ${candidateTargets.map(p => `<option value="${escapeHtml(p.doc_id)}"${p.doc_id === chosenTarget ? ' selected' : ''}>${escapeHtml(truncateForList(p.label || p.doc_id, 52))}</option>`).join('')}
        </select>
      `

    modal.innerHTML = `
      <div class="rg-link-modal-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(t('common:researchGraph.userLink.modalTitle'))}">
        <div class="rg-link-modal-head">
          <h4>${icon('link2', 14)}<span>${escapeHtml(t('common:researchGraph.userLink.modalTitle'))}</span></h4>
          <button type="button" id="rg-link-modal-close" class="rg-icon-mini-btn" aria-label="${escapeHtml(t('common:researchGraph.path.cancel'))}">${icon('x', 14)}</button>
        </div>
        <div class="rg-link-modal-body">
          <div class="rg-link-field">
            <label class="rg-link-label">${escapeHtml(t('common:researchGraph.edge.from'))}</label>
            <div class="rg-link-endpoint-pill">${escapeHtml(truncateForList(sourcePaper.label || sourceDocId, 52))}</div>
          </div>
          <div class="rg-link-field">
            <label class="rg-link-label" for="rg-link-target-select">${escapeHtml(t('common:researchGraph.userLink.targetLabel'))}</label>
            ${targetSelectHtml}
          </div>
          <div class="rg-link-field">
            <label class="rg-link-label">${escapeHtml(t('common:researchGraph.userLink.relationLabel'))}</label>
            <div class="rg-link-relation-pills" role="radiogroup">
              ${USER_LINK_RELATIONS.map(rel => `
                <button type="button" class="rg-link-rel-btn${rel === relation ? ' is-active' : ''}" data-rg-link-rel="${rel}" aria-pressed="${rel === relation}">
                  ${escapeHtml(getUserLinkRelationLabel(rel))}
                </button>
              `).join('')}
            </div>
          </div>
          <div class="rg-link-field">
            <label class="rg-link-label" for="rg-link-note-input">${escapeHtml(t('common:researchGraph.userLink.noteLabel'))}</label>
            <textarea id="rg-link-note-input" class="rg-link-note-input" rows="2" maxlength="500" placeholder="${escapeHtml(t('common:researchGraph.userLink.notePlaceholder'))}">${escapeHtml(note || '')}</textarea>
          </div>
        </div>
        <div class="rg-link-modal-foot">
          <button type="button" id="rg-link-cancel-btn" class="rg-tool-btn">${escapeHtml(t('common:researchGraph.path.cancel'))}</button>
          <button type="button" id="rg-link-save-btn" class="rg-detail-primary-btn">${icon('link2', 13)}<span>${escapeHtml(t('common:researchGraph.userLink.save'))}</span></button>
        </div>
      </div>
    `
    modal.classList.remove('hidden')

    modal.querySelectorAll('[data-rg-link-rel]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!pendingLinkModalState) return
        pendingLinkModalState.relation = btn.dataset.rgLinkRel || 'related'
        modal.querySelectorAll('[data-rg-link-rel]').forEach(b => {
          const active = b.dataset.rgLinkRel === pendingLinkModalState.relation
          b.classList.toggle('is-active', active)
          b.setAttribute('aria-pressed', String(active))
        })
      })
    })
    $('rg-link-target-select')?.addEventListener('change', (e) => {
      if (pendingLinkModalState) pendingLinkModalState.targetDocId = e.target.value
    })
    $('rg-link-modal-close')?.addEventListener('click', closePaperLinkModal)
    $('rg-link-cancel-btn')?.addEventListener('click', closePaperLinkModal)
    $('rg-link-save-btn')?.addEventListener('click', async () => {
      if (!pendingLinkModalState) return
      const saveBtn = $('rg-link-save-btn')
      const targetVal = $('rg-link-target-select')?.value || pendingLinkModalState.targetDocId
      const noteVal = $('rg-link-note-input')?.value?.trim() || ''
      const relVal = pendingLinkModalState.relation || 'related'
      const srcVal = pendingLinkModalState.sourceDocId
      if (saveBtn) saveBtn.disabled = true
      try {
        const res = await upsertLibraryGraphLink({
          sourceDocId: srcVal,
          targetDocId: targetVal,
          relation: relVal,
          note: noteVal,
        })
        const edge = res.edge
        if (lastGraphData) {
          lastGraphData.edges = (lastGraphData.edges || []).filter(
            e => !(e.source === edge.source && e.target === edge.target && e.type === 'user_link'),
          )
          lastGraphData.edges.push(edge)
          lastGraphSignature = computeGraphDataSignature(lastGraphData)
        }
        graphEngine?.upsertEdge(edge)
        updateCanvasStatsChip()
        if (connectMode) setConnectMode(false)
        closePaperLinkModal()
        showToast(t('common:researchGraph.userLink.saved'), 'success')
        syncGraphChatContext()
        const srcNode = graphEngine?.getNodeData(edge.source)
        const tgtNode = graphEngine?.getNodeData(edge.target)
        if (srcNode && tgtNode) showGraphEdgeDetailPanel(edge, srcNode, tgtNode)
      } catch (err) {
        console.error('[ResearchGraph] Failed to save user link:', err)
        showToast(t('common:researchGraph.userLink.saveError'), 'error')
      } finally {
        if (saveBtn) saveBtn.disabled = false
      }
    })
    $('rg-link-note-input')?.focus()
  }

  // ── Obsidian Settings Popover (Groups, Filters, Forces, Display & Tools) ──
  function getClusterDocIdsForGroup(group) {
    if (!lastGraphData || !group) return []
    const papers = (lastGraphData.nodes || []).filter(n => n.type === 'paper')
    return papers
      .filter(p => {
        if (group.filterType === 'folder') {
          return group.filterValue === '__none__' ? !p.folder_id : p.folder_id === group.filterValue
        }
        if (group.filterType === 'domain') {
          return group.filterValue === '__none__' ? !p.paperDomain : p.paperDomain === group.filterValue
        }
        if (group.filterType === 'method') {
          return group.filterValue === '__none__' ? !p.paperMethod : p.paperMethod === group.filterValue
        }
        if (group.filterType === 'topic') {
          return group.filterValue === '__none__' ? !p.primaryTopic : p.primaryTopic === group.filterValue
        }
        if (group.filterType === 'status') {
          if (group.filterValue === 'favorite') return p.isFavorite
          if (group.filterValue === 'read') return p.isRead && !p.isFavorite
          if (group.filterValue === 'reading') {
            return !p.isRead && !p.isFavorite && (Number(p.reading_seconds || 0) > 0 || Number(p.pages_read || 0) > 0 || Number(p.memo_count || 0) > 0)
          }
          return !p.isRead && !p.isFavorite && Number(p.reading_seconds || 0) === 0 && Number(p.pages_read || 0) === 0 && Number(p.memo_count || 0) === 0
        }
        return false
      })
      .map(p => p.doc_id)
      .filter(Boolean)
  }

  function applyTagAndFolderFilters() {
    if (!graphEngine || graphEngine.destroyed()) return
    const allowedTagIds = computeTagFilteredSubgraphIds(lastGraphData, tagFilter)
    graphEngine.setFolderFilter(folderFilter)
    graphEngine.setTagFilter(tagFilter, allowedTagIds)
    graphEngine.setUnreadOnly(unreadOnly)
    updateCanvasStatsChip()
  }

  function renderSettingsPopover() {
    const pop = $('rg-settings-popover')
    if (!pop || !lastGraphData) return
    const summary = computeGraphSummary(lastGraphData)
    const groups = graphEngine?.getColorGroups?.() || []
    const folders = lastGraphData.folders || []
    const tagGroups = extractStructuredTagGroups(lastGraphData.nodes || [])
    const roleOrder = ['primary_topic', 'domain', 'method', 'legacy']
    const tagOptionsHtml = roleOrder
      .filter(role => tagGroups[role].length > 0)
      .map(role => `
        <optgroup label="${escapeHtml(getGraphTagRoleLabel(role))}">
          ${tagGroups[role].map(name => {
            const val = `${role}::${name}`
            return `<option value="${escapeHtml(val)}"${tagFilter === val ? ' selected' : ''}>${escapeHtml(name)}</option>`
          }).join('')}
        </optgroup>
      `)
      .join('')
    const hasCachedRecs = Array.isArray(cachedRecommendations) && cachedRecommendations.length > 0

    pop.innerHTML = `
      <div class="rg-pop-header">
        <span class="rg-pop-title">${icon('settings', 13)}<span>${escapeHtml(t('common:researchGraph.settings.title'))}</span></span>
        <button type="button" id="rg-settings-close-btn" class="rg-icon-mini-btn" aria-label="${escapeHtml(t('common:researchGraph.inspector.close'))}">${icon('x', 14)}</button>
      </div>
      <div class="rg-pop-scroll">
        <details class="rg-pop-section" open>
          <summary class="rg-pop-summary">${escapeHtml(t('common:researchGraph.groups.title'))}</summary>
          <div class="rg-pop-body">
            <div class="rg-segmented-mini" role="group">
              ${COLOR_BY_MODES.map(mode => `
                <button type="button" class="rg-seg-btn${colorBy === mode ? ' is-active' : ''}" data-rg-color-by="${mode}" aria-pressed="${colorBy === mode}">
                  ${escapeHtml(RG_COLOR_BY_LABELS[mode]())}
                </button>
              `).join('')}
            </div>
            <ul class="rg-group-list">
              ${groups.slice(0, 10).map((g, idx) => {
                const docIds = getClusterDocIdsForGroup(g)
                const canCompare = docIds.length >= COMPARE_MIN_DOCS
                const label = formatGroupDisplayName(g)
                const isActiveGroup =
                  (g.filterType === 'folder' && folderFilter === g.filterValue) ||
                  (g.filterType === 'domain' && g.filterValue !== '__none__' && tagFilter === `domain::${g.filterValue}`) ||
                  (g.filterType === 'method' && g.filterValue !== '__none__' && tagFilter === `method::${g.filterValue}`) ||
                  (g.filterType === 'topic' && g.filterValue !== '__none__' && tagFilter === `primary_topic::${g.filterValue}`) ||
                  (g.filterType === 'status' && g.filterValue === 'unread' && unreadOnly)
                return `
                  <li class="rg-group-item${isActiveGroup ? ' is-active' : ''}">
                    <button type="button" class="rg-group-filter-btn" data-rg-group-idx="${idx}" title="${escapeHtml(t('common:researchGraph.groups.filterCluster'))}">
                      <span class="rg-group-dot" style="background:${escapeHtml(g.color)}"></span>
                      <span class="rg-group-name">${escapeHtml(label)}</span>
                      <span class="rg-group-count">${g.count}</span>
                    </button>
                    ${canCompare ? `<button type="button" class="rg-group-compare-btn" data-rg-group-compare="${idx}" title="${escapeHtml(t('common:researchGraph.actions.comparePapers', { count: Math.min(docIds.length, COMPARE_MAX_DOCS) }))}">${icon('compare', 11)}<span>${escapeHtml(t('common:researchGraph.groups.compareCluster'))}</span></button>` : ''}
                  </li>
                `
              }).join('')}
            </ul>
          </div>
        </details>

        <details class="rg-pop-section" open>
          <summary class="rg-pop-summary">${escapeHtml(t('common:researchGraph.settings.forces'))}</summary>
          <div class="rg-pop-body">
            <label class="rg-slider-row">
              <span>${escapeHtml(t('common:researchGraph.settings.centerForce'))}</span>
              <input type="range" id="rg-slider-center" min="0" max="1" step="0.02" value="${physicsConfig.centerForce}">
            </label>
            <label class="rg-slider-row">
              <span>${escapeHtml(t('common:researchGraph.settings.repelForce'))}</span>
              <input type="range" id="rg-slider-repel" min="0.2" max="1.6" step="0.04" value="${physicsConfig.repelForce}">
            </label>
            <label class="rg-slider-row">
              <span>${escapeHtml(t('common:researchGraph.settings.linkForce'))}</span>
              <input type="range" id="rg-slider-link-force" min="0.08" max="1" step="0.02" value="${physicsConfig.linkForce}">
            </label>
            <label class="rg-slider-row">
              <span>${escapeHtml(t('common:researchGraph.settings.linkDistance'))}</span>
              <input type="range" id="rg-slider-link-dist" min="90" max="280" step="6" value="${physicsConfig.linkDistance}">
            </label>
            <div class="rg-pop-btn-row">
              <button type="button" id="rg-reheat-btn" class="rg-pop-action-btn">${icon('refreshCw', 12)}<span>${escapeHtml(t('common:researchGraph.zoom.relayout'))}</span></button>
              <button type="button" id="rg-reset-forces-btn" class="rg-pop-action-btn">${escapeHtml(t('common:researchGraph.settings.resetForces'))}</button>
            </div>
          </div>
        </details>

        <details class="rg-pop-section">
          <summary class="rg-pop-summary">${escapeHtml(t('common:researchGraph.settings.filters'))}</summary>
          <div class="rg-pop-body">
            ${folders.length > 0 ? `
              <select id="rg-filter-folder" class="rg-filter-select rg-pop-select">
                <option value="all"${folderFilter === 'all' ? ' selected' : ''}>${escapeHtml(t('common:researchGraph.settings.allFolders'))}</option>
                ${folders.map(f => `<option value="${escapeHtml(f.id)}"${folderFilter === f.id ? ' selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
                <option value="__none__"${folderFilter === '__none__' ? ' selected' : ''}>${escapeHtml(t('common:researchGraph.groups.unfiled'))}</option>
              </select>
            ` : ''}
            <select id="rg-filter-tag" class="rg-filter-select rg-pop-select" aria-label="${escapeHtml(t('common:researchGraph.filter.tagAriaLabel'))}">
              <option value="all"${tagFilter === 'all' ? ' selected' : ''}>${escapeHtml(t('common:researchGraph.filter.allTags'))}</option>
              ${tagOptionsHtml}
            </select>
            <label class="rg-toggle-row toggle-switch">
              <input type="checkbox" id="rg-toggle-hide-leaves"${hideLeafNodes ? ' checked' : ''}>
              <span class="toggle-switch-track"><span class="toggle-switch-thumb"></span></span>
              <span class="toggle-switch-label">${escapeHtml(t('common:researchGraph.settings.hideLeafNodes'))}</span>
            </label>
            <label class="rg-toggle-row toggle-switch">
              <input type="checkbox" id="rg-toggle-unread-only"${unreadOnly ? ' checked' : ''}>
              <span class="toggle-switch-track"><span class="toggle-switch-thumb"></span></span>
              <span class="toggle-switch-label">${escapeHtml(t('common:researchGraph.settings.unreadOnly'))}</span>
            </label>
            <div class="rg-pop-subhead">${escapeHtml(t('common:researchGraph.legend.nodeTypes'))}</div>
            <div class="rg-chip-grid">
              ${NODE_TYPE_ORDER.map(type => {
                const meta = getGraphNodeTypeMeta(type)
                const on = nodeVisibility[type] !== false
                return `
                  <button type="button" class="rg-layer-chip${on ? ' is-active' : ''}" data-rg-node-layer="${type}" aria-pressed="${on}">
                    <span class="rg-shape-wrap">${nodeShapeSvg(meta.shape, meta.color, 10)}</span>
                    <span>${escapeHtml(meta.label)}</span>
                    <span class="rg-chip-num">${summary.nodeCounts[type] || 0}</span>
                  </button>
                `
              }).join('')}
            </div>
            <div class="rg-pop-subhead">${escapeHtml(t('common:researchGraph.legend.edgeTypes'))}</div>
            <div class="rg-chip-grid">
              ${EDGE_TYPE_ORDER.filter(type => type !== 'category' || (summary.edgeCounts[type] || 0) > 0).map(type => {
                const spec = EDGE_TYPE_SPECS[type]
                const color = `var(${spec.colorVar}, ${spec.fallback})`
                const on = edgeVisibility[type] !== false
                return `
                  <button type="button" class="rg-layer-chip${on ? ' is-active' : ''}" data-rg-edge-layer="${type}" aria-pressed="${on}">
                    ${edgeSampleSvg(spec, color)}
                    <span>${escapeHtml(getGraphEdgeTypeLabel(type))}</span>
                    <span class="rg-chip-num">${summary.edgeCounts[type] || 0}</span>
                  </button>
                `
              }).join('')}
            </div>
            <button type="button" id="rg-filter-reset-btn" class="rg-pop-action-btn rg-pop-full-btn">${icon('x', 12)}<span>${escapeHtml(t('common:researchGraph.filter.resetAll'))}</span></button>
          </div>
        </details>

        <details class="rg-pop-section">
          <summary class="rg-pop-summary">${escapeHtml(t('common:researchGraph.settings.display'))}</summary>
          <div class="rg-pop-body">
            <label class="rg-slider-row">
              <span>${escapeHtml(t('common:researchGraph.settings.nodeScale'))}</span>
              <input type="range" id="rg-slider-node-scale" min="0.65" max="1.55" step="0.05" value="${physicsConfig.nodeScale}">
            </label>
            <label class="rg-slider-row">
              <span>${escapeHtml(t('common:researchGraph.settings.textFade'))}</span>
              <input type="range" id="rg-slider-text-fade" min="0.15" max="1.25" step="0.05" value="${physicsConfig.textFadeThreshold}">
            </label>
            <label class="rg-toggle-row toggle-switch">
              <input type="checkbox" id="rg-toggle-arrows"${physicsConfig.showArrows ? ' checked' : ''}>
              <span class="toggle-switch-track"><span class="toggle-switch-thumb"></span></span>
              <span class="toggle-switch-label">${escapeHtml(t('common:researchGraph.settings.showArrows'))}</span>
            </label>
            <div class="rg-pop-tools-grid">
              <button type="button" id="rg-path-finder-btn" class="rg-pop-action-btn${pathFinderMode ? ' is-active' : ''}" aria-pressed="${pathFinderMode}">${icon('gitBranch', 12)}<span>${escapeHtml(t('common:researchGraph.tools.pathFinder'))}</span></button>
              <button type="button" id="rg-gaps-btn" class="rg-pop-action-btn${gapsOverlayActive ? ' is-active' : ''}" aria-pressed="${gapsOverlayActive}">${icon('alertTriangle', 12)}<span>${escapeHtml(t('common:researchGraph.tools.gaps'))}</span></button>
              ${hasCachedRecs
                ? `<button type="button" id="rg-ghost-recs-btn" class="rg-pop-action-btn${ghostRecsVisible ? ' is-active' : ''}" aria-pressed="${ghostRecsVisible}">${icon('sparkles', 12)}<span>${escapeHtml(t('common:researchGraph.tools.ghostRecs'))}</span></button>`
                : `<button type="button" id="rg-fetch-recs-btn" class="rg-pop-action-btn">${icon('sparkles', 12)}<span>${escapeHtml(t('common:researchGraph.nodeType.recommendation'))}</span></button>`}
              <button type="button" id="rg-refresh-btn" class="rg-pop-action-btn">${icon('refreshCw', 12)}<span>${escapeHtml(t('common:researchGraph.overview.refresh'))}</span></button>
            </div>
            <button type="button" id="rg-resync-all-btn" class="rg-pop-action-btn rg-pop-full-btn">${icon('sparkles', 12)}<span>${escapeHtml(t('common:researchGraph.sync.resyncAll'))}</span></button>
            <div class="rg-pop-meta-line">
              ${lastGraphData?.sync_status ? `<span>${escapeHtml(t('common:researchGraph.sync.progress', { synced: lastGraphData.sync_status.synced_papers, total: lastGraphData.sync_status.total_papers }))}</span> · ` : ''}
              <span>${escapeHtml(t('common:researchGraph.overview.updated'))}: ${escapeHtml(formatGraphLoadedRelativeTime(graphLoadedAt))}</span>
            </div>
          </div>
        </details>
      </div>
    `

    $('rg-settings-close-btn')?.addEventListener('click', () => setSettingsOpen(false, { restoreFocus: true }))

    pop.querySelectorAll('[data-rg-color-by]').forEach(btn => {
      btn.addEventListener('click', () => {
        colorByUserChosen = true
        colorBy = btn.dataset.rgColorBy || 'folder'
        graphEngine?.setColorBy(colorBy)
        renderSettingsPopover()
      })
    })

    pop.querySelectorAll('[data-rg-group-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = groups[Number(btn.dataset.rgGroupIdx)]
        if (!g) return
        if (g.filterType === 'folder') {
          folderFilter = folderFilter === g.filterValue ? 'all' : g.filterValue
          applyTagAndFolderFilters()
          renderSettingsPopover()
        } else if (g.filterType === 'domain' && g.filterValue !== '__none__') {
          const val = `domain::${g.filterValue}`
          tagFilter = tagFilter === val ? 'all' : val
          applyTagAndFolderFilters()
          renderSettingsPopover()
        } else if (g.filterType === 'method' && g.filterValue !== '__none__') {
          const val = `method::${g.filterValue}`
          tagFilter = tagFilter === val ? 'all' : val
          applyTagAndFolderFilters()
          renderSettingsPopover()
        } else if (g.filterType === 'topic' && g.filterValue !== '__none__') {
          const val = `primary_topic::${g.filterValue}`
          tagFilter = tagFilter === val ? 'all' : val
          applyTagAndFolderFilters()
          renderSettingsPopover()
        } else if (g.filterType === 'status') {
          unreadOnly = g.filterValue === 'unread' ? !unreadOnly : false
          applyTagAndFolderFilters()
          renderSettingsPopover()
        }
      })
    })

    pop.querySelectorAll('[data-rg-group-compare]').forEach(btn => {
      btn.addEventListener('click', () => {
        const g = groups[Number(btn.dataset.rgGroupCompare)]
        const docIds = getClusterDocIdsForGroup(g)
        if (docIds.length >= COMPARE_MIN_DOCS) {
          setSettingsOpen(false)
          launchCompareByDocIds(docIds)
        }
      })
    })

    const bindSlider = (id, key) => {
      const el = $(id)
      if (!el) return
      el.addEventListener('input', () => {
        const val = Number(el.value)
        physicsConfig = { ...physicsConfig, [key]: val }
        graphEngine?.setPhysicsConfig({ [key]: val })
      })
    }
    bindSlider('rg-slider-center', 'centerForce')
    bindSlider('rg-slider-repel', 'repelForce')
    bindSlider('rg-slider-link-force', 'linkForce')
    bindSlider('rg-slider-link-dist', 'linkDistance')
    bindSlider('rg-slider-node-scale', 'nodeScale')
    bindSlider('rg-slider-text-fade', 'textFadeThreshold')

    $('rg-toggle-arrows')?.addEventListener('change', (e) => {
      physicsConfig = { ...physicsConfig, showArrows: Boolean(e.target.checked) }
      graphEngine?.setPhysicsConfig({ showArrows: physicsConfig.showArrows })
    })
    $('rg-reheat-btn')?.addEventListener('click', () => graphEngine?.reheatLayout({ randomize: false }))
    $('rg-reset-forces-btn')?.addEventListener('click', () => {
      physicsConfig = { ...DEFAULT_PHYSICS_CONFIG }
      graphEngine?.setPhysicsConfig(physicsConfig)
      renderSettingsPopover()
    })

    $('rg-filter-folder')?.addEventListener('change', (e) => {
      folderFilter = e.target.value || 'all'
      applyTagAndFolderFilters()
    })
    $('rg-filter-tag')?.addEventListener('change', (e) => {
      tagFilter = e.target.value || 'all'
      applyTagAndFolderFilters()
    })
    $('rg-toggle-hide-leaves')?.addEventListener('change', (e) => {
      hideLeafNodes = Boolean(e.target.checked)
      graphEngine?.setHideLeafNodes(hideLeafNodes)
      updateCanvasStatsChip()
    })
    $('rg-toggle-unread-only')?.addEventListener('change', (e) => {
      unreadOnly = Boolean(e.target.checked)
      applyTagAndFolderFilters()
    })
    pop.querySelectorAll('[data-rg-node-layer]').forEach(btn => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.rgNodeLayer
        if (!type) return
        const nextVal = !(nodeVisibility[type] !== false)
        nodeVisibility = { ...nodeVisibility, [type]: nextVal }
        btn.setAttribute('aria-pressed', String(nextVal))
        btn.classList.toggle('is-active', nextVal)
        graphEngine?.setNodeLayerVisibility(nodeVisibility)
        updateCanvasStatsChip()
      })
    })
    pop.querySelectorAll('[data-rg-edge-layer]').forEach(btn => {
      btn.addEventListener('click', () => {
        const type = btn.dataset.rgEdgeLayer
        if (!type) return
        const nextVal = !(edgeVisibility[type] !== false)
        edgeVisibility = { ...edgeVisibility, [type]: nextVal }
        btn.setAttribute('aria-pressed', String(nextVal))
        btn.classList.toggle('is-active', nextVal)
        graphEngine?.setEdgeLayerVisibility(edgeVisibility)
        updateCanvasStatsChip()
      })
    })
    $('rg-filter-reset-btn')?.addEventListener('click', () => {
      const preset = getLensPreset(activeLens)
      nodeVisibility = { ...createDefaultNodeTypeVisibility(), ...preset.nodeTypes }
      edgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...preset.edgeTypes }
      hideLeafNodes = preset.hideLeafNodes
      unreadOnly = false
      folderFilter = 'all'
      tagFilter = 'all'
      localGraphActive = false
      graphEngine?.setLocalGraph({ active: false, centerId: null })
      graphEngine?.setNodeLayerVisibility(nodeVisibility)
      graphEngine?.setEdgeLayerVisibility(edgeVisibility)
      graphEngine?.setHideLeafNodes(hideLeafNodes)
      applyTagAndFolderFilters()
      updateCanvasBanner()
      renderSettingsPopover()
    })
    $('rg-path-finder-btn')?.addEventListener('click', () => {
      setSettingsOpen(false)
      setPathFinderMode(!pathFinderMode)
    })
    $('rg-gaps-btn')?.addEventListener('click', () => {
      setSettingsOpen(false)
      toggleKnowledgeGapsOverlay()
    })
    $('rg-ghost-recs-btn')?.addEventListener('click', () => {
      ghostRecsVisible = !ghostRecsVisible
      syncRecommendationGhostNodes()
      renderSettingsPopover()
    })
    $('rg-fetch-recs-btn')?.addEventListener('click', async () => {
      const btn = $('rg-fetch-recs-btn')
      if (btn) btn.disabled = true
      await runRecommendationsFetch({ force: false })
      if (Array.isArray(cachedRecommendations) && cachedRecommendations.length > 0) {
        ghostRecsVisible = true
        syncRecommendationGhostNodes()
      }
      renderSettingsPopover()
    })
    $('rg-refresh-btn')?.addEventListener('click', () => {
      setSettingsOpen(false)
      render({ fresh: true })
    })
    $('rg-resync-all-btn')?.addEventListener('click', () => {
      setSettingsOpen(false)
      handleGraphResync(null)
    })
  }

  function applyLens(lens) {
    activeLens = GRAPH_LENS_ORDER.includes(lens) ? lens : 'landscape'
    const preset = getLensPreset(activeLens)
    nodeVisibility = { ...createDefaultNodeTypeVisibility(), ...preset.nodeTypes }
    edgeVisibility = { ...createDefaultEdgeTypeVisibility(), ...preset.edgeTypes }
    hideLeafNodes = preset.hideLeafNodes
    document.querySelectorAll('[data-rg-lens]').forEach(btn => {
      const active = btn.dataset.rgLens === activeLens
      btn.classList.toggle('is-active', active)
      btn.setAttribute('aria-pressed', String(active))
    })
    graphEngine?.setLens(activeLens)
    updateCanvasStatsChip()
    if (settingsOpen) renderSettingsPopover()
  }

  // ── Recommendations ────────────────────────────────────────────────────────
  function syncRecommendationGhostNodes() {
    if (!graphEngine || graphEngine.destroyed()) return
    const onSelectedRemoved = () => {
      selectedNodeId = null
      localGraphActive = false
      updateCanvasBanner()
      setInspectorCollapsed(true)
    }
    if (ghostRecsVisible && Array.isArray(cachedRecommendations) && cachedRecommendations.length > 0 && lastGraphData) {
      const ghost = buildRecommendationGhostElements(cachedRecommendations, lastGraphData)
      graphEngine.setGhostRecommendations(ghost, { onSelectedRemoved })
    } else {
      graphEngine.setGhostRecommendations({ nodes: [], edges: [] }, { onSelectedRemoved })
    }
  }

  function renderRecItemsHtml(recommendations) {
    if (!recommendations || recommendations.length === 0) {
      return `<p class="rg-recommend-status">${escapeHtml(t('common:researchGraph.brief.noHubs'))}</p>`
    }
    return recommendations.map(r => `
      <div class="rg-recommend-item">
        <a href="${escapeHtml(r.url || '#')}" target="_blank" rel="noopener noreferrer" class="rg-recommend-item-title">${escapeHtml(r.title || '')}</a>
        ${r.reason ? `<div class="rg-recommend-item-reason">${escapeHtml(r.reason)}</div>` : ''}
      </div>
    `).join('')
  }

  function updateRecommendationsUI() {
    if (!libraryRecommendationsBtn) return
    const refreshBtn = $('rg-recommend-refresh-btn')
    const hasCached = Array.isArray(cachedRecommendations) && cachedRecommendations.length > 0
    if (hasCached) {
      if (refreshBtn) refreshBtn.classList.remove('hidden')
      const count = cachedRecommendations.length
      const chevronIcon = isRecommendationsExpanded ? icon('chevronUp', 13) : icon('chevronDown', 13)
      libraryRecommendationsBtn.innerHTML = `${icon('sparkles', 13)}<span>${escapeHtml(t('common:researchGraph.nodeType.recommendation'))} (${count})</span>${chevronIcon}`
      if (libraryRecommendationsList) {
        if (isRecommendationsExpanded) {
          libraryRecommendationsList.innerHTML = renderRecItemsHtml(cachedRecommendations)
          libraryRecommendationsList.classList.remove('hidden')
        } else {
          libraryRecommendationsList.classList.add('hidden')
        }
      }
    } else {
      ghostRecsVisible = false
      if (refreshBtn) refreshBtn.classList.add('hidden')
      libraryRecommendationsBtn.innerHTML = `${icon('zap', 13)}<span>${escapeHtml(t('common:researchGraph.nodeType.recommendation'))}</span>`
      if (libraryRecommendationsList && !isRecommendationsExpanded) {
        libraryRecommendationsList.classList.add('hidden')
      }
    }
    syncRecommendationGhostNodes()
    if (settingsOpen) renderSettingsPopover()
  }

  async function loadCachedRecommendations() {
    try {
      const res = await fetchCachedReadingRecommendations()
      if (res && Array.isArray(res.recommendations) && res.recommendations.length > 0) {
        cachedRecommendations = res.recommendations
        isRecommendationsExpanded = false
      } else {
        cachedRecommendations = null
      }
    } catch (err) {
      console.error('[ResearchGraph] Failed to load cached recommendations:', err)
      cachedRecommendations = null
    }
    updateRecommendationsUI()
  }

  async function runRecommendationsFetch({ force = false } = {}) {
    if (!libraryRecommendationsBtn || !libraryRecommendationsList) return
    const refreshBtn = $('rg-recommend-refresh-btn')
    libraryRecommendationsBtn.disabled = true
    if (refreshBtn) refreshBtn.disabled = true
    isRecommendationsExpanded = true
    libraryRecommendationsList.classList.remove('hidden')
    libraryRecommendationsList.innerHTML = `<p class="rg-recommend-status">${escapeHtml(t('common:status.loading'))}</p>`
    try {
      const { recommendations } = await fetchReadingRecommendations({ force })
      cachedRecommendations = recommendations?.length ? recommendations : null
      libraryRecommendationsList.innerHTML = renderRecItemsHtml(recommendations)
    } catch (err) {
      console.error('[ResearchGraph] Failed to fetch reading recommendations:', err)
      libraryRecommendationsList.innerHTML = `<p class="rg-recommend-status rg-recommend-error">${icon('alertTriangle', 15, 'aria-hidden="true"')} ${escapeHtml(t('common:researchGraph.gaps.error'))}</p>`
    } finally {
      libraryRecommendationsBtn.disabled = false
      if (refreshBtn) refreshBtn.disabled = false
      updateRecommendationsUI()
    }
  }

  // ── Path Finder & Knowledge Gaps ───────────────────────────────────────────
  function setPathFinderMode(active, initialStartNode = null) {
    const nextActive = Boolean(active)
    const hadPathResult = Boolean(lastPathResult)
    pathFinderMode = nextActive
    pathStartNode = pathFinderMode ? (initialStartNode || null) : null
    if (pathFinderMode && connectMode) setConnectMode(false)

    if (pathFinderMode) {
      if (localGraphActive) {
        localGraphActive = false
        graphEngine?.setLocalGraph({ active: false, centerId: null })
      }
      lastPathResult = null
      graphEngine?.clearPathHighlight?.()
    } else if (hadPathResult) {
      lastPathResult = null
      graphEngine?.clearPathHighlight?.()
    }
    updateCanvasBanner()
  }

  function handlePathNodePick(nodeData) {
    if (!nodeData || nodeData.isGhost) return
    if (!pathStartNode) {
      pathStartNode = nodeData
      updateCanvasBanner()
      return
    }
    if (pathStartNode.id === nodeData.id) return
    const startNode = pathStartNode
    pathFinderMode = false
    pathStartNode = null
    updateCanvasBanner()
    const result = graphEngine?.findAndHighlightPath(startNode.id, nodeData.id) || { found: false, nodes: [], edges: [] }
    lastPathResult = { startNode, endNode: nodeData, ...result }
    selectedNodeId = null
    selectedEdge = null
    renderPathResultInspector(lastPathResult)
  }

  function renderPathResultInspector(pathResult) {
    const detailsTarget = getDetailsContainer()
    if (!detailsTarget || !pathResult) return
    setInspectorTab('details')
    setInspectorCollapsed(false)
    const { startNode, endNode, found, nodes, edges } = pathResult
    const bothPapers = startNode?.type === 'paper' && endNode?.type === 'paper'

    if (!found) {
      detailsTarget.innerHTML = `
        <div class="rg-detail-top-bar">
          <h4 class="rg-detail-title">${escapeHtml(t('common:researchGraph.tools.pathFinder'))}</h4>
        </div>
        <p class="rg-detail-empty" style="margin-top:8px">${escapeHtml(t('common:researchGraph.path.notFound', { start: startNode.label || '', end: endNode.label || '' }))}</p>
        <button type="button" id="rg-clear-path-btn" class="rg-detail-open-btn" style="margin-top:12px">${escapeHtml(t('common:researchGraph.path.clear'))}</button>
      `
    } else {
      const chainItems = []
      nodes.forEach((n, idx) => {
        const meta = getGraphNodeTypeMeta(n.type)
        chainItems.push(`
          <li class="rg-related-item">
            <button type="button" class="rg-related-item-btn" data-rg-focus-node="${escapeHtml(n.id)}">
              <span class="rg-shape-wrap">${nodeShapeSvg(meta.shape, meta.color, 10)}</span>
              <span class="rg-related-label">${escapeHtml(n.label || '')}</span>
              <span class="rg-related-type-tag" style="color:${meta.color}">${escapeHtml(meta.label)}</span>
            </button>
          </li>
        `)
        if (edges[idx]) {
          const edge = edges[idx]
          const spec = EDGE_TYPE_SPECS[edge.type]
          const edgeColor = spec ? `var(${spec.colorVar}, ${spec.fallback})` : 'var(--text-tertiary)'
          chainItems.push(`
            <li class="rg-path-edge-step">
              ${spec ? edgeSampleSvg(spec, edgeColor) : ''}
              <span>${escapeHtml(getGraphEdgeTypeLabel(edge.type))}${edge.category ? ` · ${escapeHtml(edge.category)}` : ''}</span>
            </li>
          `)
        }
      })

      detailsTarget.innerHTML = `
        <div class="rg-detail-top-bar">
          <h4 class="rg-detail-title">${escapeHtml(t('common:researchGraph.path.title', { steps: edges.length }))}</h4>
        </div>
        <ul class="rg-path-chain">${chainItems.join('')}</ul>
        ${bothPapers ? `
          <div class="rg-detail-section">
            <button type="button" id="rg-path-compare-btn" class="rg-detail-primary-btn">${icon('compare', 13)}<span>${escapeHtml(t('common:researchGraph.actions.compareTwo'))}</span></button>
          </div>
        ` : ''}
        <button type="button" id="rg-clear-path-btn" class="rg-detail-open-btn">${escapeHtml(t('common:researchGraph.path.clear'))}</button>
      `
      $('rg-path-compare-btn')?.addEventListener('click', () => {
        launchCompareByDocIds([startNode.doc_id, endNode.doc_id])
      })
    }

    $('rg-clear-path-btn')?.addEventListener('click', () => {
      lastPathResult = null
      graphEngine?.clearPathHighlight?.()
      setInspectorCollapsed(true)
    })
  }

  function formatLocalizedGapMessage(gap) {
    const node = lastGraphData?.nodes?.find(n => n.id === gap.nodeId)
    const label = node?.label || ''
    if (gap.type === 'low_question_concept' && label) {
      return t('common:researchGraph.gaps.lowQuestionMsg', { name: label })
    }
    if (gap.type === 'no_notes_paper' && label) {
      return t('common:researchGraph.gaps.noNotesMsg', { title: label })
    }
    return gap.message || ''
  }

  function renderKnowledgeGapsInspector(items) {
    const detailsTarget = getDetailsContainer()
    if (!detailsTarget) return
    if (!items || items.length === 0) {
      detailsTarget.innerHTML = `
        <div class="rg-detail-top-bar">
          <h4 class="rg-detail-title">${escapeHtml(t('common:researchGraph.gaps.title', { count: 0 }))}</h4>
        </div>
        <p class="rg-detail-empty" style="margin-top:8px">${escapeHtml(t('common:researchGraph.gaps.empty'))}</p>
      `
      return
    }
    detailsTarget.innerHTML = `
      <div class="rg-detail-top-bar">
        <h4 class="rg-detail-title">${escapeHtml(t('common:researchGraph.gaps.title', { count: items.length }))}</h4>
      </div>
      <ul class="rg-gap-list">
        ${items.map(g => {
          const badge = g.type === 'low_question_concept'
            ? t('common:researchGraph.gaps.lowQuestionBadge')
            : t('common:researchGraph.gaps.noNotesBadge')
          return `
            <li>
              <button type="button" class="rg-gap-item-btn" data-rg-focus-node="${escapeHtml(g.nodeId)}">
                <span class="rg-gap-badge">${escapeHtml(badge)}</span>
                <span class="rg-gap-message">${escapeHtml(formatLocalizedGapMessage(g))}</span>
              </button>
            </li>
          `
        }).join('')}
      </ul>
    `
  }

  async function toggleKnowledgeGapsOverlay(forceState = null) {
    const next = forceState != null ? Boolean(forceState) : !gapsOverlayActive
    const reqSeq = ++gapsRequestSeq
    gapsOverlayActive = next

    if (!gapsOverlayActive) {
      graphEngine?.setKnowledgeGaps([])
      if (!selectedNodeId && !selectedEdge && !lastPathResult) setInspectorCollapsed(true)
      return
    }

    selectedNodeId = null
    selectedEdge = null
    lastPathResult = null
    setInspectorTab('details')
    setInspectorCollapsed(false)
    const detailsTarget = getDetailsContainer()
    if (detailsTarget) {
      detailsTarget.innerHTML = `<p class="rg-detail-loading">${escapeHtml(t('common:researchGraph.gaps.loading'))}</p>`
    }
    try {
      if (!cachedGaps) {
        const res = await fetchLibraryGaps()
        cachedGaps = Array.isArray(res?.gaps) ? res.gaps : []
      }
      if (reqSeq !== gapsRequestSeq || !gapsOverlayActive || !isWorkspacePageVisible('graph')) return
      if (selectedNodeId || selectedEdge) return
      const { nodeIds, items } = collectGapNodeIds(cachedGaps)
      graphEngine?.setKnowledgeGaps(nodeIds)
      renderKnowledgeGapsInspector(items)
    } catch (err) {
      if (reqSeq !== gapsRequestSeq) return
      console.error('[ResearchGraph] Failed to load knowledge gaps:', err)
      gapsOverlayActive = false
      if (detailsTarget) {
        detailsTarget.innerHTML = `<p class="rg-detail-error">${icon('alertTriangle', 16, 'aria-hidden="true"')} ${escapeHtml(t('common:researchGraph.gaps.error'))}</p>`
      }
    }
  }

  // ── Search UX ──────────────────────────────────────────────────────────────
  function updateSearchControlsUI({ openDropdown = true } = {}) {
    const controls = $('rg-search-controls')
    const countEl = $('rg-search-count')
    const dropdown = $('rg-search-dropdown')
    const query = libraryGraphSearchInput?.value.trim() || ''

    if (controls) controls.classList.toggle('hidden', !query)
    const subBtn = $('rg-search-subgraph-btn')
    if (subBtn) {
      subBtn.disabled = searchMatchIds.length === 0
      subBtn.setAttribute('aria-pressed', String(Boolean(perspectiveSubgraph)))
      subBtn.classList.toggle('is-active', Boolean(perspectiveSubgraph))
    }
    if (countEl) {
      const total = searchMatchIds.length
      const pos = total > 0 && searchMatchIndex >= 0 ? searchMatchIndex + 1 : 0
      countEl.textContent = `${pos}/${total}`
    }

    if (!dropdown) return
    if (!query) {
      dropdown.classList.add('hidden')
      dropdown.innerHTML = ''
      return
    }

    const matchedNodes = searchMatchIds
      .map(id => graphEngine?.getNodeData(id))
      .filter(Boolean)

    if (matchedNodes.length === 0) {
      dropdown.innerHTML = `<p class="rg-search-result-empty">${escapeHtml(t('common:researchGraph.search.noMatches'))}</p>`
    } else {
      dropdown.innerHTML = matchedNodes.slice(0, 12).map((n, idx) => {
        const meta = getGraphNodeTypeMeta(n.type)
        const isActive = idx === searchMatchIndex
        return `
          <button type="button" role="option" aria-selected="${isActive}" class="rg-search-result-btn${isActive ? ' is-active' : ''}" data-rg-search-pick="${escapeHtml(n.id)}" data-rg-search-idx="${idx}">
            <span class="rg-shape-wrap">${nodeShapeSvg(meta.shape, meta.color, 10)}</span>
            <span class="rg-search-result-label">${escapeHtml(n.label || '')}</span>
            <span class="rg-related-type-tag" style="color:${meta.color}">${escapeHtml(meta.label)}</span>
          </button>
        `
      }).join('')
    }
    dropdown.classList.toggle('hidden', !openDropdown)
  }

  function focusSearchMatchAt(index, { openDropdown = false } = {}) {
    if (!graphEngine || searchMatchIds.length === 0) return
    const len = searchMatchIds.length
    searchMatchIndex = ((index % len) + len) % len
    const targetId = searchMatchIds[searchMatchIndex]
    updateSearchControlsUI({ openDropdown })
    focusNodeById(targetId)
  }

  function clearSearch() {
    searchRequestSeq++
    if (libraryGraphSearchInput) libraryGraphSearchInput.value = ''
    searchMatchIds = []
    searchMatchIndex = -1
    if (perspectiveSubgraph) setPerspectiveSubgraph(null)
    updateSearchControlsUI({ openDropdown: false })
    graphEngine?.setSearchMatches([])
  }

  function focusNodeById(nodeId, { recordHistory = true } = {}) {
    if (!nodeId || !graphEngine || graphEngine.destroyed()) return
    if (pathFinderMode) {
      pathFinderMode = false
      pathStartNode = null
      updateCanvasBanner()
    }
    suppressHistoryPush = !recordHistory
    graphEngine.focusNodeById(nodeId, { select: true, zoom: 1.35 })
    suppressHistoryPush = false
    const engineLocal = graphEngine.getLocalGraph?.()
    if (engineLocal && Boolean(engineLocal.active) !== localGraphActive) {
      localGraphActive = Boolean(engineLocal.active)
      updateCanvasBanner()
      syncInspectorLocalControls()
    }
    updateCanvasStatsChip()
  }

  // ── Inspector Renderers (Overview, Node, Edge) ─────────────────────────────
  function renderGraphDetailEmptyState(graphData = lastGraphData) {
    const nodes = graphData?.nodes || []
    if (nodes.length === 0) {
      return `
        <div class="rg-detail-top-bar">
          <h4 class="rg-detail-title">${escapeHtml(t('common:researchGraph.brief.title'))}</h4>
        </div>
        <div class="rg-detail-empty-state">
          ${icon('network', 26)}
          <p>${escapeHtml(t('common:researchGraph.brief.noHubs'))}</p>
        </div>
      `
    }

    const summary = computeGraphSummary(graphData)
    const lineage = computeCitationLineage(graphData.nodes, graphData.edges)
    const unreadPrereqs = [...lineage.unreadPrerequisiteIds]
      .map(id => nodes.find(n => n.id === id))
      .filter(Boolean)
      .sort((a, b) => Number(b.importance || 0) - Number(a.importance || 0))
      .slice(0, 5)
    const groups = (graphEngine?.getColorGroups?.() || []).filter(g => g.count >= COMPARE_MIN_DOCS && !g.key.endsWith(':__none__'))
    const conceptMeta = getGraphNodeTypeMeta('concept')
    const paperMeta = getGraphNodeTypeMeta('paper')

    const prereqHtml = unreadPrereqs.length
      ? `
        <div class="rg-brief-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.brief.prereqQueue'))}</h5>
          <ul class="rg-brief-list">
            ${unreadPrereqs.map(p => `
              <li>
                <button type="button" class="rg-brief-row" data-rg-focus-node="${escapeHtml(p.id)}">
                  <span class="rg-preview-prereq-dot" aria-hidden="true"></span>
                  <span class="rg-brief-row-text">
                    <span class="rg-brief-row-title">${escapeHtml(p.label)}</span>
                    <span class="rg-brief-row-meta">${escapeHtml(t('common:researchGraph.preview.unreadPrereq'))}</span>
                  </span>
                </button>
              </li>
            `).join('')}
          </ul>
        </div>
      `
      : ''

    const clusterCompareHtml = groups.length
      ? `
        <div class="rg-brief-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.brief.clusterQuickCompare'))}</h5>
          <ul class="rg-brief-list">
            ${groups.slice(0, 6).map(g => {
              const docIds = getClusterDocIdsForGroup(g)
              if (docIds.length < COMPARE_MIN_DOCS) return ''
              return `
                <li class="rg-brief-cluster-row">
                  <span class="rg-group-dot" style="background:${escapeHtml(g.color)}"></span>
                  <span class="rg-brief-row-title">${escapeHtml(formatGroupDisplayName(g))} (${g.count})</span>
                  <button type="button" class="rg-group-compare-btn" data-rg-compare-docs="${escapeHtml(docIds.slice(0, COMPARE_MAX_DOCS).join(','))}">${icon('compare', 11)}<span>${escapeHtml(t('common:researchGraph.groups.compareCluster'))}</span></button>
                </li>
              `
            }).join('')}
          </ul>
        </div>
      `
      : ''

    const hubConceptsHtml = summary.hubConcepts.length
      ? `
        <div class="rg-brief-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.brief.hubConcepts'))}</h5>
          <ul class="rg-brief-list">
            ${summary.hubConcepts.map(c => `
              <li>
                <button type="button" class="rg-brief-row" data-rg-focus-node="${escapeHtml(c.id)}">
                  <span class="rg-shape-wrap">${nodeShapeSvg(conceptMeta.shape, conceptMeta.color, 11)}</span>
                  <span class="rg-brief-row-text">
                    <span class="rg-brief-row-title">${escapeHtml(c.label)}</span>
                    <span class="rg-brief-row-meta">${escapeHtml(t('common:researchGraph.brief.conceptMeta', { papers: c.paperCount, questions: c.questionCount }))}</span>
                  </span>
                </button>
              </li>
            `).join('')}
          </ul>
        </div>
      `
      : ''

    const hubPapersHtml = summary.hubPapers.length
      ? `
        <div class="rg-brief-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.brief.hubPapers'))}</h5>
          <ul class="rg-brief-list">
            ${summary.hubPapers.map(p => `
              <li>
                <button type="button" class="rg-brief-row" data-rg-focus-node="${escapeHtml(p.id)}">
                  <span class="rg-shape-wrap">${nodeShapeSvg(paperMeta.shape, paperMeta.color, 11)}</span>
                  <span class="rg-brief-row-text">
                    <span class="rg-brief-row-title">${escapeHtml(p.label)}</span>
                    <span class="rg-brief-row-meta">${escapeHtml(t('common:researchGraph.brief.paperMeta', { degree: p.degree }))}</span>
                  </span>
                </button>
              </li>
            `).join('')}
          </ul>
        </div>
      `
      : ''

    const isolatedHtml = summary.isolatedPapers.length
      ? `
        <div class="rg-brief-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.brief.isolatedPapers', { count: summary.isolatedPapers.length }))}</h5>
          <ul class="rg-brief-list">
            ${summary.isolatedPapers.slice(0, 4).map(p => `
              <li>
                <button type="button" class="rg-brief-row" data-rg-focus-node="${escapeHtml(p.id)}">
                  <span class="rg-shape-wrap">${nodeShapeSvg(paperMeta.shape, paperMeta.color, 11)}</span>
                  <span class="rg-brief-row-text">
                    <span class="rg-brief-row-title">${escapeHtml(p.label)}</span>
                  </span>
                </button>
              </li>
            `).join('')}
          </ul>
        </div>
      `
      : ''

    const syncStatus = graphData?.sync_status || null
    const syncBarHtml = syncStatus
      ? `
        <div class="rg-sync-status-card">
          <div class="rg-sync-status-info">
            <span class="rg-sync-status-label">${escapeHtml(t('common:researchGraph.sync.progress', { synced: syncStatus.synced_papers, total: syncStatus.total_papers }))}</span>
            <span class="rg-sync-status-sub">${escapeHtml(t('common:researchGraph.sync.edgeCounts', { citations: syncStatus.citation_edges, suggestions: syncStatus.suggested_edges }))}</span>
          </div>
          <button type="button" class="rg-sync-action-btn" data-rg-resync-all>${icon('refreshCw', 11)}<span>${escapeHtml(t('common:researchGraph.sync.resyncShort'))}</span></button>
        </div>
      `
      : ''

    const suggestedEdgesList = (graphData?.edges || [])
      .filter(e => e.type === 'suggested_link')
      .slice(0, 4)
    const nodeById = new Map(nodes.map(n => [n.id, n]))
    const suggestionsHtml = suggestedEdgesList.length
      ? `
        <div class="rg-brief-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.suggestion.heading', { count: (graphData?.edges || []).filter(e => e.type === 'suggested_link').length }))}</h5>
          <ul class="rg-suggestion-list">
            ${suggestedEdgesList.map(e => {
              const srcN = nodeById.get(e.source)
              const tgtN = nodeById.get(e.target)
              if (!srcN || !tgtN) return ''
              const pct = Math.round(Number(e.score || 0) * 100)
              return `
                <li class="rg-suggestion-card">
                  <div class="rg-suggestion-pair">
                    <button type="button" class="rg-suggestion-paper-btn" data-rg-focus-node="${escapeHtml(srcN.id)}">${escapeHtml(srcN.label || '')}</button>
                    <span class="rg-suggestion-arrow" aria-hidden="true">↔</span>
                    <button type="button" class="rg-suggestion-paper-btn" data-rg-focus-node="${escapeHtml(tgtN.id)}">${escapeHtml(tgtN.label || '')}</button>
                  </div>
                  <div class="rg-suggestion-meta">
                    <span class="rg-suggestion-score">${escapeHtml(t('common:researchGraph.suggestion.score', { pct }))}</span>
                    ${e.reason ? `<span class="rg-suggestion-reason">${escapeHtml(e.reason)}</span>` : ''}
                  </div>
                  <div class="rg-suggestion-actions">
                    <button type="button" class="rg-suggestion-accept-btn" data-rg-accept-suggestion="${escapeHtml(srcN.doc_id)}" data-rg-accept-target="${escapeHtml(tgtN.doc_id)}" data-rg-accept-note="${escapeHtml(e.reason || '')}">${icon('link2', 11)}<span>${escapeHtml(t('common:researchGraph.suggestion.accept'))}</span></button>
                    <button type="button" class="rg-suggestion-dismiss-btn" data-rg-dismiss-suggestion="${escapeHtml(srcN.doc_id)}" data-rg-dismiss-target="${escapeHtml(tgtN.doc_id)}">${icon('x', 11)}<span>${escapeHtml(t('common:researchGraph.suggestion.dismiss'))}</span></button>
                  </div>
                </li>
              `
            }).join('')}
          </ul>
        </div>
      `
      : ''

    return `
      <div class="rg-brief">
        <div class="rg-detail-top-bar">
          <div>
            <h4 class="rg-detail-title">${escapeHtml(t('common:researchGraph.brief.title'))}</h4>
            <p class="rg-detail-subtitle">${escapeHtml(t('common:researchGraph.brief.subtitle'))}</p>
          </div>
        </div>
        ${syncBarHtml}
        ${suggestionsHtml}
        ${prereqHtml}
        ${clusterCompareHtml}
        ${hubConceptsHtml}
        ${hubPapersHtml}
        ${isolatedHtml}
      </div>
    `
  }

  function renderNavBar() {
    if (navHistory.length === 0) {
      return ''
    }
    const canBack = navIndex > 0
    const canFwd = navIndex < navHistory.length - 1
    const startIdx = Math.max(0, navIndex - 2)
    const crumbs = navHistory.slice(startIdx, navIndex + 1).map((id, offset) => {
      const absIdx = startIdx + offset
      const node = graphEngine?.getNodeData(id)
      const label = truncateForList(node?.label || id, 16)
      const isLast = absIdx === navIndex
      const sep = offset > 0 ? `<span class="rg-nav-crumb-sep" aria-hidden="true">${icon('chevronRight', 10)}</span>` : ''
      return isLast
        ? `${sep}<span class="rg-nav-crumb-current">${escapeHtml(label)}</span>`
        : `${sep}<button type="button" class="rg-nav-crumb-btn" data-rg-nav-idx="${absIdx}">${escapeHtml(label)}</button>`
    }).join('')

    return `
      <div class="rg-nav-bar">
        <button type="button" id="rg-nav-back-btn" class="rg-nav-btn" title="${escapeHtml(t('common:researchGraph.nav.back'))}" aria-label="${escapeHtml(t('common:researchGraph.nav.back'))}"${canBack ? '' : ' disabled'}>${icon('arrowLeft', 12)}</button>
        <button type="button" id="rg-nav-fwd-btn" class="rg-nav-btn" title="${escapeHtml(t('common:researchGraph.nav.forward'))}" aria-label="${escapeHtml(t('common:researchGraph.nav.forward'))}"${canFwd ? '' : ' disabled'}>${icon('arrowRight', 12)}</button>
        <div class="rg-nav-crumbs">${crumbs}</div>
      </div>
    `
  }

  function renderFocusControls(nodeData) {
    if (!nodeData || nodeData.isGhost) return ''
    const isPinned = graphEngine?.isPinned(nodeData.id) || false
    return `
      <div class="rg-focus-controls">
        <button type="button" id="rg-local-graph-btn" class="rg-focus-action-btn${localGraphActive ? ' is-active' : ''}" aria-pressed="${localGraphActive}">${icon('target', 12)}<span>${escapeHtml(t('common:researchGraph.local.toggle'))}</span></button>
        <div class="rg-hop-group" role="group">
          ${[1, 2, 3].map(d => `<button type="button" class="rg-hop-btn" data-rg-inspector-depth="${d}" aria-pressed="${localGraphActive && localGraphDepth === d}">${escapeHtml(t('common:researchGraph.local.depth', { depth: d }))}</button>`).join('')}
        </div>
        <button type="button" id="rg-pin-node-btn" class="rg-focus-action-btn" aria-pressed="${isPinned}" title="${escapeHtml(isPinned ? t('common:researchGraph.tools.unpinNode') : t('common:researchGraph.tools.pinNode'))}">${icon('pin', 12)}</button>
      </div>
    `
  }

  function bindFocusControls(nodeData) {
    $('rg-local-graph-btn')?.addEventListener('click', () => {
      localGraphActive = !localGraphActive
      graphEngine?.setLocalGraph({
        active: localGraphActive,
        centerId: localGraphActive ? nodeData.id : null,
        depth: localGraphDepth,
      })
      updateCanvasBanner()
      updateCanvasStatsChip()
      syncInspectorLocalControls()
    })
    libraryGraphDetailPanel?.querySelectorAll('[data-rg-inspector-depth]').forEach(btn => {
      btn.addEventListener('click', () => {
        localGraphDepth = Number(btn.dataset.rgInspectorDepth) || 1
        localGraphActive = true
        graphEngine?.setLocalGraph({ active: true, centerId: nodeData.id, depth: localGraphDepth })
        updateCanvasBanner()
        updateCanvasStatsChip()
        syncInspectorLocalControls()
      })
    })
    $('rg-pin-node-btn')?.addEventListener('click', () => {
      if (!graphEngine || !nodeData?.id) return
      const pinned = graphEngine.togglePin(nodeData.id)
      const pinBtn = $('rg-pin-node-btn')
      if (pinBtn) {
        const label = pinned ? t('common:researchGraph.tools.unpinNode') : t('common:researchGraph.tools.pinNode')
        pinBtn.setAttribute('aria-pressed', String(pinned))
        pinBtn.title = label
      }
    })
    $('rg-find-path-from-btn')?.addEventListener('click', () => {
      setPathFinderMode(true, nodeData)
    })
  }

  function renderDetailHeader(nodeData, titleOverride) {
    const meta = getGraphNodeTypeMeta(nodeData.type)
    const folderPill = nodeData.type === 'paper' && nodeData.folder_name
      ? `<span class="rg-preview-pill"><span class="rg-group-dot" style="background:${escapeHtml(nodeData.folder_color || 'var(--control-accent)')}"></span>${escapeHtml(nodeData.folder_name)}</span>`
      : ''
    const subMeta = nodeData.type === 'paper'
      ? [nodeData.year, nodeData.authors].filter(Boolean).join(' · ')
      : ''
    return `
      <div class="rg-detail-header">
        <div class="rg-detail-icon" style="color:${meta.color}">${icon(meta.icon, 16)}</div>
        <div class="rg-detail-header-text">
          <h4 class="rg-detail-title">${escapeHtml(titleOverride || nodeData.label || '')}</h4>
          <div class="rg-detail-badge-row">
            <span class="rg-detail-type-badge" style="color:${meta.color}">${nodeShapeSvg(meta.shape, meta.color, 10)}<span>${escapeHtml(meta.label)}</span></span>
            ${folderPill}
          </div>
          ${subMeta ? `<p class="rg-detail-bib">${escapeHtml(subMeta)}</p>` : ''}
        </div>
      </div>
    `
  }

  function renderRelatedNodesList(entries, emptyText, limit = 6) {
    const list = (entries || []).map(item => (item && item.node ? item : { node: item }))
    if (list.length === 0) return `<p class="rg-detail-empty">${escapeHtml(emptyText || '')}</p>`
    const overflowCount = Math.max(0, list.length - limit)
    return `
      <div data-rg-related-wrap data-expanded="false">
        <ul class="rg-related-list">
          ${list.map((entry, idx) => {
            const n = entry.node
            const meta = getGraphNodeTypeMeta(n.type)
            const hiddenClass = idx >= limit ? ' hidden' : ''
            const overflowAttr = idx >= limit ? ' data-rg-overflow-item="1"' : ''
            const badge = entry.badge
              ? `<span class="rg-related-badge">${escapeHtml(entry.badge)}</span>`
              : `<span class="rg-related-type-tag" style="color:${meta.color}">${escapeHtml(meta.label)}</span>`
            return `
              <li class="rg-related-item${hiddenClass}"${overflowAttr}>
                <button type="button" class="rg-related-item-btn" data-rg-focus-node="${escapeHtml(n.id)}">
                  <span class="rg-shape-wrap">${nodeShapeSvg(meta.shape, meta.color, 10)}</span>
                  <span class="rg-related-label">${escapeHtml(n.label || '')}</span>
                  ${badge}
                </button>
              </li>
            `
          }).join('')}
        </ul>
        ${overflowCount > 0 ? `<button type="button" class="rg-related-more-btn" data-rg-expand-list data-overflow-count="${overflowCount}" aria-expanded="false">${escapeHtml(t('common:researchGraph.related.showMore', { count: overflowCount }))}</button>` : ''}
      </div>
    `
  }

  function renderRelatedQuestionsList(questions, fallbackDocId = null) {
    if (!questions || questions.length === 0) {
      return `<p class="rg-detail-empty">${escapeHtml(t('common:researchGraph.gaps.lowQuestionBadge'))}</p>`
    }
    return `
      <ul class="rg-questions-list">
        ${questions.map(q => {
          const docId = q.doc_id || fallbackDocId
          if (docId) {
            return `
              <li>
                <button type="button" class="rg-questions-item-btn" data-rg-open-chat-doc="${escapeHtml(docId)}" title="${escapeHtml(t('common:researchGraph.actions.openChatForQuestion'))}">
                  <div class="rg-questions-item-text">${formatTranslationHtml(q.content || '')}</div>
                  ${q.doc_title ? `<div class="rg-questions-item-doc">${escapeHtml(q.doc_title)}</div>` : ''}
                </button>
              </li>
            `
          }
          return `
            <li class="rg-questions-item">
              <div class="rg-questions-item-text">${formatTranslationHtml(q.content || '')}</div>
              ${q.doc_title ? `<div class="rg-questions-item-doc">${escapeHtml(q.doc_title)}</div>` : ''}
            </li>
          `
        }).join('')}
      </ul>
    `
  }

  function renderMyActivityCard(nodeData) {
    const docId = nodeData.doc_id
    let noteCount = Number(nodeData.memo_count || 0)
    let highlightCount = Number(nodeData.highlight_count || 0)
    let questionCount = Number(nodeData.question_count || 0)
    try {
      const localMemos = loadMemos(docId) || {}
      let lc = 0
      Object.values(localMemos).forEach(arr => { lc += (arr || []).length })
      noteCount = Math.max(noteCount, lc)
    } catch { /* ignore local cache errors */ }
    try {
      const localAnns = loadAnnotations(docId) || {}
      let la = 0
      Object.values(localAnns).forEach(arr => { la += (arr || []).length })
      highlightCount = Math.max(highlightCount, la)
    } catch { /* ignore local cache errors */ }

    const mins = Math.round(Number(nodeData.reading_seconds || 0) / 60)
    const totalPages = Number(nodeData.total_pages || 0)
    const pagesRead = Math.min(totalPages, Number(nodeData.pages_read || 0))
    const pct = totalPages > 0 ? Math.min(100, Math.round((pagesRead / totalPages) * 100)) : (nodeData.isRead ? 100 : 0)

    return `
      <div class="rg-reading-progress-card">
        <div class="rg-reading-progress-head">
          <span>${mins > 0 ? escapeHtml(t('common:researchGraph.preview.readingTime', { mins })) : escapeHtml(nodeData.isRead ? t('common:researchGraph.legend.statusRead') : t('common:researchGraph.legend.statusUnread'))}</span>
          ${totalPages > 0 ? `<span>${escapeHtml(t('common:researchGraph.preview.pagesProgress', { read: pagesRead, total: totalPages }))}</span>` : ''}
        </div>
        <div class="rg-reading-progress-track"><div class="rg-reading-progress-fill" style="width:${pct}%"></div></div>
        <div class="rg-activity-stats">
          <div class="rg-activity-stat">${icon('edit3', 13)}<span class="rg-activity-stat-value">${noteCount}</span><span class="rg-activity-stat-label">${escapeHtml(t('common:researchGraph.nodeType.note'))}</span></div>
          <div class="rg-activity-stat">${icon('highlighter', 13)}<span class="rg-activity-stat-value">${highlightCount}</span><span class="rg-activity-stat-label">${escapeHtml(t('common:researchGraph.lens.activity'))}</span></div>
          <div class="rg-activity-stat">${icon('messageCircle', 13)}<span class="rg-activity-stat-value">${questionCount}</span><span class="rg-activity-stat-label">${escapeHtml(t('common:researchGraph.actions.aiChat'))}</span></div>
        </div>
      </div>
    `
  }

  function showGraphEdgeDetailPanel(edgeData, sourceData, targetData) {
    const detailsTarget = getDetailsContainer()
    if (!detailsTarget) return
    selectedNodeId = null
    selectedEdge = { edgeData, sourceData, targetData }
    setInspectorTab('details')
    setInspectorCollapsed(false)

    const spec = EDGE_TYPE_SPECS[edgeData.type]
    const color = spec ? `var(${spec.colorVar}, ${spec.fallback})` : 'var(--control-accent)'
    const srcMeta = getGraphNodeTypeMeta(sourceData?.type)
    const tgtMeta = getGraphNodeTypeMeta(targetData?.type)
    const bothPapers = sourceData?.type === 'paper' && targetData?.type === 'paper'
    const isUserLink = edgeData.type === 'user_link' && bothPapers
    const isSuggestedLink = edgeData.type === 'suggested_link' && bothPapers

    let evidenceText = ''
    let citationMetaHtml = ''
    if (edgeData.type === 'user_link') {
      const relLabel = getUserLinkRelationLabel(edgeData.relation)
      evidenceText = edgeData.note ? `[${relLabel}] ${edgeData.note}` : relLabel
    } else if (edgeData.type === 'citation') {
      const refNum = edgeData.ref_num ?? edgeData.detail?.ref_num
      const citRel = edgeData.relation || edgeData.detail?.relation || null
      const citCtx = edgeData.context || edgeData.detail?.context || ''
      const matchMethod = edgeData.match_method || edgeData.detail?.match_method || ''
      evidenceText = refNum != null
        ? t('common:researchGraph.edge.citationRef', { ref: refNum })
        : t('common:researchGraph.edge.citationGeneric')
      const methodLabel = formatCitationMatchMethod(matchMethod)
      const relPillHtml = citRel
        ? `<span class="rg-user-link-rel-pill" data-rel="${escapeHtml(citRel)}">${escapeHtml(formatCitationRelationLabel(citRel))}</span>`
        : ''
      const methodPillHtml = methodLabel
        ? `<span class="rg-citation-method-pill">${escapeHtml(methodLabel)}</span>`
        : ''
      citationMetaHtml = `
        ${(relPillHtml || methodPillHtml) ? `<div class="rg-citation-pills">${relPillHtml}${methodPillHtml}</div>` : ''}
        ${citCtx ? `<blockquote class="rg-citation-quote">“${escapeHtml(citCtx)}”</blockquote>` : ''}
      `
    } else if (edgeData.type === 'bib_coupling') {
      evidenceText = t('common:researchGraph.edge.bibCouplingDetail', {
        count: Number(edgeData.shared_ref_count || 0),
      })
    } else if (edgeData.type === 'same_domain') {
      const domLabel = edgeData.shared_domain || (Array.isArray(edgeData.shared_domains) ? edgeData.shared_domains.join(', ') : '')
      const baseText = domLabel
        ? t('common:researchGraph.edge.sameDomainDetail', { domain: domLabel })
        : getGraphEdgeTypeLabel('same_domain')
      evidenceText = edgeData.reason && edgeData.reason !== `Domain: ${domLabel}`
        ? `${baseText} · ${edgeData.reason}`
        : baseText
      if (edgeData.verified) {
        citationMetaHtml = `<div class="rg-citation-pills"><span class="rg-citation-method-pill">${escapeHtml(t('common:researchGraph.edge.verifiedBadge'))}</span></div>`
      }
    } else if (edgeData.type === 'same_method') {
      const methLabel = edgeData.shared_method || (Array.isArray(edgeData.shared_methods) ? edgeData.shared_methods.join(', ') : '')
      const baseText = methLabel
        ? t('common:researchGraph.edge.sameMethodDetail', { method: methLabel })
        : getGraphEdgeTypeLabel('same_method')
      evidenceText = edgeData.reason && edgeData.reason !== `Method: ${methLabel}`
        ? `${baseText} · ${edgeData.reason}`
        : baseText
      if (edgeData.verified) {
        citationMetaHtml = `<div class="rg-citation-pills"><span class="rg-citation-method-pill">${escapeHtml(t('common:researchGraph.edge.verifiedBadge'))}</span></div>`
      }
    } else if (edgeData.type === 'suggested_link') {
      const pct = Math.round(Number(edgeData.score || 0) * 100)
      evidenceText = edgeData.reason
        ? `${t('common:researchGraph.suggestion.score', { pct })} · ${edgeData.reason}`
        : t('common:researchGraph.suggestion.score', { pct })
    } else if (edgeData.type === 'category' && edgeData.category) {
      evidenceText = t('common:researchGraph.edge.sharedTopicDetail', { topic: edgeData.category })
    } else if (edgeData.type === 'similar_to') {
      evidenceText = t('common:researchGraph.edge.similarConceptDetail')
    } else if (edgeData.type === 'tagged_with') {
      const pct = Math.round(Number(edgeData.confidence || 0) * 100)
      evidenceText = t('common:researchGraph.edge.tagDetail', {
        role: getGraphTagRoleLabel(edgeData.role),
        confidence: pct,
      })
    } else {
      evidenceText = getGraphEdgeTypeLabel(edgeData.type)
    }

    const suggestedTerms = [
      ...(Array.isArray(edgeData.shared_concepts) ? edgeData.shared_concepts : []),
      ...(Array.isArray(edgeData.shared_terms) ? edgeData.shared_terms : []),
    ].slice(0, 6)

    const isDismissableAutoEdge =
      bothPapers && (edgeData.type === 'same_domain' || edgeData.type === 'same_method' || edgeData.type === 'bib_coupling')

    const userLinkEditorHtml = isUserLink
      ? `
        <div class="rg-detail-section rg-user-link-editor">
          <div class="rg-link-relation-pills" role="radiogroup">
            ${USER_LINK_RELATIONS.map(rel => `
              <button type="button" class="rg-link-rel-btn${(edgeData.relation || 'related') === rel ? ' is-active' : ''}" data-rg-edit-rel="${rel}" aria-pressed="${(edgeData.relation || 'related') === rel}">
                ${escapeHtml(getUserLinkRelationLabel(rel))}
              </button>
            `).join('')}
          </div>
          <textarea id="rg-edge-note-edit" class="rg-link-note-input" rows="3" maxlength="500" placeholder="${escapeHtml(t('common:researchGraph.userLink.notePlaceholder'))}">${escapeHtml(edgeData.note || '')}</textarea>
          <div class="rg-user-link-editor-actions">
            <button type="button" id="rg-edge-save-link-btn" class="rg-detail-primary-btn">${icon('link2', 13)}<span>${escapeHtml(t('common:researchGraph.userLink.save'))}</span></button>
            <button type="button" id="rg-edge-delete-link-btn" class="rg-detail-danger-btn">${icon('unlink', 13)}<span>${escapeHtml(t('common:researchGraph.userLink.delete'))}</span></button>
          </div>
        </div>
      `
      : isSuggestedLink
        ? `
          <div class="rg-detail-section rg-user-link-editor">
            <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.edge.evidence'))}</h5>
            <div class="rg-edge-evidence-box">${escapeHtml(evidenceText)}</div>
            ${suggestedTerms.length ? `
              <div class="rg-chat-data-pills">
                ${suggestedTerms.map(term => `<span class="rg-chat-data-pill">${escapeHtml(term)}</span>`).join('')}
              </div>
            ` : ''}
            <div class="rg-link-relation-pills" role="radiogroup">
              ${USER_LINK_RELATIONS.map(rel => `
                <button type="button" class="rg-link-rel-btn${rel === 'related' ? ' is-active' : ''}" data-rg-suggest-rel="${rel}" aria-pressed="${rel === 'related'}">
                  ${escapeHtml(getUserLinkRelationLabel(rel))}
                </button>
              `).join('')}
            </div>
            <textarea id="rg-suggest-note-input" class="rg-link-note-input" rows="2" maxlength="500" placeholder="${escapeHtml(t('common:researchGraph.userLink.notePlaceholder'))}">${escapeHtml(edgeData.reason || '')}</textarea>
            <div class="rg-user-link-editor-actions">
              <button type="button" id="rg-accept-suggestion-btn" class="rg-detail-primary-btn">${icon('link2', 13)}<span>${escapeHtml(t('common:researchGraph.suggestion.acceptFull'))}</span></button>
              <button type="button" id="rg-dismiss-suggestion-btn" class="rg-detail-danger-btn">${icon('x', 13)}<span>${escapeHtml(t('common:researchGraph.suggestion.dismiss'))}</span></button>
            </div>
          </div>
        `
        : `
          <div class="rg-detail-section">
            <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.edge.evidence'))}</h5>
            <div class="rg-edge-evidence-box">${escapeHtml(evidenceText)}</div>
            ${citationMetaHtml}
            ${isDismissableAutoEdge ? `
              <div class="rg-user-link-editor-actions" style="margin-top:8px">
                <button type="button" id="rg-dismiss-axis-edge-btn" class="rg-detail-danger-btn">${icon('x', 13)}<span>${escapeHtml(t('common:researchGraph.suggestion.dismiss'))}</span></button>
              </div>
            ` : ''}
          </div>
        `

    detailsTarget.innerHTML = `
      <div class="rg-detail-top-bar">
        <div class="rg-detail-header">
          <div class="rg-detail-icon">${spec ? edgeSampleSvg(spec, color) : icon('network', 15)}</div>
          <div class="rg-detail-header-text">
            <h4 class="rg-detail-title">${escapeHtml(t('common:researchGraph.edge.title'))}</h4>
            <span class="rg-detail-type-badge" style="color:${color}">${escapeHtml(getGraphEdgeTypeLabel(edgeData.type))}</span>
          </div>
        </div>
      </div>
      <div class="rg-edge-endpoints">
        <div>
          <div class="rg-edge-endpoint-label">${escapeHtml(t('common:researchGraph.edge.from'))}</div>
          <button type="button" class="rg-related-item-btn" data-rg-focus-node="${escapeHtml(sourceData?.id || '')}">
            <span class="rg-shape-wrap">${nodeShapeSvg(srcMeta.shape, srcMeta.color, 10)}</span>
            <span class="rg-related-label">${escapeHtml(sourceData?.label || '')}</span>
          </button>
        </div>
        <div>
          <div class="rg-edge-endpoint-label">${escapeHtml(t('common:researchGraph.edge.to'))}</div>
          <button type="button" class="rg-related-item-btn" data-rg-focus-node="${escapeHtml(targetData?.id || '')}">
            <span class="rg-shape-wrap">${nodeShapeSvg(tgtMeta.shape, tgtMeta.color, 10)}</span>
            <span class="rg-related-label">${escapeHtml(targetData?.label || '')}</span>
          </button>
        </div>
      </div>
      ${userLinkEditorHtml}
      ${bothPapers ? `
        <div class="rg-detail-section">
          <button type="button" id="rg-edge-compare-btn" class="rg-detail-open-btn">${icon('compare', 13)}<span>${escapeHtml(t('common:researchGraph.actions.compareTwo'))}</span></button>
        </div>
      ` : ''}
    `

    $('rg-edge-compare-btn')?.addEventListener('click', () => {
      launchCompareByDocIds([sourceData.doc_id, targetData.doc_id])
    })

    $('rg-dismiss-axis-edge-btn')?.addEventListener('click', async () => {
      if (!bothPapers) return
      await handleSuggestionAction({
        sourceDocId: sourceData.doc_id,
        targetDocId: targetData.doc_id,
        action: 'dismiss',
      })
    })

    if (isSuggestedLink) {
      let chosenRel = 'related'
      detailsTarget.querySelectorAll('[data-rg-suggest-rel]').forEach(btn => {
        btn.addEventListener('click', () => {
          chosenRel = btn.dataset.rgSuggestRel || 'related'
          detailsTarget.querySelectorAll('[data-rg-suggest-rel]').forEach(b => {
            const active = b.dataset.rgSuggestRel === chosenRel
            b.classList.toggle('is-active', active)
            b.setAttribute('aria-pressed', String(active))
          })
        })
      })
      $('rg-accept-suggestion-btn')?.addEventListener('click', async () => {
        const acceptBtn = $('rg-accept-suggestion-btn')
        const dismissBtn = $('rg-dismiss-suggestion-btn')
        if (acceptBtn) acceptBtn.disabled = true
        if (dismissBtn) dismissBtn.disabled = true
        const noteVal = $('rg-suggest-note-input')?.value?.trim() || ''
        await handleSuggestionAction({
          sourceDocId: sourceData.doc_id,
          targetDocId: targetData.doc_id,
          action: 'accept',
          relation: chosenRel,
          note: noteVal,
        })
      })
      $('rg-dismiss-suggestion-btn')?.addEventListener('click', async () => {
        const acceptBtn = $('rg-accept-suggestion-btn')
        const dismissBtn = $('rg-dismiss-suggestion-btn')
        if (acceptBtn) acceptBtn.disabled = true
        if (dismissBtn) dismissBtn.disabled = true
        await handleSuggestionAction({
          sourceDocId: sourceData.doc_id,
          targetDocId: targetData.doc_id,
          action: 'dismiss',
        })
      })
    }

    if (isUserLink) {
      let editingRel = edgeData.relation || 'related'
      libraryGraphDetailPanel.querySelectorAll('[data-rg-edit-rel]').forEach(btn => {
        btn.addEventListener('click', () => {
          editingRel = btn.dataset.rgEditRel || 'related'
          libraryGraphDetailPanel.querySelectorAll('[data-rg-edit-rel]').forEach(b => {
            const active = b.dataset.rgEditRel === editingRel
            b.classList.toggle('is-active', active)
            b.setAttribute('aria-pressed', String(active))
          })
        })
      })
      $('rg-edge-save-link-btn')?.addEventListener('click', async () => {
        const saveBtn = $('rg-edge-save-link-btn')
        const delBtn = $('rg-edge-delete-link-btn')
        const noteVal = $('rg-edge-note-edit')?.value?.trim() || ''
        if (saveBtn) saveBtn.disabled = true
        if (delBtn) delBtn.disabled = true
        try {
          const res = await upsertLibraryGraphLink({
            sourceDocId: sourceData.doc_id,
            targetDocId: targetData.doc_id,
            relation: editingRel,
            note: noteVal,
          })
          const nextEdge = res.edge
          if (lastGraphData) {
            lastGraphData.edges = (lastGraphData.edges || []).filter(
              e => !(e.source === nextEdge.source && e.target === nextEdge.target && e.type === 'user_link'),
            )
            lastGraphData.edges.push(nextEdge)
            lastGraphSignature = computeGraphDataSignature(lastGraphData)
          }
          graphEngine?.upsertEdge(nextEdge)
          selectedEdge = { edgeData: nextEdge, sourceData, targetData }
          syncGraphChatContext()
          showToast(t('common:researchGraph.userLink.saved'), 'success')
        } catch (err) {
          console.error('[ResearchGraph] Failed to update user link:', err)
          showToast(t('common:researchGraph.userLink.saveError'), 'error')
        } finally {
          if (saveBtn) saveBtn.disabled = false
          if (delBtn) delBtn.disabled = false
        }
      })
      $('rg-edge-delete-link-btn')?.addEventListener('click', async () => {
        const saveBtn = $('rg-edge-save-link-btn')
        const delBtn = $('rg-edge-delete-link-btn')
        if (saveBtn) saveBtn.disabled = true
        if (delBtn) delBtn.disabled = true
        try {
          await deleteLibraryGraphLink({
            sourceDocId: sourceData.doc_id,
            targetDocId: targetData.doc_id,
          })
          if (lastGraphData) {
            lastGraphData.edges = (lastGraphData.edges || []).filter(
              e => !(e.source === edgeData.source && e.target === edgeData.target && e.type === 'user_link'),
            )
            lastGraphSignature = computeGraphDataSignature(lastGraphData)
          }
          graphEngine?.removeEdge(edgeData.source, edgeData.target, 'user_link')
          selectedEdge = null
          updateCanvasStatsChip()
          syncGraphChatContext()
          setInspectorCollapsed(true)
          showToast(t('common:researchGraph.userLink.deleted'), 'success')
        } catch (err) {
          console.error('[ResearchGraph] Failed to delete user link:', err)
          showToast(t('common:researchGraph.userLink.deleteError'), 'error')
        } finally {
          if (saveBtn) saveBtn.disabled = false
          if (delBtn) delBtn.disabled = false
        }
      })
    }
  }

  function showGraphDetailPanel(nodeData, neighborNodes = [], connectedEdges = []) {
    const detailsTarget = getDetailsContainer()
    if (!detailsTarget || !nodeData) return
    selectedNodeId = nodeData.id || null
    selectedEdge = null
    lastPathResult = null
    if (!suppressHistoryPush && nodeData.id && !nodeData.isGhost) {
      const updated = pushNavHistory(navHistory, navIndex, nodeData.id)
      navHistory = updated.history
      navIndex = updated.index
    }
    setInspectorCollapsed(false)
    updateCanvasBanner()
    syncGraphChatContext(nodeData)

    const navBarHtml = renderNavBar()
    const focusControlsHtml = renderFocusControls(nodeData)
    const askNodeBtnHtml = `<button type="button" id="rg-ask-node-ai-btn" class="rg-detail-ask-ai-btn ai-action-btn is-block">${icon('sparkles', 14)}<span>${escapeHtml(t('common:researchGraph.chat.askAboutNode'))}</span></button>`

    if (nodeData.type === 'recommendation') {
      const linkedPapers = (neighborNodes || []).filter(n => n.type === 'paper')
      const metaLine = [nodeData.venue, nodeData.year].filter(Boolean).join(' · ')
      detailsTarget.innerHTML = `
        ${navBarHtml}
        ${renderDetailHeader(nodeData)}
        ${metaLine ? `<p class="rg-detail-subtitle">${escapeHtml(metaLine)}</p>` : ''}
        ${nodeData.reason ? `<div class="rg-detail-section"><div class="rg-detail-summary-text">${formatTranslationHtml(nodeData.reason)}</div></div>` : ''}
        ${linkedPapers.length ? `<div class="rg-detail-section">${askNodeBtnHtml}</div>` : ''}
        ${nodeData.url ? `
          <div class="rg-detail-section" style="display:flex;flex-direction:column;gap:8px">
            <button type="button" id="rg-rec-import-btn" class="rg-detail-primary-btn">${icon('upload', 13)}<span>${escapeHtml(t('common:researchGraph.actions.importUrl'))}</span></button>
            <a href="${escapeHtml(nodeData.url)}" target="_blank" rel="noopener noreferrer" class="rg-detail-open-btn" style="text-decoration:none">${icon('externalLink', 13)}<span>${escapeHtml(t('common:researchGraph.actions.openExternal'))}</span></a>
          </div>
        ` : ''}
        <div class="rg-detail-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.overview.connections'))}</h5>
          ${renderRelatedNodesList(linkedPapers, '')}
        </div>
      `
      $('rg-rec-import-btn')?.addEventListener('click', async () => {
        const btn = $('rg-rec-import-btn')
        if (!btn || !nodeData.url) return
        btn.disabled = true
        btn.innerHTML = `${icon('refreshCw', 13)}<span>${escapeHtml(t('common:researchGraph.actions.importing'))}</span>`
        try {
          await importURL(nodeData.url, {
            ...getTranslationOptions(),
            documentMode: 'research',
            documentType: 'research_paper',
          })
          invalidateLibraryGetCache()
          showToast(t('common:researchGraph.actions.importSuccess', { title: nodeData.label || nodeData.url }), 'success')
        } catch (err) {
          console.error('[ResearchGraph] Failed to import recommended paper URL:', err)
          showToast(t('common:researchGraph.actions.importError'), 'error')
        } finally {
          btn.disabled = false
          btn.innerHTML = `${icon('upload', 13)}<span>${escapeHtml(t('common:researchGraph.actions.importUrl'))}</span>`
        }
      })
      return
    }

    if (nodeData.type === 'paper') {
      const relations = categorizePaperRelations(nodeData.id, neighborNodes, connectedEdges)
      const connectedPaperIds = [
        ...relations.userLinks.map(r => r.node.doc_id),
        ...relations.cites.map(r => r.node.doc_id),
        ...relations.citedBy.map(r => r.node.doc_id),
        ...relations.bibCoupling.map(r => r.node.doc_id),
        ...relations.bothAxes.map(r => r.node.doc_id),
        ...relations.sameDomain.map(r => r.node.doc_id),
        ...relations.sameMethod.map(r => r.node.doc_id),
        ...relations.sharedTopic.map(r => r.node.doc_id),
      ].filter(Boolean)
      const compareCandidateIds = [nodeData.doc_id, ...new Set(connectedPaperIds)].slice(0, COMPARE_MAX_DOCS)
      const unreadPrereqs = relations.cites.map(r => r.node).filter(n => n && !n.isRead && !n.read)
      const recentMemos = Array.isArray(nodeData.recent_memos) ? nodeData.recent_memos : []

      const prereqCalloutHtml = unreadPrereqs.length
        ? `
          <div class="rg-detail-section rg-prereq-callout">
            <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.preview.prereqHeading', { count: unreadPrereqs.length }))}</h5>
            ${renderRelatedNodesList(unreadPrereqs.map(n => ({ node: n, badge: t('common:researchGraph.preview.unreadPrereq') })), '', 4)}
          </div>
        `
        : ''

      const userLinksHtml = relations.userLinks.length
        ? `
          <div class="rg-detail-section">
            <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.userLinks', { count: relations.userLinks.length }))}</h5>
            <ul class="rg-user-link-list">
              ${relations.userLinks.map((item, idx) => `
                <li class="rg-user-link-card">
                  <div class="rg-user-link-card-top">
                    <span class="rg-user-link-rel-pill" data-rel="${escapeHtml(item.relation)}">${escapeHtml(getUserLinkRelationLabel(item.relation))}</span>
                    <button type="button" class="rg-user-link-target-btn" data-rg-focus-node="${escapeHtml(item.node.id)}">${escapeHtml(item.node.label || '')}</button>
                    <button type="button" class="rg-icon-mini-btn" data-rg-edit-user-link="${idx}" title="${escapeHtml(t('common:researchGraph.edge.title'))}">${icon('edit3', 12)}</button>
                  </div>
                  ${item.note ? `<p class="rg-user-link-note">${escapeHtml(item.note)}</p>` : ''}
                </li>
              `).join('')}
            </ul>
          </div>
        `
        : ''

      const recentMemosHtml = recentMemos.length
        ? `
          <div class="rg-detail-section">
            <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.preview.recentMemos', { count: nodeData.memo_count || recentMemos.length }))}</h5>
            <ul class="rg-memo-preview-list">
              ${recentMemos.map(m => `
                <li class="rg-memo-preview-item">
                  <div class="rg-memo-preview-body rg-markdown">${renderMemoMarkdownHtml(m.content || '')}</div>
                  ${m.page != null ? `<button type="button" class="rg-memo-jump-btn" data-rg-jump-doc="${escapeHtml(nodeData.doc_id)}" data-rg-jump-page="${m.page}">${icon('externalLink', 11)}<span>${escapeHtml(t('common:researchGraph.preview.jumpPage', { page: m.page }))}</span></button>` : ''}
                </li>
              `).join('')}
            </ul>
          </div>
        `
        : ''

      const suggestedLinksHtml = (relations.suggestedLinks || []).length
        ? `
          <div class="rg-detail-section">
            <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.suggestion.heading', { count: relations.suggestedLinks.length }))}</h5>
            <ul class="rg-suggestion-list">
              ${relations.suggestedLinks.map(item => {
                const pct = Math.round(Number(item.score || 0) * 100)
                return `
                  <li class="rg-suggestion-card">
                    <div class="rg-suggestion-pair">
                      <button type="button" class="rg-suggestion-paper-btn" data-rg-focus-node="${escapeHtml(item.node.id)}">${escapeHtml(item.node.label || '')}</button>
                    </div>
                    <div class="rg-suggestion-meta">
                      <span class="rg-suggestion-score">${escapeHtml(t('common:researchGraph.suggestion.score', { pct }))}</span>
                      ${item.reason ? `<span class="rg-suggestion-reason">${escapeHtml(item.reason)}</span>` : ''}
                    </div>
                    <div class="rg-suggestion-actions">
                      <button type="button" class="rg-suggestion-accept-btn" data-rg-accept-suggestion="${escapeHtml(nodeData.doc_id)}" data-rg-accept-target="${escapeHtml(item.node.doc_id)}" data-rg-accept-note="${escapeHtml(item.reason || '')}">${icon('link2', 11)}<span>${escapeHtml(t('common:researchGraph.suggestion.accept'))}</span></button>
                      <button type="button" class="rg-suggestion-dismiss-btn" data-rg-dismiss-suggestion="${escapeHtml(nodeData.doc_id)}" data-rg-dismiss-target="${escapeHtml(item.node.doc_id)}">${icon('x', 11)}<span>${escapeHtml(t('common:researchGraph.suggestion.dismiss'))}</span></button>
                    </div>
                  </li>
                `
              }).join('')}
            </ul>
          </div>
        `
        : ''

      const citesHtml = relations.cites.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.cites', { count: relations.cites.length }))}</h5>${renderRelatedNodesList(relations.cites.map(r => ({ node: r.node, badge: [r.relation && r.relation !== 'background' ? formatCitationRelationLabel(r.relation) : null, r.refNum != null ? `[${r.refNum}]` : null].filter(Boolean).join(' ') || null })))}</div>`
        : ''
      const citedByHtml = relations.citedBy.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.citedBy', { count: relations.citedBy.length }))}</h5>${renderRelatedNodesList(relations.citedBy.map(r => ({ node: r.node, badge: [r.relation && r.relation !== 'background' ? formatCitationRelationLabel(r.relation) : null, r.refNum != null ? `[${r.refNum}]` : null].filter(Boolean).join(' ') || null })))}</div>`
        : ''
      const bibCouplingHtml = relations.bibCoupling.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.bibCoupling', { count: relations.bibCoupling.length }))}</h5>${renderRelatedNodesList(relations.bibCoupling.map(r => ({ node: r.node, badge: r.sharedRefCount ? `${r.sharedRefCount} refs` : null })))}</div>`
        : ''
      const bothAxesHtml = relations.bothAxes.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.bothAxes', { count: relations.bothAxes.length }))}</h5>${renderRelatedNodesList(relations.bothAxes.map(r => ({ node: r.node, badge: [r.domain, r.method].filter(Boolean).join(' · ') || null })))}</div>`
        : ''
      const sameDomainHtml = relations.sameDomain.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.sameDomain', { count: relations.sameDomain.length }))}</h5>${renderRelatedNodesList(relations.sameDomain.map(r => ({ node: r.node, badge: r.domain || null })))}</div>`
        : ''
      const sameMethodHtml = relations.sameMethod.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.sameMethod', { count: relations.sameMethod.length }))}</h5>${renderRelatedNodesList(relations.sameMethod.map(r => ({ node: r.node, badge: r.method || null })))}</div>`
        : ''
      const sharedTopicHtml = relations.sharedTopic.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.sharedTopic', { count: relations.sharedTopic.length }))}</h5>${renderRelatedNodesList(relations.sharedTopic.map(r => ({ node: r.node, badge: r.topic || null })))}</div>`
        : ''
      const conceptsHtml = relations.concepts.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.concepts', { count: relations.concepts.length }))}</h5>${renderRelatedNodesList(relations.concepts)}</div>`
        : ''
      const tagsHtml = relations.tags.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.tags', { count: relations.tags.length }))}</h5>${renderRelatedNodesList(relations.tags.map(r => ({ node: r.node, badge: getGraphTagRoleLabel(r.role) })))}</div>`
        : ''
      const satellites = [...relations.notes, ...relations.figures]
      const satellitesHtml = satellites.length
        ? `<div class="rg-detail-section"><h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.relation.notesAndFigures', { count: satellites.length }))}</h5>${renderRelatedNodesList(satellites)}</div>`
        : ''

      detailsTarget.innerHTML = `
        ${navBarHtml}
        ${renderDetailHeader(nodeData)}
        ${focusControlsHtml}
        <div class="rg-detail-actions">
          <button type="button" id="rg-open-paper-btn" class="rg-detail-primary-btn rg-flex-grow">${icon('externalLink', 13)}<span>${escapeHtml(t('common:legacy.ui.0110'))}</span></button>
          <button type="button" id="rg-chat-paper-btn" class="rg-detail-icon-btn" title="${escapeHtml(t('common:researchGraph.actions.aiChat'))}" aria-label="${escapeHtml(t('common:researchGraph.actions.aiChat'))}">${icon('messageCircle', 15)}</button>
          <button type="button" id="rg-add-link-btn" class="rg-detail-icon-btn" title="${escapeHtml(t('common:researchGraph.userLink.addFromPaper'))}" aria-label="${escapeHtml(t('common:researchGraph.userLink.addFromPaper'))}">${icon('link2', 15)}</button>
          <button type="button" id="rg-fav-paper-btn" class="rg-detail-icon-btn" title="${escapeHtml(t('common:researchGraph.legend.statusFavorite'))}" aria-label="${escapeHtml(t('common:researchGraph.legend.statusFavorite'))}">${icon('star', 15)}</button>
        </div>
        ${askNodeBtnHtml}
        ${connectedPaperIds.length > 0 ? `
          <button type="button" id="rg-paper-whiteboard-btn" class="rg-detail-open-btn" style="margin-bottom:10px">${icon('whiteboard', 13)}<span>${escapeHtml(t('common:researchGraph.actions.openWhiteboard', { count: new Set(connectedPaperIds).size }))}</span></button>
        ` : ''}
        ${compareCandidateIds.length >= COMPARE_MIN_DOCS ? `
          <button type="button" id="rg-paper-compare-btn" class="rg-detail-open-btn" style="margin-bottom:10px">${icon('compare', 13)}<span>${escapeHtml(t('common:researchGraph.actions.compareConnected', { count: compareCandidateIds.length }))}</span></button>
        ` : ''}
        ${renderMyActivityCard(nodeData)}
        ${prereqCalloutHtml}
        <div class="rg-detail-section">
          <div id="rg-detail-summary-text" class="rg-detail-summary-text">
            ${nodeData.summary ? formatTranslationHtml(nodeData.summary) : `<p class="rg-detail-loading">${escapeHtml(t('common:status.loading'))}</p>`}
          </div>
        </div>
        ${userLinksHtml}
        ${suggestedLinksHtml}
        ${recentMemosHtml}
        ${citesHtml}
        ${citedByHtml}
        ${bibCouplingHtml}
        ${bothAxesHtml}
        ${sameDomainHtml}
        ${sameMethodHtml}
        ${sharedTopicHtml}
        ${conceptsHtml}
        ${tagsHtml}
        ${satellitesHtml}
        <div class="rg-detail-section">
          <button type="button" id="kg-related-questions-btn" class="rg-detail-question-btn">${icon('messageCircle', 13)}<span>${escapeHtml(t('common:researchGraph.actions.aiChat'))} (${nodeData.question_count || 0})</span></button>
          <div id="kg-related-questions-list"></div>
        </div>
        <div class="rg-detail-section rg-detail-foot-links">
          <button type="button" id="rg-find-path-from-btn" class="rg-link-subtle-btn">${icon('gitBranch', 12)}<span>${escapeHtml(t('common:researchGraph.tools.findPathFrom'))}</span></button>
          <button type="button" id="rg-resync-paper-btn" class="rg-link-subtle-btn" data-rg-resync-doc="${escapeHtml(nodeData.doc_id)}">${icon('refreshCw', 12)}<span>${escapeHtml(t('common:researchGraph.sync.resyncPaper'))}</span></button>
          <button type="button" id="rg-more-paper-library-btn" class="rg-link-subtle-btn">${icon('bookOpen', 12)}<span>${escapeHtml(t('common:legacy.ui.0175'))}</span></button>
        </div>
      `
      bindFocusControls(nodeData)
      $('rg-fav-paper-btn')?.classList.toggle('active', isFavoriteDoc(nodeData.doc_id))
      $('rg-fav-paper-btn')?.addEventListener('click', () => {
        const nowFav = toggleFavoriteDoc(nodeData.doc_id)
        $('rg-fav-paper-btn')?.classList.toggle('active', nowFav)
        nodeData.isFavorite = nowFav
        const simData = graphEngine?.getNodeData(nodeData.id)
        if (simData) simData.isFavorite = nowFav
        graphEngine?.setColorBy(colorBy)
      })
      $('rg-chat-paper-btn')?.addEventListener('click', () => openGraphPaperChatDrawer(nodeData.doc_id))
      $('rg-add-link-btn')?.addEventListener('click', () => openPaperLinkModal({ sourceDocId: nodeData.doc_id }))
      $('rg-paper-compare-btn')?.addEventListener('click', () => launchCompareByDocIds(compareCandidateIds))
      $('rg-paper-whiteboard-btn')?.addEventListener('click', () => openWhiteboardForSeed(nodeData.doc_id))
      $('rg-open-paper-btn')?.addEventListener('click', async () => {
        if (fullscreenActive) setFullscreen(false)
        try {
          const doc = await fetchLibraryDoc(nodeData.doc_id)
          await openFromLibrary(doc)
        } catch (err) {
          console.error('[ResearchGraph] Failed to open paper:', err)
          showToast(t('common:legacy.ui.0127'), 'error')
        }
      })
      $('rg-more-paper-library-btn')?.addEventListener('click', async () => {
        if (fullscreenActive) setFullscreen(false)
        try {
          const doc = await fetchLibraryDoc(nodeData.doc_id)
          openLibraryDetailPanel(doc)
        } catch (err) {
          console.error('[ResearchGraph] Failed to open library detail panel:', err)
          showToast(t('common:legacy.ui.0115'), 'error')
        }
      })
      libraryGraphDetailPanel.querySelectorAll('[data-rg-edit-user-link]').forEach(btn => {
        btn.addEventListener('click', () => {
          const item = relations.userLinks[Number(btn.dataset.rgEditUserLink)]
          if (!item) return
          const srcNode = graphEngine?.getNodeData(item.edge.source)
          const tgtNode = graphEngine?.getNodeData(item.edge.target)
          if (srcNode && tgtNode) showGraphEdgeDetailPanel(item.edge, srcNode, tgtNode)
        })
      })
      if (!nodeData.summary) {
        ;(async () => {
          const summaryEl = $('rg-detail-summary-text')
          if (!summaryEl) return
          try {
            const targetLang = getTranslationOptions().targetLang
            const primer = await fetchPrimer(nodeData.doc_id, targetLang)
            if (selectedNodeId !== nodeData.id) return
            const text = adaptiveBriefingSummary(primer) || primer.hook || primer.feynman || primer.lineage || ''
            summaryEl.innerHTML = text
              ? formatTranslationHtml(text)
              : `<p class="rg-detail-empty">—</p>`
          } catch {
            if (selectedNodeId === nodeData.id) {
              summaryEl.innerHTML = `<p class="rg-detail-empty">—</p>`
            }
          }
        })()
      }
    } else if (nodeData.type === 'tag' || nodeData.type === 'concept') {
      const groupPapers = (neighborNodes || []).filter(n => n.type === 'paper')
      const compareDocIds = groupPapers.map(p => p.doc_id).filter(Boolean).slice(0, COMPARE_MAX_DOCS)
      const subText = nodeData.type === 'tag'
        ? getGraphTagRoleLabel(nodeData.role)
        : (nodeData.kind || '')
      const similarConcepts = nodeData.type === 'concept'
        ? (neighborNodes || []).filter(n => n.type === 'concept')
        : []

      detailsTarget.innerHTML = `
        ${navBarHtml}
        ${renderDetailHeader(nodeData)}
        ${focusControlsHtml}
        ${subText ? `<p class="rg-detail-subtitle">${escapeHtml(subText)}</p>` : ''}
        ${groupPapers.length ? `<div class="rg-detail-section">${askNodeBtnHtml}</div>` : ''}
        ${compareDocIds.length >= COMPARE_MIN_DOCS ? `
          <div class="rg-detail-section">
            <button type="button" id="rg-group-compare-btn" class="rg-detail-primary-btn">${icon('compare', 13)}<span>${escapeHtml(t('common:researchGraph.actions.comparePapers', { count: compareDocIds.length }))}</span></button>
          </div>
        ` : ''}
        <div class="rg-detail-section">
          <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.overview.papers'))} (${groupPapers.length})</h5>
          ${renderRelatedNodesList(groupPapers.map(p => ({ node: p, badge: p.isRead ? t('common:researchGraph.legend.statusRead') : t('common:researchGraph.legend.statusUnread') })), '')}
        </div>
        ${similarConcepts.length ? `
          <div class="rg-detail-section">
            <h5 class="rg-detail-section-title">${escapeHtml(t('common:researchGraph.edgeType.similar_to'))} (${similarConcepts.length})</h5>
            ${renderRelatedNodesList(similarConcepts, '')}
          </div>
        ` : ''}
        ${nodeData.type === 'concept' ? `
          <div class="rg-detail-section">
            <button type="button" id="kg-related-questions-btn" class="rg-detail-question-btn">${icon('messageCircle', 13)}<span>${escapeHtml(t('common:researchGraph.actions.aiChat'))} (${nodeData.question_count || 0})</span></button>
            <div id="kg-related-questions-list"></div>
          </div>
        ` : ''}
        <div class="rg-detail-section">
          <button type="button" id="rg-find-path-from-btn" class="rg-link-subtle-btn">${icon('gitBranch', 12)}<span>${escapeHtml(t('common:researchGraph.tools.findPathFrom'))}</span></button>
        </div>
      `
      bindFocusControls(nodeData)
      $('rg-group-compare-btn')?.addEventListener('click', () => launchCompareByDocIds(compareDocIds))
    } else if (nodeData.type === 'note') {
      const noteBody = nodeData.content || nodeData.label || ''
      const pageSubtitle = nodeData.page != null
        ? `<p class="rg-detail-subtitle">${escapeHtml(t('common:researchGraph.note.pageLabel', { page: nodeData.page }))}</p>`
        : ''
      detailsTarget.innerHTML = `
        ${navBarHtml}
        ${renderDetailHeader(nodeData, t('common:researchGraph.nodeType.note'))}
        ${focusControlsHtml}
        ${pageSubtitle}
        <div class="rg-detail-note-text rg-markdown">${renderMemoMarkdownHtml(noteBody)}</div>
        ${nodeData.doc_id ? `<div class="rg-detail-section">${askNodeBtnHtml}</div>` : ''}
        ${nodeData.doc_id ? `<button type="button" id="rg-note-open-paper-btn" class="rg-detail-primary-btn">${icon('externalLink', 14)}<span>${escapeHtml(t('common:legacy.ui.0110'))}</span></button>` : ''}
      `
      bindFocusControls(nodeData)
      $('rg-note-open-paper-btn')?.addEventListener('click', async () => {
        if (fullscreenActive) setFullscreen(false)
        if (nodeData.page != null) {
          await openAnnotationTarget({ id: nodeData.doc_id }, nodeData.page)
          return
        }
        try {
          const doc = await fetchLibraryDoc(nodeData.doc_id)
          await openFromLibrary(doc)
        } catch (err) {
          console.error('[ResearchGraph] Failed to open paper from note:', err)
          showToast(t('common:legacy.ui.0127'), 'error')
        }
      })
    } else if (nodeData.type === 'figure') {
      const captionHtml = nodeData.caption
        ? `<p class="rg-detail-figure-caption">${renderBoldText(nodeData.caption)}</p>`
        : ''
      const hasCrop = nodeData.doc_id != null && nodeData.index != null
      detailsTarget.innerHTML = `
        ${navBarHtml}
        ${renderDetailHeader(nodeData)}
        ${focusControlsHtml}
        ${hasCrop ? `<img id="kg-figure-img" class="rg-detail-figure-img primer-figure-img" alt="${escapeHtml(nodeData.label || '')}">` : ''}
        ${captionHtml}
        ${nodeData.doc_id ? `<div class="rg-detail-section">${askNodeBtnHtml}</div>` : ''}
      `
      bindFocusControls(nodeData)
      const figureImg = $('kg-figure-img')
      if (figureImg) {
        figureImg.addEventListener('error', () => {
          figureImg.replaceWith(Object.assign(document.createElement('p'), {
            textContent: t('common:researchGraph.gaps.error'),
            className: 'rg-detail-empty',
          }))
        })
        figureImg.src = `/api/library/${encodeURIComponent(nodeData.doc_id)}/figure-image/${encodeURIComponent(nodeData.index)}`
        if (nodeData.page != null) {
          figureImg.addEventListener('click', () => {
            if (fullscreenActive) setFullscreen(false)
            openAnnotationTarget({ id: nodeData.doc_id }, nodeData.page)
          })
        }
      }
    }

    const questionsBtn = $('kg-related-questions-btn')
    if (questionsBtn) {
      questionsBtn.addEventListener('click', async () => {
        const listEl = $('kg-related-questions-list')
        if (!listEl) return
        listEl.innerHTML = `<p class="rg-detail-loading">${escapeHtml(t('common:status.loading'))}</p>`
        try {
          const { questions } = await fetchGraphNodeQuestions(nodeData.id)
          listEl.innerHTML = renderRelatedQuestionsList(questions, nodeData.type === 'paper' ? nodeData.doc_id : null)
        } catch {
          listEl.innerHTML = `<p class="rg-detail-error">${icon('alertTriangle', 15, 'aria-hidden="true"')} ${escapeHtml(t('common:researchGraph.gaps.error'))}</p>`
        }
      })
    }
  }

  // ── Non-destructive background pending polling ────────────────────────────
  function isUserActivelyExploring() {
    const hasSearch = Boolean(libraryGraphSearchInput?.value.trim())
    return Boolean(
      activeSubView !== 'graph' ||
      fullscreenActive ||
      selectedNodeId ||
      selectedEdge ||
      lastPathResult ||
      pathFinderMode ||
      localGraphActive ||
      Boolean(perspectiveSubgraph) ||
      connectMode ||
      settingsOpen ||
      pendingLinkModalState ||
      multiSelectedPapers.length > 0 ||
      gapsOverlayActive ||
      (!inspectorCollapsed && inspectorTab === 'chat') ||
      Boolean(graphChatActiveStream) ||
      hasSearch ||
      folderFilter !== 'all' ||
      tagFilter !== 'all' ||
      unreadOnly,
    )
  }

  function renderPendingBanner() {
    if (!libraryGraphPendingBanner) return
    if (activeSubView !== 'graph') {
      libraryGraphPendingBanner.classList.add('hidden')
      libraryGraphPendingBanner.classList.remove('is-ready')
      return
    }
    if (pendingDataReady) {
      libraryGraphPendingBanner.classList.remove('hidden')
      libraryGraphPendingBanner.classList.add('is-ready')
      libraryGraphPendingBanner.innerHTML = `
        <span>${escapeHtml(t('common:researchGraph.pending.ready'))}</span>
        <button type="button" id="rg-apply-pending-btn" class="rg-canvas-banner-btn">${escapeHtml(t('common:researchGraph.pending.apply'))}</button>
      `
      $('rg-apply-pending-btn')?.addEventListener('click', () => {
        const nextData = pendingDataReady
        pendingDataReady = null
        render({ preloadedData: nextData, fresh: true })
      })
      return
    }
    if (pendingDocCount > 0) {
      libraryGraphPendingBanner.classList.remove('hidden', 'is-ready')
      libraryGraphPendingBanner.textContent = t('common:researchGraph.pending.preparing', { count: pendingDocCount })
      return
    }
    libraryGraphPendingBanner.classList.add('hidden')
    libraryGraphPendingBanner.classList.remove('is-ready')
  }

  function schedulePendingPoll(delayMs = 5000) {
    if (pollTimeout) {
      clearTimeout(pollTimeout)
      pollTimeout = null
    }
    const epoch = requestEpoch
    pollTimeout = setTimeout(async () => {
      pollTimeout = null
      if (epoch !== requestEpoch || isMinimalUi() || !isWorkspacePageVisible('graph')) return
      try {
        const nextData = await fetchLibraryGraph({ fresh: true })
        if (epoch !== requestEpoch || isMinimalUi() || !isWorkspacePageVisible('graph')) return
        pollErrorStreak = 0
        const nextPending = [
          ...new Set([
            ...(nextData.pending_docs || []),
            ...(nextData.pending_tag_docs || []),
            ...(nextData.pending_relation_docs || []),
          ]),
        ]
        pendingDocCount = nextPending.length
        const nextSig = computeGraphDataSignature(nextData)
        if (nextSig !== lastGraphSignature) {
          if (isUserActivelyExploring()) {
            pendingDataReady = nextData
            renderPendingBanner()
          } else {
            await render({ preloadedData: nextData })
            return
          }
        } else {
          renderPendingBanner()
        }
        if (nextPending.length > 0 && epoch === requestEpoch) schedulePendingPoll()
      } catch (err) {
        console.error('[ResearchGraph] Background pending poll failed:', err)
        if (epoch !== requestEpoch || isMinimalUi() || !isWorkspacePageVisible('graph') || pendingDocCount <= 0) return
        pollErrorStreak += 1
        if (pollErrorStreak <= 5) {
          schedulePendingPoll(5000 * Math.min(6, pollErrorStreak + 1))
        }
      }
    }, delayMs)
  }

  function stop() {
    requestEpoch += 1
    pollErrorStreak = 0
    abortGraphChatStream({ keepPartial: true, notify: false })
    setSettingsOpen(false)
    closePaperLinkModal()
    if (fullscreenActive) setFullscreen(false)
    if (pollTimeout) {
      clearTimeout(pollTimeout)
      pollTimeout = null
    }
  }

  // ── Mount Obsidian Full-Canvas DOM Shell (once) ────────────────────────────
  function ensureLayout() {
    if (layoutReady) return
    if (!libraryGraphView || !libraryGraphRow || !libraryGraphCanvas || !libraryGraphDetailPanel || !libraryGraphSearchInput) return
    layoutReady = true

    ;[[libraryGraphViewToggleGraph, 'network'], [libraryGraphViewToggleHeatmap, 'grid']].forEach(([btn, iconName]) => {
      if (btn) btn.innerHTML = `${icon(iconName, 13)}<span>${btn.textContent}</span>`
    })
    const tabsRow = libraryGraphViewToggleGraph?.parentElement
    if (tabsRow) {
      tabsRow.classList.add('rg-view-tabs')
      bindSlidingIndicator(tabsRow, { itemSelector: '.library-tab-btn', variant: 'pill' })
    }
    if (libraryHeatmapList) enableAutoAnimate(libraryHeatmapList)
    if (libraryRecommendationsList) enableAutoAnimate(libraryRecommendationsList)

    // Tuck legacy outer toolbar cleanly out of the way — our floating HUD replaces it inside the full-bleed canvas!
    const legacyToolbar = libraryGraphSearchInput.closest('.rg-toolbar')
    if (legacyToolbar) legacyToolbar.classList.add('rg-legacy-toolbar-hidden')

    libraryGraphRow.classList.add('rg-obsidian-stage')
    libraryGraphRow.classList.toggle('rg-inspector-collapsed', inspectorCollapsed)

    const canvasWrap = document.createElement('div')
    canvasWrap.className = 'rg-canvas-wrap'
    libraryGraphRow.insertBefore(canvasWrap, libraryGraphCanvas)
    libraryGraphCanvas.removeAttribute('style')
    libraryGraphCanvas.classList.add('rg-canvas')
    canvasWrap.appendChild(libraryGraphCanvas)

    // Top-Left Floating HUD: Lens Pills + Compact Search + Active Status Banner
    const hudTopLeft = document.createElement('div')
    hudTopLeft.className = 'rg-hud-top-left'

    const lensBar = document.createElement('div')
    lensBar.className = 'rg-lens-bar'
    lensBar.setAttribute('role', 'group')
    lensBar.innerHTML = GRAPH_LENS_ORDER.map(lens => `
      <button type="button" class="rg-lens-btn${lens === activeLens ? ' is-active' : ''}" data-rg-lens="${lens}" aria-pressed="${lens === activeLens}">
        ${escapeHtml(RG_LENS_LABELS[lens]())}
      </button>
    `).join('')
    lensBar.querySelectorAll('[data-rg-lens]').forEach(btn => {
      btn.addEventListener('click', () => applyLens(btn.dataset.rgLens))
    })
    hudTopLeft.appendChild(lensBar)

    const searchWrap = document.createElement('div')
    searchWrap.className = 'rg-search-wrap rg-hud-search'
    searchWrap.innerHTML = icon('search', 15)
    libraryGraphSearchInput.removeAttribute('style')
    libraryGraphSearchInput.className = 'rg-search-input'
    searchWrap.appendChild(libraryGraphSearchInput)

    const searchControls = document.createElement('div')
    searchControls.id = 'rg-search-controls'
    searchControls.className = 'rg-search-controls hidden'
    searchControls.innerHTML = `
      <span id="rg-search-count" class="rg-search-count">0/0</span>
      <button type="button" id="rg-search-subgraph-btn" class="rg-search-icon-btn" aria-pressed="false" title="${escapeHtml(t('common:researchGraph.perspective.toggleTooltip'))}" aria-label="${escapeHtml(t('common:researchGraph.perspective.toggleTooltip'))}">${icon('filter', 13)}</button>
      <button type="button" id="rg-search-prev-btn" class="rg-search-icon-btn" title="${escapeHtml(t('common:researchGraph.search.prev'))}" aria-label="${escapeHtml(t('common:researchGraph.search.prev'))}">${icon('chevronUp', 13)}</button>
      <button type="button" id="rg-search-next-btn" class="rg-search-icon-btn" title="${escapeHtml(t('common:researchGraph.search.next'))}" aria-label="${escapeHtml(t('common:researchGraph.search.next'))}">${icon('chevronDown', 13)}</button>
      <button type="button" id="rg-search-clear-btn" class="rg-search-icon-btn" title="${escapeHtml(t('common:researchGraph.search.clear'))}" aria-label="${escapeHtml(t('common:researchGraph.search.clear'))}">${icon('x', 13)}</button>
    `
    searchWrap.appendChild(searchControls)

    const searchDropdown = document.createElement('div')
    searchDropdown.id = 'rg-search-dropdown'
    searchDropdown.className = 'rg-search-dropdown hidden'
    searchDropdown.setAttribute('role', 'listbox')
    searchWrap.appendChild(searchDropdown)
    hudTopLeft.appendChild(searchWrap)

    const canvasBanner = document.createElement('div')
    canvasBanner.id = 'rg-canvas-banner'
    canvasBanner.className = 'rg-canvas-banner hidden'
    hudTopLeft.appendChild(canvasBanner)
    canvasWrap.appendChild(hudTopLeft)

    // Top-Right Floating HUD: Connect + Ask AI + Settings Gear + Overview Drawer Toggle
    const hudTopRight = document.createElement('div')
    hudTopRight.className = 'rg-hud-top-right'
    hudTopRight.innerHTML = `
      <button type="button" id="rg-connect-mode-btn" class="rg-hud-pill-btn" aria-pressed="false" title="${escapeHtml(t('common:researchGraph.userLink.connectTooltip'))}">${icon('link2', 14)}<span>${escapeHtml(t('common:researchGraph.userLink.connectBtn'))}</span></button>
      <button type="button" id="rg-ask-ai-btn" class="rg-hud-pill-btn ai-action-btn" aria-pressed="false" title="${escapeHtml(t('common:researchGraph.chat.hudTooltip'))}">${icon('sparkles', 14)}<span>${escapeHtml(t('common:researchGraph.chat.hudBtn'))}</span></button>
      <button type="button" id="rg-settings-toggle-btn" class="rg-hud-icon-btn" aria-expanded="false" aria-controls="rg-settings-popover" title="${escapeHtml(t('common:researchGraph.settings.title'))}" aria-label="${escapeHtml(t('common:researchGraph.settings.title'))}">${icon('settings', 16)}</button>
      <button type="button" id="rg-inspector-toggle-btn" class="rg-hud-icon-btn" aria-expanded="false" title="${escapeHtml(t('common:researchGraph.inspector.expand'))}" aria-label="${escapeHtml(t('common:researchGraph.inspector.expand'))}">${icon('panelRight', 16)}</button>
    `
    canvasWrap.appendChild(hudTopRight)

    // Floating Obsidian Settings Popover
    const settingsPop = document.createElement('div')
    settingsPop.id = 'rg-settings-popover'
    settingsPop.className = 'rg-settings-popover hidden'
    canvasWrap.appendChild(settingsPop)

    // Bottom-Left Hover Quick-Preview Card + Quiet Stats Chip
    const hoverPreview = document.createElement('div')
    hoverPreview.id = 'rg-hover-preview'
    hoverPreview.className = 'rg-hover-preview hidden'
    hoverPreview.setAttribute('aria-live', 'polite')
    canvasWrap.appendChild(hoverPreview)

    const statsChip = document.createElement('div')
    statsChip.id = 'rg-canvas-stats'
    statsChip.className = 'rg-canvas-stats'
    canvasWrap.appendChild(statsChip)

    // Bottom-Center Multi-Select Bar
    const selectionBar = document.createElement('div')
    selectionBar.id = 'rg-selection-bar'
    selectionBar.className = 'rg-selection-bar hidden'
    canvasWrap.appendChild(selectionBar)

    // Bottom-Right Compact Zoom Pill
    const zoomControls = document.createElement('div')
    zoomControls.className = 'rg-zoom-controls'
    zoomControls.innerHTML = `
      <button type="button" id="rg-zoom-out-btn" class="rg-zoom-btn" title="${escapeHtml(t('common:researchGraph.zoom.out'))}" aria-label="${escapeHtml(t('common:researchGraph.zoom.out'))}">${RG_ZOOM_OUT_SVG}</button>
      <span id="rg-zoom-readout" class="rg-zoom-readout">100%</span>
      <button type="button" id="rg-zoom-in-btn" class="rg-zoom-btn" title="${escapeHtml(t('common:researchGraph.zoom.in'))}" aria-label="${escapeHtml(t('common:researchGraph.zoom.in'))}">${RG_ZOOM_IN_SVG}</button>
      <button type="button" id="rg-zoom-fit-btn" class="rg-zoom-btn" title="${escapeHtml(t('common:researchGraph.zoom.fit'))}" aria-label="${escapeHtml(t('common:researchGraph.zoom.fit'))}">${icon('target', 14)}</button>
      <button type="button" id="rg-export-png-btn" class="rg-zoom-btn" title="${escapeHtml(t('common:researchGraph.tools.exportPng'))}" aria-label="${escapeHtml(t('common:researchGraph.tools.exportPng'))}">${icon('download', 14)}</button>
      <button type="button" id="rg-fullscreen-btn" class="rg-zoom-btn" title="${escapeHtml(t('common:researchGraph.tools.fullscreen'))}" aria-label="${escapeHtml(t('common:researchGraph.tools.fullscreen'))}" aria-pressed="false">${icon('expand', 14)}</button>
    `
    canvasWrap.appendChild(zoomControls)

    // Inline User Paper Link Modal
    const linkModal = document.createElement('div')
    linkModal.id = 'rg-link-modal'
    linkModal.className = 'rg-link-modal hidden'
    canvasWrap.appendChild(linkModal)
    linkModal.addEventListener('click', (e) => {
      if (e.target === linkModal) closePaperLinkModal()
    })

    // Right Slide-Over Inspector (Details + Graph AI Q&A two-tab shell)
    libraryGraphDetailPanel.removeAttribute('style')
    libraryGraphDetailPanel.className = 'rg-detail-panel rg-obsidian-inspector'
    libraryGraphDetailPanel.innerHTML = `
      <div class="rg-inspector-mode-bar">
        <div class="rg-inspector-tabs" role="tablist">
          <button type="button" role="tab" id="rg-inspector-tab-details" class="rg-inspector-tab-btn is-active" data-rg-inspector-tab="details" aria-selected="true">${escapeHtml(t('common:researchGraph.inspector.detailsTab'))}</button>
          <button type="button" role="tab" id="rg-inspector-tab-chat" class="rg-inspector-tab-btn" data-rg-inspector-tab="chat" aria-selected="false">${icon('sparkles', 12)}<span>${escapeHtml(t('common:researchGraph.inspector.chatTab'))}</span></button>
        </div>
        <button type="button" id="rg-inspector-close-btn" class="rg-icon-mini-btn" title="${escapeHtml(t('common:researchGraph.inspector.close'))}" aria-label="${escapeHtml(t('common:researchGraph.inspector.close'))}">${icon('x', 15)}</button>
      </div>
      <div id="rg-inspector-details-pane" class="rg-inspector-pane rg-inspector-details-pane" role="tabpanel" aria-labelledby="rg-inspector-tab-details"></div>
      <div id="rg-inspector-chat-pane" class="rg-inspector-pane rg-inspector-chat-pane hidden" role="tabpanel" aria-labelledby="rg-inspector-tab-chat">
        <div id="rg-chat-context-card" class="rg-chat-context-card"></div>
        <div id="rg-chat-messages" class="rg-chat-messages"></div>
        <div class="rg-chat-composer">
          <div class="rg-chat-input-box">
            <textarea id="rg-chat-input" class="rg-chat-textarea" rows="1" placeholder="${escapeHtml(t('common:researchGraph.chat.placeholderOverview'))}"></textarea>
            <div class="rg-chat-input-footer chat-input-footer" data-slot="prompt-input-toolbar">
              <div id="rg-chat-provider"></div>
              <button type="button" id="rg-chat-send-btn" class="chat-send-btn rg-chat-send-btn" data-state="idle" title="${escapeHtml(t('chat:composer.send') || 'Send')}" aria-label="${escapeHtml(t('chat:composer.send') || 'Send')}">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    `
    inspectorDetailsPane = $('rg-inspector-details-pane')
    inspectorChatPane = $('rg-inspector-chat-pane')
    const rgChatProviderEl = $('rg-chat-provider')
    if (rgChatProviderEl && typeof mountChatModelPicker === 'function') {
      mountChatModelPicker(rgChatProviderEl)
    }
    const rgChatMessagesEl = $('rg-chat-messages')
    if (rgChatMessagesEl && installCodeCopy) installCodeCopy(rgChatMessagesEl)

    $('rg-inspector-tab-details')?.addEventListener('click', () => setInspectorTab('details'))
    $('rg-inspector-tab-chat')?.addEventListener('click', () => setInspectorTab('chat', { focusInput: true }))

    const rgChatInput = $('rg-chat-input')
    if (rgChatInput) {
      rgChatInput.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
          event.preventDefault()
          sendGraphChatMessage()
        }
      })
      rgChatInput.addEventListener('input', () => {
        rgChatInput.style.height = 'auto'
        rgChatInput.style.height = `${Math.min(132, rgChatInput.scrollHeight)}px`
      })
    }
    $('rg-chat-send-btn')?.addEventListener('click', () => {
      if (graphChatActiveStream) {
        abortGraphChatStream({ keepPartial: true, notify: true })
        renderGraphChatContextCard()
        renderGraphChatMessages()
        $('rg-chat-input')?.focus()
      } else {
        sendGraphChatMessage()
      }
    })
    rgChatMessagesEl?.addEventListener('click', (event) => {
      const starterBtn = event.target.closest('[data-rg-chat-starter]')
      if (starterBtn && !graphChatActiveStream) {
        sendGraphChatMessage(starterBtn.dataset.rgChatStarter || '')
      }
    })

    // Keep legacy recommendation panel tucked neatly below tabs if expanded
    if (libraryRecommendationsBtn) {
      libraryRecommendationsBtn.addEventListener('click', async () => {
        if (cachedRecommendations && cachedRecommendations.length > 0) {
          isRecommendationsExpanded = !isRecommendationsExpanded
          updateRecommendationsUI()
        } else {
          await runRecommendationsFetch({ force: false })
        }
      })
    }

    // Bind HUD & Search Controls
    $('rg-connect-mode-btn')?.addEventListener('click', () => setConnectMode(!connectMode))
    $('rg-ask-ai-btn')?.addEventListener('click', () => {
      if (!inspectorCollapsed && inspectorTab === 'chat') {
        setInspectorCollapsed(true)
        return
      }
      setInspectorCollapsed(false)
      setInspectorTab('chat', { focusInput: true })
    })
    $('rg-settings-toggle-btn')?.addEventListener('click', (e) => {
      e.stopPropagation()
      setSettingsOpen(!settingsOpen)
    })
    $('rg-inspector-toggle-btn')?.addEventListener('click', () => setInspectorCollapsed(!inspectorCollapsed))
    $('rg-zoom-in-btn')?.addEventListener('click', () => graphEngine?.zoomBy(1.26))
    $('rg-zoom-out-btn')?.addEventListener('click', () => graphEngine?.zoomBy(1 / 1.26))
    $('rg-zoom-fit-btn')?.addEventListener('click', () => graphEngine?.fitToView({ animate: true }))
    $('rg-export-png-btn')?.addEventListener('click', () => {
      const dataUrl = graphEngine?.exportPng?.()
      if (!dataUrl) return
      const link = document.createElement('a')
      link.href = dataUrl
      link.download = 'easypaper-research-graph.png'
      document.body.appendChild(link)
      link.click()
      link.remove()
    })
    $('rg-fullscreen-btn')?.addEventListener('click', () => setFullscreen(!fullscreenActive))

    $('rg-search-subgraph-btn')?.addEventListener('click', () => {
      if (perspectiveSubgraph) {
        setPerspectiveSubgraph(null)
        return
      }
      if (!lastGraphData || searchMatchIds.length === 0) return
      const subIds = computeSearchSubgraph(lastGraphData.nodes, lastGraphData.edges, searchMatchIds)
      if (subIds.size > 0) {
        $('rg-search-dropdown')?.classList.add('hidden')
        setPerspectiveSubgraph({
          query: libraryGraphSearchInput?.value.trim() || '',
          nodeIds: subIds,
        })
      }
    })
    $('rg-search-prev-btn')?.addEventListener('click', () => {
      const prevIdx = searchMatchIndex < 0 ? searchMatchIds.length - 1 : searchMatchIndex - 1
      focusSearchMatchAt(prevIdx, { openDropdown: false })
    })
    $('rg-search-next-btn')?.addEventListener('click', () => {
      const nextIdx = searchMatchIndex < 0 ? 0 : searchMatchIndex + 1
      focusSearchMatchAt(nextIdx, { openDropdown: false })
    })
    $('rg-search-clear-btn')?.addEventListener('click', () => clearSearch())
    searchDropdown.addEventListener('click', (event) => {
      const pickBtn = event.target.closest('[data-rg-search-pick]')
      if (!pickBtn) return
      searchMatchIndex = Number(pickBtn.dataset.rgSearchIdx || 0)
      updateSearchControlsUI({ openDropdown: false })
      focusNodeById(pickBtn.dataset.rgSearchPick)
    })

    libraryGraphSearchInput.addEventListener('input', () => {
      clearTimeout(searchTimer)
      const query = libraryGraphSearchInput.value.trim()
      if (!query) {
        clearSearch()
        return
      }
      const reqSeq = ++searchRequestSeq
      searchTimer = setTimeout(async () => {
        if (!graphEngine || reqSeq !== searchRequestSeq) return
        try {
          const result = await searchGraphNodes(query)
          if (reqSeq !== searchRequestSeq || libraryGraphSearchInput.value.trim() !== query) return
          if (!graphEngine || graphEngine.destroyed()) return
          const nodeIds = [
            ...(result.paper || []),
            ...(result.concept || []),
            ...(result.tag || []),
            ...(result.note || []),
            ...(result.figure || []),
          ].filter(id => Boolean(graphEngine?.getNodeData(id)))
          searchMatchIds = [...new Set(nodeIds)]
          searchMatchIndex = -1
          graphEngine.setSearchMatches(searchMatchIds)
          if (perspectiveSubgraph && lastGraphData && searchMatchIds.length > 0) {
            const subIds = computeSearchSubgraph(lastGraphData.nodes, lastGraphData.edges, searchMatchIds)
            if (subIds.size > 0) {
              setPerspectiveSubgraph({
                query: libraryGraphSearchInput?.value.trim() || '',
                nodeIds: subIds,
              })
            }
          }
          updateSearchControlsUI({ openDropdown: !perspectiveSubgraph })
        } catch (err) {
          if (reqSeq !== searchRequestSeq) return
          console.error('[ResearchGraph] Search failed:', err)
        }
      }, 240)
    })
    libraryGraphSearchInput.addEventListener('focus', () => {
      if (libraryGraphSearchInput.value.trim()) updateSearchControlsUI({ openDropdown: true })
    })
    libraryGraphSearchInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        const dropdown = $('rg-search-dropdown')
        if (dropdown && !dropdown.classList.contains('hidden')) {
          dropdown.classList.add('hidden')
          event.stopPropagation()
        }
        return
      }
      if (event.key !== 'Enter' || !graphEngine || searchMatchIds.length === 0) return
      event.preventDefault()
      const nextIdx = event.shiftKey
        ? (searchMatchIndex <= 0 ? searchMatchIds.length - 1 : searchMatchIndex - 1)
        : (searchMatchIndex < 0 ? 0 : searchMatchIndex + 1)
      focusSearchMatchAt(nextIdx, { openDropdown: false })
    })

    // Delegated Inspector clicks
    libraryGraphDetailPanel.addEventListener('click', async (event) => {
      if (event.target.closest('#rg-inspector-close-btn')) {
        setInspectorCollapsed(true)
        return
      }
      if (event.target.closest('#rg-ask-node-ai-btn')) {
        setInspectorCollapsed(false)
        setInspectorTab('chat', { focusInput: true })
        return
      }
      const navBack = event.target.closest('#rg-nav-back-btn')
      if (navBack && navIndex > 0) {
        navIndex--
        focusNodeById(navHistory[navIndex], { recordHistory: false })
        return
      }
      const navFwd = event.target.closest('#rg-nav-fwd-btn')
      if (navFwd && navIndex < navHistory.length - 1) {
        navIndex++
        focusNodeById(navHistory[navIndex], { recordHistory: false })
        return
      }
      const crumbBtn = event.target.closest('[data-rg-nav-idx]')
      if (crumbBtn) {
        const idx = Number(crumbBtn.dataset.rgNavIdx)
        if (idx >= 0 && idx < navHistory.length) {
          navIndex = idx
          focusNodeById(navHistory[idx], { recordHistory: false })
        }
        return
      }
      const expandBtn = event.target.closest('[data-rg-expand-list]')
      if (expandBtn) {
        const wrap = expandBtn.closest('[data-rg-related-wrap]')
        if (!wrap) return
        const expanded = wrap.dataset.expanded === 'true'
        wrap.dataset.expanded = String(!expanded)
        expandBtn.setAttribute('aria-expanded', String(!expanded))
        wrap.querySelectorAll('[data-rg-overflow-item]').forEach(el => el.classList.toggle('hidden', expanded))
        const overflowCount = Number(expandBtn.dataset.overflowCount || 0)
        expandBtn.textContent = expanded
          ? t('common:researchGraph.related.showMore', { count: overflowCount })
          : t('common:researchGraph.related.showLess')
        return
      }
      const acceptSugBtn = event.target.closest('[data-rg-accept-suggestion]')
      if (acceptSugBtn) {
        acceptSugBtn.disabled = true
        await handleSuggestionAction({
          sourceDocId: acceptSugBtn.dataset.rgAcceptSuggestion,
          targetDocId: acceptSugBtn.dataset.rgAcceptTarget,
          action: 'accept',
          relation: 'related',
          note: acceptSugBtn.dataset.rgAcceptNote || '',
        })
        return
      }
      const dismissSugBtn = event.target.closest('[data-rg-dismiss-suggestion]')
      if (dismissSugBtn) {
        dismissSugBtn.disabled = true
        await handleSuggestionAction({
          sourceDocId: dismissSugBtn.dataset.rgDismissSuggestion,
          targetDocId: dismissSugBtn.dataset.rgDismissTarget,
          action: 'dismiss',
        })
        return
      }
      if (event.target.closest('[data-rg-resync-all]')) {
        await handleGraphResync(null)
        return
      }
      const resyncDocBtn = event.target.closest('[data-rg-resync-doc]')
      if (resyncDocBtn) {
        resyncDocBtn.disabled = true
        await handleGraphResync(resyncDocBtn.dataset.rgResyncDoc)
        return
      }
      const compareBtn = event.target.closest('[data-rg-compare-docs]')
      if (compareBtn) {
        const ids = (compareBtn.dataset.rgCompareDocs || '').split(',').filter(Boolean)
        launchCompareByDocIds(ids)
        return
      }
      const jumpBtn = event.target.closest('[data-rg-jump-doc]')
      if (jumpBtn) {
        const docId = jumpBtn.dataset.rgJumpDoc
        const page = Number(jumpBtn.dataset.rgJumpPage)
        if (docId && Number.isFinite(page)) {
          if (fullscreenActive) setFullscreen(false)
          await openAnnotationTarget({ id: docId }, page)
        }
        return
      }
      const chatDocBtn = event.target.closest('[data-rg-open-chat-doc]')
      if (chatDocBtn) {
        await openGraphPaperChatDrawer(chatDocBtn.dataset.rgOpenChatDoc)
        return
      }
      const focusBtn = event.target.closest('[data-rg-focus-node]')
      if (focusBtn) {
        focusNodeById(focusBtn.dataset.rgFocusNode)
      }
    })

    // Locale live sync
    document.addEventListener('easypaper:locale-changed', () => {
      document.querySelectorAll('[data-rg-lens]').forEach(btn => {
        const l = btn.dataset.rgLens
        if (RG_LENS_LABELS[l]) btn.textContent = RG_LENS_LABELS[l]()
      })
      const connectBtn = $('rg-connect-mode-btn')
      if (connectBtn) {
        connectBtn.innerHTML = `${icon('link2', 14)}<span>${escapeHtml(t('common:researchGraph.userLink.connectBtn'))}</span>`
        connectBtn.title = t('common:researchGraph.userLink.connectTooltip')
      }
      const askAiBtn = $('rg-ask-ai-btn')
      if (askAiBtn) {
        askAiBtn.innerHTML = `${icon('sparkles', 14)}<span>${escapeHtml(t('common:researchGraph.chat.hudBtn'))}</span>`
        askAiBtn.title = t('common:researchGraph.chat.hudTooltip')
      }
      const detailsTabBtn = $('rg-inspector-tab-details')
      if (detailsTabBtn) detailsTabBtn.textContent = t('common:researchGraph.inspector.detailsTab')
      const chatTabBtn = $('rg-inspector-tab-chat')
      if (chatTabBtn) chatTabBtn.innerHTML = `${icon('sparkles', 12)}<span>${escapeHtml(t('common:researchGraph.inspector.chatTab'))}</span>`
      const closeBtn = $('rg-inspector-close-btn')
      if (closeBtn) {
        const closeLabel = t('common:researchGraph.inspector.close')
        closeBtn.title = closeLabel
        closeBtn.setAttribute('aria-label', closeLabel)
      }
      const settingsBtn = $('rg-settings-toggle-btn')
      if (settingsBtn) {
        settingsBtn.title = t('common:researchGraph.settings.title')
        settingsBtn.setAttribute('aria-label', t('common:researchGraph.settings.title'))
      }
      setInspectorCollapsed(inspectorCollapsed)
      setFullscreen(fullscreenActive)
      ;[
        ['rg-search-subgraph-btn', 'common:researchGraph.perspective.toggleTooltip'],
        ['rg-search-prev-btn', 'common:researchGraph.search.prev'],
        ['rg-search-next-btn', 'common:researchGraph.search.next'],
        ['rg-search-clear-btn', 'common:researchGraph.search.clear'],
        ['rg-zoom-in-btn', 'common:researchGraph.zoom.in'],
        ['rg-zoom-out-btn', 'common:researchGraph.zoom.out'],
        ['rg-zoom-fit-btn', 'common:researchGraph.zoom.fit'],
        ['rg-export-png-btn', 'common:researchGraph.tools.exportPng'],
      ].forEach(([id, key]) => {
        const btn = $(id)
        if (!btn) return
        const label = t(key)
        btn.title = label
        btn.setAttribute('aria-label', label)
      })
      graphEngine?.setLabels({
        relationLabels: getAllRelationLabelsMap(),
        tierLabels: getTierLabelsMap(),
        ariaLabel: t('common:researchGraph.brief.title'),
      })
      if (settingsOpen) renderSettingsPopover()
      updateCanvasBanner()
      updateCanvasStatsChip()
      updateMultiSelectionBar()
      renderPendingBanner()
      if (lastGraphData && !inspectorCollapsed) {
        if (selectedNodeId && graphEngine) {
          const curData = graphEngine.getNodeData(selectedNodeId)
          if (curData) {
            const { neighbors, edges } = graphEngine.getNeighborsAndEdges(selectedNodeId)
            suppressHistoryPush = true
            showGraphDetailPanel(curData, neighbors, edges)
            suppressHistoryPush = false
          }
        } else if (selectedEdge) {
          showGraphEdgeDetailPanel(selectedEdge.edgeData, selectedEdge.sourceData, selectedEdge.targetData)
        } else if (lastPathResult) {
          renderPathResultInspector(lastPathResult)
        } else if (gapsOverlayActive && cachedGaps) {
          renderKnowledgeGapsInspector(collectGapNodeIds(cachedGaps).items)
        } else {
          const detailsTarget = getDetailsContainer()
          if (detailsTarget) detailsTarget.innerHTML = renderGraphDetailEmptyState(lastGraphData)
        }
        renderGraphChatContextCard()
        if (!graphChatActiveStream) renderGraphChatMessages()
        updateGraphChatPlaceholder()
      }
      onHeatmapLocaleRefresh && onHeatmapLocaleRefresh()
    })

    // Escape key handling
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || event.isComposing) return
      if (!isWorkspacePageVisible('graph')) return
      if (chatDrawerEl?.classList.contains('open') || $('lib-detail-panel')?.classList.contains('open')) return
      if (document.activeElement?.id === 'rg-chat-input') {
        document.activeElement.blur()
        return
      }
      if (pendingLinkModalState) {
        closePaperLinkModal()
      } else if (settingsOpen) {
        setSettingsOpen(false, { restoreFocus: true })
      } else if (connectMode) {
        setConnectMode(false)
      } else if (pathFinderMode) {
        setPathFinderMode(false)
      } else if (perspectiveSubgraph) {
        setPerspectiveSubgraph(null)
      } else if (!$('rg-search-dropdown')?.classList.contains('hidden')) {
        $('rg-search-dropdown')?.classList.add('hidden')
      } else if (!inspectorCollapsed) {
        setInspectorCollapsed(true)
      } else if (fullscreenActive) {
        setFullscreen(false)
      }
    })

    // Click outside popovers
    document.addEventListener('click', (event) => {
      if (settingsOpen && !event.target.closest('#rg-settings-popover') && !event.target.closest('#rg-settings-toggle-btn')) {
        setSettingsOpen(false)
      }
      if (!event.target.closest('.rg-search-wrap')) {
        $('rg-search-dropdown')?.classList.add('hidden')
      }
    })
  }

  // ── Main Render Entrypoint ─────────────────────────────────────────────────
  async function render({ fresh = false, preloadedData = null } = {}) {
    stop()
    const epoch = ++requestEpoch
    if (isMinimalUi() || !libraryGraphCanvas) return
    ensureLayout()
    loadCachedRecommendations()

    cachedGaps = null
    gapsOverlayActive = false
    pathFinderMode = false
    pathStartNode = null
    lastPathResult = null
    localGraphActive = false
    perspectiveSubgraph = null
    connectMode = false
    navHistory = []
    navIndex = -1
    selectedNodeId = null
    selectedEdge = null
    multiSelectedPapers = []
    searchMatchIds = []
    searchMatchIndex = -1
    pendingDataReady = null
    pendingDocCount = 0
    setInspectorCollapsed(true)
    setConnectMode(false)
    renderHoverPreview(null)
    updateCanvasBanner()
    updateMultiSelectionBar()

    if (libraryGraphSearchInput) libraryGraphSearchInput.value = ''
    updateSearchControlsUI({ openDropdown: false })
    const targetSubView = sessionStorage.getItem('easypaper_graph_subview') || 'graph'
    sessionStorage.removeItem('easypaper_graph_subview')
    switchGraphSubView(targetSubView)

    try {
      const data = preloadedData || (await fetchLibraryGraph({ fresh }))
      if (epoch !== requestEpoch || isMinimalUi() || !isWorkspacePageVisible('graph')) return

      if (graphEngine) {
        graphEngine.destroy()
        graphEngine = null
      }
      libraryGraphCanvas.innerHTML = ''
      const enrichedData = enrichGraphElements(data, {
        favoriteIds: getFavoriteIds(),
      })
      lastGraphData = enrichedData
      lastGraphSignature = computeGraphDataSignature(data)

      // Default to folder color groups when folders exist, else domain color groups
      if (!colorByUserChosen) {
        colorBy = (enrichedData.folders && enrichedData.folders.length > 0) ? 'folder' : 'domain'
      }

      const { createForceGraphEngine } = await import('./forceGraphEngine.js')
      if (epoch !== requestEpoch || isMinimalUi() || !isWorkspacePageVisible('graph')) return

      graphEngine = createForceGraphEngine(libraryGraphCanvas, enrichedData, {
        onNodeClick: showGraphDetailPanel,
        onNodeDoubleClick: (nodeData) => {
          if (!nodeData || nodeData.isGhost) return
          const sameCenter = localGraphActive && graphEngine?.getLocalGraph?.().centerId === nodeData.id
          localGraphActive = !sameCenter
          graphEngine?.setLocalGraph({
            active: localGraphActive,
            centerId: localGraphActive ? nodeData.id : null,
            depth: localGraphDepth,
          })
          updateCanvasBanner()
          updateCanvasStatsChip()
          syncInspectorLocalControls()
        },
        onNodeHover: (nodeData) => renderHoverPreview(nodeData),
        onEdgeClick: showGraphEdgeDetailPanel,
        onSelectionLost: () => {
          selectedNodeId = null
          selectedEdge = null
          localGraphActive = false
          graphEngine?.setLocalGraph?.({ active: false, centerId: null })
          updateCanvasBanner()
          updateCanvasStatsChip()
          syncGraphChatContext(null)
          if (!gapsOverlayActive && inspectorTab !== 'chat') setInspectorCollapsed(true)
        },
        onConnectPapers: (srcPaper, tgtPaper) => {
          openPaperLinkModal({
            sourceDocId: srcPaper.doc_id,
            targetDocId: tgtPaper.doc_id,
          })
        },
        onCanvasClear: () => {
          selectedNodeId = null
          selectedEdge = null
          localGraphActive = false
          lastPathResult = null
          searchMatchIndex = -1
          renderHoverPreview(null)
          updateCanvasBanner()
          updateCanvasStatsChip()
          updateSearchControlsUI({ openDropdown: false })
          syncGraphChatContext(null)
          if (!gapsOverlayActive) {
            if (inspectorTab === 'chat' && !inspectorCollapsed) {
              const detailsTarget = getDetailsContainer()
              if (detailsTarget) detailsTarget.innerHTML = renderGraphDetailEmptyState(lastGraphData)
            } else {
              setInspectorCollapsed(true)
            }
          } else if (cachedGaps) {
            renderKnowledgeGapsInspector(collectGapNodeIds(cachedGaps).items)
          }
        },
        onZoomChange: (pct) => {
          const el = $('rg-zoom-readout')
          if (el) el.textContent = `${pct}%`
        },
        onMultiSelectionChange: (papers) => {
          multiSelectedPapers = papers || []
          updateMultiSelectionBar()
        },
        isPathFinderActive: () => pathFinderMode,
        onPathNodePick: handlePathNodePick,
        initialLens: activeLens,
        initialColorBy: colorBy,
        initialPhysics: physicsConfig,
        ariaLabel: t('common:researchGraph.brief.title'),
        relationLabels: getAllRelationLabelsMap(),
        tierLabels: getTierLabelsMap(),
      })

      graphLoadedAt = new Date()
      if (folderFilter !== 'all' || tagFilter !== 'all' || unreadOnly) {
        applyTagAndFolderFilters()
      }
      syncRecommendationGhostNodes()
      updateCanvasStatsChip()
      syncGraphChatContext(null)

      const focusNodeId = sessionStorage.getItem('easypaper_graph_focus_node')
      if (focusNodeId) {
        sessionStorage.removeItem('easypaper_graph_focus_node')
        setTimeout(() => {
          if (epoch !== requestEpoch || isMinimalUi() || !isWorkspacePageVisible('graph') || !graphEngine) return
          focusNodeById(focusNodeId)
        }, 380)
      }

      const pending = [
        ...new Set([
          ...(data.pending_docs || []),
          ...(data.pending_tag_docs || []),
          ...(data.pending_relation_docs || []),
        ]),
      ]
      pendingDocCount = pending.length
      renderPendingBanner()
      if (pending.length > 0 && epoch === requestEpoch) {
        schedulePendingPoll()
      }
    } catch (err) {
      if (epoch !== requestEpoch || isMinimalUi() || !isWorkspacePageVisible('graph')) return
      console.error('[ResearchGraph] Failed to load research graph:', err)
      libraryGraphCanvas.innerHTML = `<div class="lib-empty" role="alert">${icon('alertTriangle', 24, 'aria-hidden="true"')}<p>${escapeHtml(t('common:researchGraph.gaps.error'))}</p></div>`
    }
  }

  return {
    render,
    stop,
    focusNodeById,
    isMounted: () => Boolean(graphEngine && !graphEngine.destroyed()),
    resize: () => {
      if (graphEngine && !graphEngine.destroyed()) graphEngine.resize()
    },
    exitFullscreenIfActive: () => {
      if (fullscreenActive) setFullscreen(false)
    },
    onSubViewChange: (view) => {
      activeSubView = view
      setSettingsOpen(false)
      renderPendingBanner()
      if (view === 'graph' && graphEngine && !graphEngine.destroyed()) {
        requestAnimationFrame(() => {
          if (graphEngine && !graphEngine.destroyed()) graphEngine.resize()
        })
      }
    },
    onWorkspaceResume: () => {
      renderPendingBanner()
      if (pendingDocCount > 0 && !pollTimeout) {
        schedulePendingPoll()
      }
    },
  }
}
