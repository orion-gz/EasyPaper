import { icon } from './icons.js'
import { t } from './i18n.js'

// Text stays a text node so translated messages and server errors remain safe.
export function setStatusState(element, message, kind = 'empty', { action } = {}) {
  element.replaceChildren()
  element.classList.add('status-inline')
  element.dataset.state = kind
  element.setAttribute('role', kind === 'error' ? 'alert' : 'status')
  element.setAttribute('aria-atomic', 'true')
  if (!message) return
  const glyph = document.createElement('span')
  glyph.setAttribute('aria-hidden', 'true')
  glyph.innerHTML = icon(kind === 'error' ? 'alertTriangle' : kind === 'loading' ? 'refreshCw' : 'search', 18)
  const text = document.createElement('span')
  text.textContent = message
  element.append(glyph, text)
  if (action) {
    const button = document.createElement('button')
    button.type = 'button'; button.className = 'status-action'; button.textContent = action.label
    button.addEventListener('click', action.run)
    element.append(button)
  }
}

/** Above a page some of whose requests failed, so missing records are not read as zero. */
export function partialLoadNotice(retry, message = t('dashboard:partialLoadFailed')) {
  const notice = document.createElement('div')
  setStatusState(notice, message, 'error', { action: { label: t('common:briefing.retry'), run: retry } })
  return notice
}

// Skeleton placeholders: bars stand in for the text and media a loading view will show.
// A number is pixels; a string is any CSS length.
const cssLength = value => typeof value === 'number' ? `${value}px` : value
export const skel = (width = '100%', height = 12) =>
  `<span class="skel" style="width:${cssLength(width)};height:${cssLength(height)}"></span>`

// The placeholders are silent, so each skeleton carries one label for screen readers.
// It is absolutely positioned and therefore never takes a grid or flex slot.
export const skeletonLabel = label =>
  `<span class="sr-only" role="status">${String(label).replace(/[&<>"]/g, ch => `&#${ch.charCodeAt(0)};`)}</span>`

export const skeletonLines = (label, widths = ['100%', '94%', '97%', '68%']) =>
  `<div class="skel-stack">${skeletonLabel(label)}${widths.map(width => skel(width)).join('')}</div>`
