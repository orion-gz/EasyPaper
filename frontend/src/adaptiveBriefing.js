import { formatTranslationHtml, linkPageCitations } from './textFormat.js'
import { resolveLibraryReference } from './library.js'
import { openExternalUrl } from './externalUrl.js'
import { t as translate } from './i18n.js'

const rich = value => formatTranslationHtml(String(value ?? ''))
const escape = value => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function hasAdaptiveBriefing(data) {
  return data?.schema_version === 3 && Array.isArray(data.sections)
}

export function adaptiveBriefingSummary(data) {
  if (!hasAdaptiveBriefing(data)) return ''
  if (data.headline) return String(data.headline)
  const section = data.sections.find(item => item?.content || item?.items?.length)
  if (!section) return ''
  if (section.content) return String(section.content)
  const item = section.items[0]
  if (typeof item === 'string' || typeof item === 'number') return String(item)
  return item && typeof item === 'object' ? Object.values(item).filter(Boolean).join(' · ') : ''
}

/**
 * `totalPages` turns page references into links and `askable` the suggested questions into buttons.
 * The reading path comes first, or the review once the paper is `finished`. bindAdaptiveBriefing handles the clicks.
 */
export function renderAdaptiveBriefingHtml(data, {
  totalPages = 0, finished = false, askable = false, t = translate,
} = {}) {
  const fieldNames = {
    hypothesis: t('common:briefing.hypothesis'), method: t('common:briefing.method'), result: t('common:briefing.result'),
  }
  const cited = value => linkPageCitations(rich(value), totalPages)

  // A book briefing may carry printed page numbers, so only pages the briefing was written from are links.
  const sampled = new Set(data.sampled_pages || [])
  const pageLinks = pages => escape(pages).replace(/(\d+)(?:\s*[-–]\s*(\d+))?/g, (text, first, last) => {
    if (!sampled.has(Number(first))) return text
    const reference = last ? `[pp.${first}-${last}]` : `[p.${first}]`
    const linked = linkPageCitations(reference, totalPages)
    return linked === reference ? text : linked
  })

  function itemText(item) {
    if (typeof item === 'string' || typeof item === 'number') return cited(item)
    if (!item || typeof item !== 'object') return ''
    if (item.title && item.focus) {
      const pages = item.pages ? `<small class="primer-adaptive-pages">${pageLinks(item.pages)}</small>` : ''
      return `<span class="primer-adaptive-roadmap"><strong>${rich(item.title)}</strong>${pages}<span>${cited(item.focus)}</span></span>`
    }
    return Object.entries(item)
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([key, value]) => {
        // English identifiers are the field names of the model, anything else is a name it chose for the reader.
        const name = fieldNames[key] ?? (/^\w+$/.test(key) ? '' : key)
        return `<span class="primer-adaptive-field">${name ? `<strong>${escape(name)}</strong> ` : ''}${cited(value)}</span>`
      })
      .join('')
  }

  function relatedPaper(item) {
    const links = item.links || []
    const buttons = links.map(({ key, doc_id: docId }) => {
      const target = docId ? `data-brief-doc="${escape(docId)}"` : `data-brief-ref="${escape(key)}"`
      const text = (docId ? t('common:briefing.inLibrary') : t('common:briefing.findPaper')) + (links.length > 1 && key ? ` ${key}` : '')
      return `<button type="button" class="brief-visual-btn" ${target}>${escape(text)}</button>`
    }).join('')
    return `<strong>${rich(item.name)}</strong>${item.cite ? ` <small>${escape(item.cite)}</small>` : ''}
      ${item.relation ? `<span class="primer-adaptive-field">${cited(item.relation)}</span>` : ''}
      ${buttons ? `<span class="primer-related-links" role="status">${buttons}</span>` : ''}`
  }

  const folded = (summary, text) => `
      <details class="primer-glossary-item">
        <summary class="primer-glossary-term">${rich(summary)}</summary>
        <p class="primer-glossary-def">${cited(text)}</p>
      </details>`

  function renderItems(section) {
    const items = Array.isArray(section.items) ? section.items : []
    if (!items.length) return ''
    if (section.kind === 'glossary') {
      return `<div class="primer-glossary">${items.map(item => folded(item?.term ?? item?.name, item?.definition ?? item?.description)).join('')}</div>`
    }
    if (section.kind === 'quiz') {
      return `<p class="brief-visual-note">${escape(t('common:briefing.reviewHint'))}</p>
        <div class="primer-glossary">${items.map(item => folded(item?.question, item?.answer)).join('')}</div>`
    }
    if (section.kind === 'citation_graph') {
      return `<ul class="primer-checklist">${items.map(item => `<li>${item?.links ? relatedPaper(item) : itemText(item)}</li>`).join('')}</ul>`
    }
    const className = section.kind === 'triples' ? 'primer-adaptive-triples' : 'primer-checklist'
    return `<ul class="${className}">${items.map(item => `<li>${itemText(item)}</li>`).join('')}</ul>`
  }

  const headline = data.headline
    ? `<div class="primer-hook-section"><p class="primer-hook-text">${rich(data.headline)}</p></div>`
    : ''
  const leads = section => finished ? section.kind === 'quiz' : section.id === 'reading_path'
  const ordered = [...data.sections.filter(leads), ...data.sections.filter(section => !leads(section))]
  const sections = ordered.map(section => `
    <section class="primer-adaptive-section" data-kind="${escape(section.kind || 'prose')}">
      <div class="primer-label"><span>${escape(section.title || section.id)}</span></div>
      ${section.content ? `<div class="primer-adaptive-content">${cited(section.content)}</div>` : ''}
      ${renderItems(section)}
    </section>`).join('')
  const question = text => askable
    ? `<button type="button" class="primer-question-btn" data-brief-question="${escape(text)}" title="${escape(t('common:briefing.askQuestion'))}">${rich(text)}</button>`
    : rich(text)
  const questions = Array.isArray(data.suggested_questions) && data.suggested_questions.length
    ? `<section class="primer-adaptive-section"><div class="primer-label"><span>${escape(t('common:briefing.suggestedQuestions'))}</span></div><ol class="primer-list">${data.suggested_questions.map(item => `<li>${question(item)}</li>`).join('')}</ol></section>`
    : ''
  return `${headline}${sections}${questions}`
}

async function findPaper(button, docId, t = translate) {
  button.disabled = true
  button.textContent = t('common:briefing.findingPaper')
  let found
  try {
    found = await resolveLibraryReference(docId, button.dataset.briefRef)
  } catch (error) {
    console.error('Reference lookup failed:', error)
    button.disabled = false
    button.textContent = t('common:briefing.retry')
    return
  }
  const result = document.createElement(/^https?:/.test(found?.url || '') ? 'a' : 'span')
  result.textContent = t('common:briefing.paperNotFound')
  if (result.localName === 'a') {
    Object.assign(result, { href: found.url, target: '_blank', rel: 'noopener', textContent: found.title || found.url })
  }
  button.replaceWith(result)
  // The focus went away with the button, unless the reader has moved on.
  if (document.activeElement === document.body) result.focus()
}

/** One listener for every briefing drawn into `container`. `paper()` is the `{ id, label }` it belongs to. */
export function bindAdaptiveBriefing(container, { paper, panel, onJumpPage, onOpenPaper }) {
  container.addEventListener('click', event => {
    const target = event.target.closest('.primer-adaptive-section :is(button, a[href])')
    if (!target) return
    const { pageCitation, briefDoc, briefRef, briefQuestion } = target.dataset
    if (target.localName === 'a') {
      event.preventDefault()
      void openExternalUrl(target.href)
    } else if (pageCitation) onJumpPage(Number(pageCitation))
    else if (briefDoc) onOpenPaper(briefDoc)
    else if (briefRef) void findPaper(target, paper().id)
    else if (briefQuestion) {
      const { id, label } = paper()
      const draft = panel().draft()
      const question = draft.includes(briefQuestion) ? draft : [draft, briefQuestion].filter(Boolean).join('\n')
      void panel().open({ target: { kind: 'document', id, label }, question })
    }
  })
}
