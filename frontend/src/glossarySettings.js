// The user's own translation terms: a textarea with one `source = target` per line.
import { t } from './i18n.js'

const MAX_TERM_LENGTH = 120 // same limit as the server

/** Returns the terms, and the 1-based numbers of the lines that are not `source = target`. */
export function parseGlossary(text) {
  const terms = []
  const badLines = []
  text.split('\n').forEach((line, index) => {
    if (!line.trim()) return
    const [source = '', target = ''] = (line.trim().match(/^(.*?)(?:=|→|->|\t)(.*)$/) || []).slice(1).map(side => side.trim())
    if (source && target && source.length <= MAX_TERM_LENGTH && target.length <= MAX_TERM_LENGTH) terms.push({ source, target })
    else badLines.push(index + 1)
  })
  return { terms, badLines }
}

export const formatGlossary = terms => terms.map(({ source, target }) => `${source} = ${target}`).join('\n')

/**
 * language(): the target language the terms belong to. load(lang) and save(lang, terms, base) resolve to { terms }.
 * base: the terms the text started from, so the server can keep what a sync or another tab changed since.
 */
export function createGlossarySettings(root, { language, load, save }) {
  const input = root.querySelector('textarea')
  const status = root.querySelector('output')
  const drafts = new Map() // unsaved text per language, kept while the user looks at another one
  const bases = new Map()
  let shown = ''

  async function refresh() {
    const lang = language()
    if (!lang) return
    shown = lang
    root.disabled = true
    status.textContent = ''
    try {
      const { terms } = await load(lang)
      if (shown !== lang) return
      if (!drafts.has(lang)) bases.set(lang, terms)
      input.value = drafts.get(lang) ?? formatGlossary(terms)
      root.disabled = false
    } catch (error) {
      if (shown === lang) status.textContent = error.message
    }
  }

  input.addEventListener('input', () => { drafts.set(shown, input.value); status.textContent = '' })
  root.querySelector('button').addEventListener('click', async () => {
    if (input.readOnly) return // a save is running
    const lang = shown
    const { terms, badLines } = parseGlossary(input.value)
    if (badLines.length) {
      status.textContent = t('settings:glossary.badLines', { lines: badLines.join(', ') })
      const lines = input.value.split('\n')
      const start = lines.slice(0, badLines[0] - 1).reduce((sum, line) => sum + line.length + 1, 0)
      input.focus()
      input.setSelectionRange(start, start + lines[badLines[0] - 1].length)
      return
    }
    input.readOnly = true
    try {
      const saved = await save(lang, terms, bases.get(lang))
      drafts.delete(lang)
      bases.set(lang, saved.terms)
      if (shown !== lang) return
      input.value = formatGlossary(saved.terms)
      status.textContent = t('settings:glossary.saved')
    } catch (error) {
      if (shown === lang) status.textContent = error.message
    } finally {
      input.readOnly = false
    }
  })
  return { refresh }
}
