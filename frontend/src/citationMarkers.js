// Finds in-text citations and bibliography entries in the text of one rendered page.
//
// backend/services/citation_matching.py applies the same rules to the extracted text. Both are
// tested against backend/tests/fixtures/citation_cases.json, so a change here belongs there too.

const DASH = '[-–—‑−~∼〜]'

// "12", "BCV13", and "van der Maaten 08" or "奥村12" of Japanese journals
const LABEL = "(?:\\d{1,3}|[A-Za-z]{1,6}\\+?\\d{2,4}[a-z]?|\\p{L}[\\p{L}\\s.'’‑\\-]{0,40}\\d{2}[a-z]?)"
const ITEM = `(?:\\d{1,3}\\s*${DASH}\\s*\\d{1,3}|${LABEL})`
const ITEM_RE = new RegExp(ITEM, 'gu')
// The optional tail joins ranges printed as two brackets: [3]–[6].
const BRACKET_RE = new RegExp(
  `\\[\\s*(${ITEM}(?:\\s*[,;]\\s*${ITEM})*)\\s*\\](?:\\s*${DASH}\\s*\\[\\s*(\\d{1,3})\\s*\\])?`, 'gu')

// Bare digits after a word. The glyph size decides whether they really are superscripts.
const NO_CITATION = '(?<!\\b(?:Figs?|Eqs?|Sec|Tab|Ref|No)\\.|식|그림|표|[式図表])'
const SUPERSCRIPT_RE = new RegExp(
  `(?:(?<=[a-z]{2})|(?<=[)\\]”’"])|(?<=[^\\d\\s][.,;:]))${NO_CITATION}(\\d{1,3}(?:(?:,|${DASH})\\d{1,3})*)(?=[\\s.,;:)\\]]|$)`
  // Korean and Japanese journals raise "(1)", "(4~6)" or "1),2)".
  + `|(?:(?<=[a-z]{2})|(?<=[가-힣\\u3041-\\u30ff\\u3400-\\u9fff”’"])|(?<=[^\\d\\s][.,;:]))${NO_CITATION}`
  + `(\\(?\\d{1,3}\\)?(?:(?:,\\s?|${DASH})\\(?\\d{1,3}\\)?)*(?<=\\)))`, 'g')

// PDFs often keep an accent as its own character next to the letter: "Aky¨urek".
const ACCENTS = '¨´`ˇ˜¸ˆ˚˘˙˝˛\\u0300-\\u036f'
const SURNAME = `(?:[${ACCENTS}]\\s?)?\\p{Lu}(?:[\\p{L}${ACCENTS}'’‑\\u00ad\\-])+`
const PARTICLES = '(?:(?:van|von|der|den|de|del|della|di|da|dos|du|la|le|ten|ter|el|al|bin|ibn)\\s+)*'
const NAME = `${PARTICLES}${SURNAME}(?:\\s+${SURNAME})?`
const YEAR = '(?:19|20)\\d{2}'
const YEARS = `${YEAR}(?:[a-z](?:\\s*,\\s*[a-z]\\b)+|[a-z]?\\b)(?:\\s*(?:,|and|&)\\s*${YEAR}[a-z]?\\b)*`
const ET_AL = '\\s+et\\s+al\\b\\.?'
const LAST_AUTHOR = `,?\\s+(?:and|&)\\s+(?:${PARTICLES}${SURNAME}${ET_AL}|${NAME})` // "Fridovich-Keil and Yu et al."
const MORE_AUTHORS = `(?:\\s*,\\s+(?:\\p{Lu}\\.\\s*)*${NAME}){1,20}`
const WORD_START = '(?<![\\p{L}\\p{N}_])'

const PARENTHETICAL_RE = new RegExp(`[(\\[]([^()\\[\\]]*\\b${YEAR}[^()\\[\\]]*)[)\\]]`, 'gu')
// Inside parentheses the names may stand right before the year without "et al." or "and".
const INNER_RE = new RegExp(
  `${PARTICLES}(${SURNAME})(?:,?${ET_AL}|${MORE_AUTHORS}(?:${LAST_AUTHOR}|,${ET_AL})|${LAST_AUTHOR})?,?\\s+(${YEARS})`, 'gu')
const CLAUSE_START_RE = new RegExp(`^\\s*${PARTICLES}(${SURNAME})`, 'u')
const FIRST_YEARS_RE = new RegExp(`\\b(${YEARS})`, 'u')
// In running text a bare "June 2026" is a date, so a joined author or a parenthesis is required.
// The longer list comes first: "Li, Wu, and Xu (2020)" is no work by Wu.
const NARRATIVE_RES = [
  `${MORE_AUTHORS}(?:${LAST_AUTHOR}|,${ET_AL})(?:['’]s)?,?\\s*[(\\[]?`,
  `(?:(?:,?${ET_AL}|${LAST_AUTHOR})(?:['’]s)?,?\\s*[(\\[]?|(?:['’]s)?\\s*[(\\[])`,
].map(rest => new RegExp(`${WORD_START}${PARTICLES}(${SURNAME})${rest}\\s*(${YEARS})`, 'gu'))

// Reads a name broken at the end of a line, "Schul- man", as one word. The length stays the same.
function joinBrokenNames(text) {
  return text.replace(/-(\s+)(?=(\p{L}))/gu, (_, space, next) => (/\p{Ll}/u.test(next) ? '\u00ad' : '-') + '\u00ad'.repeat(space.length))
}

function nameKey(surname) {
  const plain = surname.normalize('NFKD').replaceAll('’', "'").replaceAll('‑', '-').replace(/[^\p{L}'-]/gu, '')
  return plain.replace(/'s$|['-]+$|^['-]+/g, '').toLowerCase() // "Smith's (2020)"
}

// "gu+goel2022a" also finds an entry stored as "gu+goel2022", "gu2022a" or "gu2022".
function resolveKey(key, refMap) {
  const forms = [key, key.replace(/\+\D+(?=\d{4})/, '')].flatMap(form => [form, form.replace(/(?<=\d{4})[a-z]$/, '')])
  const known = forms.find(form => refMap[form])
  if (known || /^\d+$/.test(key)) return known
  // A line end can add a hyphen or a space to a name or take one away: "Le-Cun", "BenHamu".
  const bare = forms.map(form => form.replace(/[-\s]/g, ''))
  return Object.keys(refMap).find(entry => bare.includes(entry.replace(/[-\s]/g, '')))
}

function resolveKeys(keys, refMap) {
  return [...new Set(keys.map(key => resolveKey(key, refMap)).filter(Boolean))]
}

function numberKeys(item) {
  const range = item.match(new RegExp(`^(\\d{1,3})\\s*${DASH}\\s*(\\d{1,3})$`))
  if (!range) return [item]
  const [start, end] = [Number(range[1]), Number(range[2])]
  return end >= start && end - start <= 50 ? Array.from({ length: end - start + 1 }, (_, i) => String(start + i)) : []
}

// The first name between the first surname and the year tells papers of one author and year apart.
function yearKeys([mention, surname, years]) {
  const rest = mention.slice(mention.indexOf(surname) + surname.length, mention.lastIndexOf(years))
  const second = rest.match(new RegExp(SURNAME, 'u'))
  const names = nameKey(surname) + (second ? `+${nameKey(second[0])}` : '')
  let base = ''
  return [...years.matchAll(new RegExp(`(${YEAR})([a-z]?)|\\b([a-z])\\b`, 'g'))].map(match => {
    base = match[1] || base
    return names + base + (match[2] || match[3] || '')
  })
}

// "[1, 3-5]" and "(Liu et al. 2024; Bai et al. 2023)" hold several citations; each becomes its own
// marker. A range is one token on the page, so it stays one marker that carries every number.
function itemMarkers(text, offset) {
  return [...text.matchAll(ITEM_RE)].map(match => (
    { start: offset + match.index, end: offset + match.index + match[0].length, keys: numberKeys(match[0]) }))
}

function bracketMarkers(text) {
  return [...text.matchAll(BRACKET_RE)].flatMap(match => {
    const items = itemMarkers(match[1], match.index + match[0].indexOf(match[1]))
    const last = items.at(-1)
    if (match[2] && /^\d+$/.test(last?.keys.at(-1) || '')) {
      last.keys.push(...numberKeys(`${last.keys.at(-1)}-${match[2]}`).slice(1))
      last.end = match.index + match[0].lastIndexOf(match[2]) + match[2].length
    }
    return items
  })
}

function clauseMarkers(text) {
  return [...text.matchAll(PARENTHETICAL_RE)].flatMap(match => {
    let offset = match.index + 1
    return match[1].split(';').map(clause => {
      const mentions = [...clause.matchAll(INNER_RE)]
      if (!mentions.length) { // "(Smith, J., 2020)" or a note between the name and the year
        const author = clause.match(CLAUSE_START_RE), years = clause.match(FIRST_YEARS_RE)
        if (author && years) mentions.push(['', author[1], years[1]])
      }
      const start = offset + clause.length - clause.trimStart().length
      const marker = { start, end: start + clause.trim().length, keys: mentions.flatMap(yearKeys) }
      offset += clause.length + 1
      return marker
    })
  })
}

function narrativeMarkers(text) {
  const markers = []
  for (const pattern of NARRATIVE_RES) {
    pattern.lastIndex = 0
    for (let match; (match = pattern.exec(text));) {
      const end = pattern.lastIndex
      markers.push({ start: match.index, end: end + (/[)\]]/.test(text[end]) ? 1 : 0), keys: yearKeys(match) })
      // The list is read again without its first name, which may be no author: "However, Li, Wu, and Xu (2020)".
      if (match[0].includes(',')) pattern.lastIndex = match.index + match[0].indexOf(',') + 1
    }
  }
  return markers
}

/**
 * In-text citations that the bibliography knows, in reading order.
 * Without a style, bracket and author-year forms are both read.
 * @param {string} fullText
 * @param {{ refMap: Record<string, string>, style?: string|null, isSuperscript?: (start: number, end: number) => boolean }} options
 * @returns {{ start: number, end: number, keys: string[] }[]}
 */
export function findCitationMarkers(fullText, { refMap, style = null, isSuperscript = () => true }) {
  // Chinese and Japanese papers print "［１，３－５］", too.
  fullText = fullText.replace(/[！-～]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
  const found = []
  const add = markers => {
    for (const marker of markers) {
      const keys = resolveKeys(marker.keys, refMap)
      const overlaps = found.some(other => marker.start < other.end && other.start < marker.end)
      if (keys.length && !overlaps) found.push({ ...marker, keys })
    }
  }
  if (!style || style === 'bracket') add(bracketMarkers(fullText))
  if (style === 'superscript') {
    add([...fullText.matchAll(SUPERSCRIPT_RE)]
      .filter(match => isSuperscript(match.index, match.index + match[0].length))
      .flatMap(match => itemMarkers(match[0], match.index)))
  }
  if (!style || style === 'author-year') {
    const text = joinBrokenNames(fullText)
    add(clauseMarkers(text))
    add(narrativeMarkers(text))
  }
  return found.sort((a, b) => a.start - b.start)
}

// Letters and digits only, with the position each one came from. Extraction engines disagree about
// spaces, hyphens at line ends and accents, but not about these.
function comparable(text) {
  let plain = ''
  const positions = []
  for (let index = 0; index < text.length; index++) {
    for (const char of text[index].normalize('NFKD').toLowerCase()) {
      if (/[\p{L}\p{N}]/u.test(char)) { plain += char; positions.push(index) }
    }
  }
  return { plain, positions }
}

/**
 * Where the entries of the bibliography start on this page: the number, or the first author's name.
 * Bracketed lists need no help because "[12]" is already a citation marker. Call it only for pages
 * from the start of the bibliography on.
 */
export function findReferenceEntryMarkers(fullText, { refMap, style = null }) {
  const found = []
  if (style !== 'author-year') {
    for (const match of fullText.matchAll(/\b(\d{1,3})[.)]\s+(?=\p{L})/gu)) {
      const end = match.index + match[0].length
      const expected = comparable((refMap[match[1]] || '').slice(0, 40)).plain.slice(0, 8)
      if (expected && comparable(fullText.slice(end, end + 60)).plain.startsWith(expected)) {
        found.push({ start: match.index, end, keys: [match[1]] })
      }
    }
  }
  if (!style || style === 'author-year') {
    const page = comparable(fullText)
    for (const [key, entry] of Object.entries(refMap)) {
      if (!/\d{4}[a-z]?(?:~\d+)?$/.test(key) && style !== 'author-year') continue
      const { plain } = comparable(entry.slice(0, 120))
      // The long form tells papers by the same authors apart; the short one survives a page break.
      const index = [40, 16].map(length => page.plain.indexOf(plain.slice(0, length))).find(position => position >= 0)
      if (plain.length < 8 || index === undefined) continue
      const start = page.positions[index]
      const name = fullText.slice(start).match(/^(?:\p{Lu}\.[\s-]?)*[^,;.(]{2,60}/u)?.[0] || fullText[start]
      found.push({ start, end: start + name.trimEnd().length, keys: [key] })
    }
  }
  return found.sort((a, b) => a.start - b.start)
}
