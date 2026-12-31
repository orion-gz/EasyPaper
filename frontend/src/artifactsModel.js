// Pure client-side helpers for filtering, grouping, sorting, and resolving actions on artifacts.

export const isChatSourceKind = (sourceKind) =>
  typeof sourceKind === 'string' && sourceKind.startsWith('chat_')

const timestampOf = (artifact) => {
  const raw = artifact?.updated_at || artifact?.created_at || ''
  const ms = Date.parse(raw)
  return Number.isNaN(ms) ? 0 : ms
}

export function sortArtifactsPinnedFirst(artifacts = []) {
  return [...artifacts].sort((a, b) => {
    const aPin = a?.pin_order ?? null
    const bPin = b?.pin_order ?? null
    if (aPin !== null && bPin === null) return -1
    if (aPin === null && bPin !== null) return 1
    if (aPin !== null && bPin !== null && aPin !== bPin) return aPin - bPin
    return timestampOf(b) - timestampOf(a)
  })
}

export function filterArtifacts(artifacts = [], { documentMode = null, filter = 'all', query = '', papers = {} } = {}) {
  const needle = String(query || '').trim().toLowerCase()
  const filtered = artifacts.filter((item) => {
    if (!item) return false
    if (documentMode && item.document_mode && item.document_mode !== documentMode) return false
    if (filter === 'pinned' && item.pin_order == null) return false
    if (filter === 'chat' && !isChatSourceKind(item.source_kind)) return false
    if (filter === 'brief' && item.source_kind !== 'brief') return false
    if (filter && !['all', 'paper', 'pinned', 'chat', 'brief'].includes(filter) && item.source_kind !== filter) {
      return false
    }
    if (needle) {
      const haystacks = [item.title, item.caption]
      for (const docId of item.doc_ids || []) {
        const paper = papers?.[docId]
        if (paper?.title) haystacks.push(paper.title)
        if (paper?.name) haystacks.push(paper.name)
      }
      if (!haystacks.some((text) => String(text || '').toLowerCase().includes(needle))) return false
    }
    return true
  })
  return sortArtifactsPinnedFirst(filtered)
}

export function groupArtifactsByPaper(artifacts = [], papers = {}, documentMode = null) {
  const groups = new Map()
  for (const item of artifacts) {
    if (!item) continue
    if (documentMode && item.document_mode && item.document_mode !== documentMode) continue
    for (const docId of item.doc_ids || []) {
      const paper = papers?.[docId]
      if (!paper || (documentMode && paper.document_mode && paper.document_mode !== documentMode)) continue
      if (!groups.has(docId)) groups.set(docId, { id: docId, paper, rows: [] })
      groups.get(docId).rows.push(item)
    }
  }
  const result = [...groups.values()].map((group) => ({
    ...group,
    rows: sortArtifactsPinnedFirst(group.rows),
    latestAt: Math.max(...group.rows.map(timestampOf), 0),
  }))
  result.sort((a, b) => b.latestAt - a.latestAt)
  return result.map(({ latestAt: _ignored, ...rest }) => rest)
}

const SOURCE_TO_CHAT_KIND = {
  chat_document: 'document',
  chat_compare: 'compare',
  chat_graph: 'graph',
  chat_whiteboard: 'whiteboard',
  chat_paper2code: 'paper2code',
}

export function artifactSourceToChatKind(sourceKind) {
  return SOURCE_TO_CHAT_KIND[sourceKind] || 'document'
}

export function resolveArtifactAgentTarget(artifact, { papers = {} } = {}) {
  if (!artifact) return null
  if (artifact.source_conversation_exists && artifact.source_conversation_id) {
    return {
      mode: 'conversation',
      conversationId: artifact.source_conversation_id,
      messageId: artifact.source_message_id ?? null,
    }
  }
  const liveDocId = (artifact.doc_ids || []).find((docId) => Boolean(papers?.[docId]))
  if (liveDocId) {
    return {
      mode: 'paper',
      docId: liveDocId,
      paper: papers[liveDocId],
    }
  }
  return null
}

/**
 * Determine whether PNG export may run for an artifact without executing disallowed sandbox JS offscreen.
 */
export function canExportArtifactPng(artifact, { disableSandboxChatVisuals = false } = {}) {
  if (!artifact) return false
  if (artifact.artifact_kind === 'sandbox_visual') {
    return !disableSandboxChatVisuals && !artifact.local_only
  }
  return true
}
