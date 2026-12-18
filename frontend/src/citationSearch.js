const QUOTED_TITLE_RE = /["“]([^"”]{8,300})["”]/
const YEAR_RE = /\b(?:19|20)\d{2}[a-z]?\b/i
const VENUE_RE = /\b(?:proceedings|in advances|conference|journal|transactions|workshop|symposium|arxiv|volume|vol\.?|issue|no\.?|pages?|pp\.?|publisher|press|doi)\b/i

function cleanTitleCandidate(value) {
  return (value || '')
    .replace(/\*\*/g, '')
    .replace(/["“”]/g, '')
    .replace(/^\s*[-–—,;:.]+|[-–—,;:.]+\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const PERSON_RE = /^(?:\p{Lu}[\p{L}.'’-]*\s+(?:(?:van|von|der|den|de|di|da|del|la|le|el|al|bin|dos|ter)\s+)*){1,4}\p{Lu}[\p{L}.'’-]*$/u

// "Jonas Gehring, Michael Auli, and Yann N": nothing but the full names of two or more people.
function isAuthorList(part) {
  const people = part.split(/,\s*(?:and\s+)?|\s+(?:and|&)\s+/).filter(Boolean)
  return people.length >= 2 && people.every(person => PERSON_RE.test(person))
}

export function extractCitationTitle(citationText) {
  const raw = (citationText || '').replace(/[\u200B-\u200D\uFEFF]/g, ' ').trim()
  if (!raw) return ''

  const quoted = QUOTED_TITLE_RE.exec(raw)
  if (quoted) return cleanTitleCandidate(quoted[1])

  let text = raw
    .replace(/\*\*/g, '')
    .replace(/^\s*(?:\[[^\]]+\]|\d+[.)])\s*/, '')
    .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
    .replace(/\bdoi\s*:\s*10\.\d{4,9}\/\S+/gi, ' ')
    .replace(/\b10\.\d{4,9}\/\S+/gi, ' ')
    .replace(/\barxiv\s*:\s*\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  const before = text
  text = text.replace(/^.*?\bet\s+al\.?(?:\s*[,;:])?\s*/i, '')
  // Without letters after the year the title comes before it: "Title. Nature 577, 706 (2020)."
  const apaYear = text.match(/^.*?\((?:19|20)\d{2}[a-z]?\)\s*[.,;:]?\s*(.*\p{L}.*)$/iu)
  if (apaYear) text = apaYear[1]
  // "arXiv preprint" is not part of the title although it starts in lower case.
  const parts = text.split(/\.\s+(?=[A-Z0-9“"]|arXiv\b)/)
  if (text === before && isAuthorList(parts[0])) {
    // The title follows the names. A surname cut off at an initial ("Yann N. Dauphin") is skipped.
    let cutName = false
    while (parts.length > 1 && (cutName || isAuthorList(parts[0]))) cutName = /\b[A-Z]$/.test(parts.shift())
    const title = parts.find(part => /\p{L}/u.test(part.replace(YEAR_RE, '')))
    if (title) return cleanTitleCandidate(title.replace(/\s*\b(?:19|20)\d{2}[a-z]?\b.*$/i, ''))
  }

  const candidates = parts
    .map(cleanTitleCandidate)
    .filter(Boolean)
    .filter(part => !YEAR_RE.test(part) || part.replace(YEAR_RE, '').trim().split(/\s+/).length >= 3)
    .map(part => {
      const words = part.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []
      const commaCount = (part.match(/,/g) || []).length
      let score = Math.min(words.length, 18)
      if (words.length < 3) score -= 10
      if (VENUE_RE.test(part)) score -= 8
      // With this many commas it is a long list of full author names, not a title.
      if (commaCount >= 3) score -= commaCount >= 7 ? 18 : 6
      if (/^(?:[A-Z]\.?\s*){1,3}[A-Z][a-z]+/.test(part)) score -= 4
      return { part, score }
    })
    .sort((a, b) => b.score - a.score)

  if (candidates.length && candidates[0].score > 0) {
    return cleanTitleCandidate(candidates[0].part.replace(/\s*\b(?:19|20)\d{2}[a-z]?\b.*$/i, ''))
  }

  return cleanTitleCandidate(text
    .replace(YEAR_RE, ' ')
    .replace(/\b(?:vol|no|pp|pages?)\.?\s*[\d–—-]+/gi, ' ')
    .replace(/\s+/g, ' '))
    .split(/\s+/)
    .slice(0, 18)
    .join(' ')
}

function scholarUrlFromTitle(title) {
  return `https://scholar.google.com/scholar?q=${encodeURIComponent(`"${title.replace(/"/g, '')}"`)}`
}

export function buildScholarSearchUrl(citationText) {
  const title = extractCitationTitle(citationText)
  return scholarUrlFromTitle(title)
}

export function buildScholarSearchUrls(citationTexts) {
  const texts = Array.isArray(citationTexts) ? citationTexts : [citationTexts]
  const titles = [...new Set(texts.map(extractCitationTitle).filter(Boolean))]
  return titles.map(scholarUrlFromTitle)
}
