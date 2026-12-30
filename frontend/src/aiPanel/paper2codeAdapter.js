// The `paper2code` target: the code generated for one paper. Each question carries the
// concept (or full example) on screen; a code quote goes out as `quoted_code`, never
// inside the question text.
import { streamChat } from '../api.js'
import { t } from '../i18n.js'
import { buildQuotedTextPayload } from './chatFormat.js'

function parsePositiveInt(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num)) return null
  const intVal = Math.trunc(num)
  return intVal >= 1 ? intVal : null
}

/**
 * Format a compact quote chip label for single-line or multi-line selections.
 */
export function formatQuoteChipLabel(label, lineStart, lineEnd) {
  const cleanLabel = String(label ?? '').trim()
  const start = parsePositiveInt(lineStart)
  if (!start) return cleanLabel
  const parsedEnd = parsePositiveInt(lineEnd)
  const end = parsedEnd && parsedEnd >= start ? parsedEnd : start
  const lineSpan = start === end ? `L${start}` : `L${start}–L${end}`
  return cleanLabel ? `${cleanLabel} · ${lineSpan}` : lineSpan
}

/**
 * Build the JSON payload expected by `POST /api/paper2code/{doc_id}/chat/stream`.
 */
export function buildCodeChatRequestPayload({
  question,
  targetType = 'concept',
  conceptId = null,
  quote = null,
  modelSelection = null,
  verifyEvidence = false,
} = {}) {
  const normalizedTarget = targetType === 'full_example' ? 'full_example' : 'concept'
  const rawQuoteCode = quote?.code != null ? String(quote.code) : ''
  const hasQuote = rawQuoteCode.trim().length > 0
  const lineStart = hasQuote ? parsePositiveInt(quote?.lineStart ?? quote?.line_start) : null
  const rawEnd = hasQuote ? parsePositiveInt(quote?.lineEnd ?? quote?.line_end) : null
  const lineEnd = lineStart != null
    ? (rawEnd != null && rawEnd >= lineStart ? rawEnd : lineStart)
    : null

  const payload = {
    question: String(question ?? '').trim(),
    target_type: normalizedTarget,
    concept_id: normalizedTarget === 'concept' && conceptId ? String(conceptId) : null,
    quoted_code: hasQuote ? rawQuoteCode : null,
    quoted_line_start: lineStart,
    quoted_line_end: lineEnd,
    provider: modelSelection?.provider ? String(modelSelection.provider) : null,
    model: modelSelection?.model ? String(modelSelection.model) : null,
    effort: modelSelection?.effort != null && modelSelection.effort !== ''
      ? String(modelSelection.effort)
      : null,
  }

  if (verifyEvidence === true) payload.verify_evidence = true
  return payload
}

export function createPaper2CodeAdapter({ page, composerTools = null, modelSelection = () => null, navigate = () => {} }) {
  const live = target => {
    const context = page()
    return context && context.docId === target?.id ? context : null
  }

  return {
    kind: 'paper2code',
    composerTools,
    targetOf(tab) {
      const context = tab?.kind === 'page' && tab.target === 'paper2code' ? page() : null
      return context ? { kind: 'paper2code', id: context.docId, label: context.title } : null
    },
    getContext(target) {
      const context = live(target)
      return { targetType: context?.targetType || 'concept', conceptId: context?.conceptId || null }
    },
    docs: target => (target.label ? [{ id: target.id, title: target.label }] : []),
    totalPages: target => Number(live(target)?.totalPages) || 0,
    scopeLabel: target => live(target)?.scope || '',
    starterPrompt: () => t('paper2code:chat.starterVariables'),
    applyQuote(target, quote, text, context) {
      // Only an editor quote has code; a text quote (an answer passage) rides in the question.
      if (quote.code == null) return buildQuotedTextPayload({ quote: quote.text, question: text })
      context.quote = quote
      return text
    },
    quoteLabel: quote => formatQuoteChipLabel(quote.label, quote.lineStart, quote.lineEnd),
    onCitation(target, citation) {
      const params = new URLSearchParams({ id: target.id, page: citation.dataset.pageCitation })
      if (citation.dataset.evidenceQuote) params.set('quote', citation.dataset.evidenceQuote)
      params.set('occurrence', citation.dataset.evidenceOccurrence || '1')
      navigate(`#viewer?${params}`)
    },
    stream({ target, conversationId, newConversation, regenerateId, messages, context, onToken, onDone, onError, onEvent, onJobId }) {
      const question = messages.findLast(message => message.role === 'user')?.content || ''
      return streamChat(`/paper2code/${encodeURIComponent(target.id)}/chat/stream`, {
        ...buildCodeChatRequestPayload({
          question,
          targetType: context.targetType,
          conceptId: context.conceptId,
          quote: context.quote,
          modelSelection: modelSelection(),
          verifyEvidence: Boolean(context.verifyEvidence),
        }),
        conversation_id: conversationId || undefined,
        new_conversation: newConversation || undefined,
        regenerate_message_id: regenerateId || undefined,
      }, { onToken, onDone, onError, onEvent, onJobId })
    },
  }
}
