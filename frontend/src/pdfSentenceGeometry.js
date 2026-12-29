// Normalized matching must retain DOM (UTF-16) offsets, including ligatures,
// combining marks and supplementary-plane letters.
export function normalizePdfText(text, { includeMathSymbols = false } = {}) {
  let clean = ''
  const starts = [], ends = []
  for (const { segment, index } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
    for (const char of segment.normalize('NFKC').toLowerCase()) {
      if (!/[\p{L}\p{M}\p{N}]/u.test(char) && !(includeMathSymbols && /[\u2200-\u22ff\u2190-\u21ff\u00d7\u00f7\u00b1\u00b7]/u.test(char))) continue
      clean += char
      for (let i = 0; i < char.length; i++) {
        starts.push(index)
        ends.push(index + segment.length)
      }
    }
  }
  return { clean, starts, ends }
}

// Merge only when the union is itself a rectangle. Filling a gap (or the
// corners between different baselines) paints pixels belonging to other text.
export function mergePdfHighlightRects(rects) {
  const result = []
  for (const rect of rects) {
    if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)
        || rect.width <= 0 || rect.height <= 0) continue
    let r = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    for (let i = 0; i < result.length;) {
      const other = result[i]
      const right = r.left + r.width, bottom = r.top + r.height
      const otherRight = other.left + other.width, otherBottom = other.top + other.height
      const contains = (r.left <= other.left && r.top <= other.top && right >= otherRight && bottom >= otherBottom)
        || (other.left <= r.left && other.top <= r.top && otherRight >= right && otherBottom >= bottom)
      const sameRow = r.top === other.top && bottom === otherBottom && r.left <= otherRight && other.left <= right
      const sameColumn = r.left === other.left && right === otherRight && r.top <= otherBottom && other.top <= bottom
      if (!contains && !sameRow && !sameColumn) { i++; continue }
      const left = Math.min(r.left, other.left), top = Math.min(r.top, other.top)
      r = { left, top, width: Math.max(right, otherRight) - left, height: Math.max(bottom, otherBottom) - top }
      result.splice(i, 1)
      i = 0
    }
    result.push(r)
  }
  return result.sort((a, b) => a.top - b.top || a.left - b.left)
}

// Merge glyph/symbol/subscript spans belonging to the same sentence line into
// one continuous line box without bridging multi-column gutters. A displayed
// formula has several baselines and wide gaps in a row; what lies in one of the
// `equations` areas gets a single box. A sentence can hold no more than a part of
// a formula, because a large operator or a limit ended it, but it marks the `whole`.
export function mergePdfSentenceLineRects(rects, equations = [], whole = false) {
  const valid = [], formulas = new Map()
  let equation
  for (const rect of rects || []) {
    const width = (rect.right ?? rect.left + rect.width) - rect.left
    const height = (rect.bottom ?? rect.top + rect.height) - rect.top
    if (![rect.left, rect.top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue
    const r = { left: rect.left, top: rect.top, width, height }
    // A tall bracket can start in the row of the formula above; it stays with the piece before it.
    const isInside = equation && across(equation, r) > 0 && shared(equation, r) > height / 3
    equation = isInside ? equation : equations.find(area => holds(area, r))
    if (equation) formulas.set(equation, union(formulas.get(equation) ?? (whole ? { ...equation, width: equation.formulaWidth } : r), r))
    else valid.push(r)
  }
  const lines = []
  for (const r of valid.sort((a, b) => a.top - b.top || a.left - b.left)) {
    const rBottom = r.top + r.height
    const rCenter = r.top + r.height / 2
    const line = lines.find(line => {
      const overlap = Math.min(line.bottom, rBottom) - Math.max(line.top, r.top)
      return overlap >= Math.min(line.height, r.height) * 0.35
        || Math.abs(line.center - rCenter) <= Math.max(line.height, r.height) * 0.6
    })
    if (line) {
      line.rects.push(r)
      line.top = Math.min(line.top, r.top)
      line.bottom = Math.max(line.bottom, rBottom)
      line.height = line.bottom - line.top
      line.center = (line.top + line.bottom) / 2
    } else {
      lines.push({ top: r.top, bottom: rBottom, height: r.height, center: rCenter, rects: [r] })
    }
  }
  for (const [area, box] of formulas) {
    // The text layer draws a tall bracket off its ink, over the row of the formula above.
    const top = Math.max(box.top, area.top)
    lines.push({ top, rects: [{ ...box, top, height: Math.min(bottom(box), bottom(area)) - top }] })
  }
  return lines.sort((a, b) => a.top - b.top).flatMap(line => {
    const boxes = []
    for (const r of line.rects.sort((a, b) => a.left - b.left)) {
      const last = boxes.at(-1)
      if (last && r.left - (last.left + last.width) <= Math.max(last.height, r.height) * 1.5) {
        const right = Math.max(last.left + last.width, r.left + r.width)
        const bottom = Math.max(last.top + last.height, r.top + r.height)
        last.top = Math.min(last.top, r.top)
        last.width = right - last.left
        last.height = bottom - last.top
      } else {
        boxes.push({ left: r.left, top: r.top, width: r.width, height: r.height })
      }
    }
    return boxes
  })
}

const MATH_WORDS = new Set(['log', 'exp', 'max', 'min', 'arg', 'argmax', 'argmin', 'sin', 'cos', 'tan', 'tanh', 'sup', 'inf', 'lim', 'det', 'diag'])
// "MHA(" is a function name, not a word of prose.
const proseWords = text => (text.match(/\p{L}{3,}(?!\p{L}|\s*\()/gu) || [])
  .filter(w => !MATH_WORDS.has(w.toLowerCase()) && !/^\p{Script=Greek}+$/u.test(w))
// "where k = 1" goes on with the sentence around a formula.
const CLAUSE_RE = /^\s*(?:where|with|and|for|if|since|when|then|so|let)\b/i
const PHRASE_RE = /(?:\p{L}{2,}[\s,]+){2}\p{L}{2,}/u

// Whether a line that was picked out by its math symbols can be a displayed formula.
// Links, addresses, chart labels, LaTeX kept as alt text and prose tails have them too.
export function isFormulaText(text) {
  const plain = text.normalize('NFKC')
  if (!/\p{L}/u.test(plain) || PHRASE_RE.test(plain) || /\/\/|@|\bwww\.|\bdoi\b|\barxiv\b|\\\s?[a-z]/i.test(plain)) return false
  // Part of a longer formula can lack a relation sign. Mu is left out: it is also "micro".
  return /[=<>←→↔↦⇐⇒⇔∝\u2208-\u220d\u223c-\u228b]/.test(plain)
    || (/[∑∏∫√∂∇Γ-Ωα-λν-ω]/.test(plain) && proseWords(plain).length < 2)
}

const GIVEN_VALUE_RE = /(?:[\p{L}\p{N}|]+\s*[=<>\u2264\u2265]|[\p{L}\p{N}|]*\s*[\u223c\u2248])\s*[-\u2212]?\d[\d .,*]*(?:e[-\u2212]?\d+)?(?![\d.,*]| *\p{L}(?!\p{L}|\s*[=<>\u2248\u2264\u2265]))/gu
const MATH_RE = /[=<>+\u2212×·^\u2190-\u21ff\u2200-\u22ffΓ-Ω]|(?:^|\P{L})\p{L}{1,2} *[(/]/u

// Whether rows of text have more math than values given to names, like the chart label
// "K = 1" or "Cycle Time = 250ps, CPI = 2.0", and rough numbers such as "∼ 2000". In "= 2x"
// and "= 1 M" the number is a factor, and single letters that no words explain are what is
// left of a sum or a product.
function hasMath(rows) {
  const rest = rows.map(l => l.text).join('\n').normalize('NFKC').replace(GIVEN_VALUE_RE, ' ')
  const letters = new Set(rest.replace(/\(\p{L}\)/gu, ' ').split(/\P{L}+/u).filter(word => word.length === 1))
  return MATH_RE.test(rest) || letters.size > Math.max(1, proseWords(rest).length)
}

// Listings are set in a fixed-width font, formulas are not.
function isCode(rows) {
  const pieces = rows.flatMap(l => l.pieces)
  return pieces.filter(p => p.isCode).length > pieces.length / 2
}

const right = r => r.left + r.width, bottom = r => r.top + r.height
const middle = r => r.top + r.height / 2
const shared = (a, b) => Math.min(bottom(a), bottom(b)) - Math.max(a.top, b.top)
const across = (a, b) => Math.min(right(a), right(b)) - Math.max(a.left, b.left)
const union = (a, b) => {
  const left = Math.min(a.left, b.left), top = Math.min(a.top, b.top)
  return { left, top, width: Math.max(right(a), right(b)) - left, height: Math.max(bottom(a), bottom(b)) - top }
}
const holds = (box, r) => middle(r) >= box.top && middle(r) <= bottom(box)
  && r.left + r.width / 2 >= box.left && r.left + r.width / 2 <= right(box)
const quantile = (values, q) => values.sort((a, b) => a - b)[Math.floor(values.length * q)]
// How far apart, in text heights, the rows of one displayed formula can be.
const ROW_GAP = 1.2

// Neighbouring pieces on one row, joined into lines.
function textLines(pieces, em) {
  const lines = []
  for (const piece of pieces) {
    const line = lines.at(-1), gap = line ? piece.left - right(line) : Infinity
    if (line && gap <= em * 1.5 && gap >= -em && shared(line, piece) > 0) {
      Object.assign(line, union(line, piece))
      line.text += ` ${piece.text}`
      line.pieces.push(piece)
    } else lines.push({ ...piece, pieces: [piece] })
  }
  for (const line of lines) {
    const text = line.text.normalize('NFKC')
    // "by" or "as:" can be all that is left of a sentence.
    line.hasWord = proseWords(text).length > 0 || /^\p{L}{2}[^\p{L}\p{N}]*$/u.test(text)
    line.isPhrase = PHRASE_RE.test(text) || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}/u.test(text)
  }
  return lines
}

// Short phrases can be words in a fraction; only longer lines show the text margin.
const wideLines = (phrases, edge) => phrases.filter(l => l.width >= (edge - l.left) / 2)
const textMargin = phrases => quantile(phrases.map(l => l.left), 0.5) ?? -Infinity
// Where the text of a line starts, after a bullet.
const textLeft = line => (line.pieces.find(p => /[\p{L}\p{N}=]/u.test(p.text)) ?? line).left

// Prose touches a column margin; a displayed formula is set apart from both.
function proseLines(column, margin, edge, em) {
  const prose = column.filter(l => (l.hasWord && Math.abs(l.left - margin) <= em * 0.5)
    || (l.isPhrase && (right(l) >= edge - em || l.left <= margin + em * 2.5)))
  // The last line of a list item is indented and can be too short for a phrase; it follows a full line.
  prose.push(...column.filter(l => l.hasWord && !prose.includes(l) && l.left <= margin + em * 2.5
    && prose.some(p => right(p) >= edge - em && middle(l) > middle(p) && shared(l, p) >= -em * 0.6)))
  // Inline math splits a prose line, so its neighbours on the same line follow, tall brackets as well.
  for (let i = 0; i < prose.length; i++) {
    for (const l of column) {
      if (prose.includes(l)) continue
      const gap = Math.max(l.left - right(prose[i]), prose[i].left - right(l))
      if (gap <= em * 1.5 && shared(l, prose[i]) >= Math.min(l.height, prose[i].height) * 0.5) prose.push(l)
    }
  }
  return prose
}

// Two numbered equations in a row part at the widest gap between their rows;
// rows set equally far apart go to the nearer number. Only full-size letters tell
// where a row is: roots and scripts reach into the space between rows.
function rowBorder(upper, lower, rows, em) {
  const letters = rows.filter(p => p.height >= em * 0.8 && /[\p{L}\p{N}]/u.test(p.text)
    && middle(p) >= middle(upper) - em / 2 && middle(p) <= middle(lower) + em / 2)
  const bands = []
  for (const p of [...letters, upper, lower].sort((a, b) => a.top - b.top)) {
    const band = bands.at(-1)
    if (band && p.top < band.bottom) band.bottom = Math.max(band.bottom, bottom(p))
    else bands.push({ top: p.top, bottom: bottom(p) })
  }
  const gaps = bands.slice(1).map((band, i) => ({ size: band.top - bands[i].bottom, at: (band.top + bands[i].bottom) / 2 }))
  const widest = Math.max(...gaps.map(gap => gap.size))
  const halfway = (middle(upper) + middle(lower)) / 2
  return gaps.filter(gap => gap.size >= widest * 0.8).map(gap => gap.at)
    .sort((a, b) => Math.abs(a - halfway) - Math.abs(b - halfway))[0] ?? halfway
}

// The part of an equation box that holds the formula itself: without the
// right-hand number, such as "(2)", and without prose lines the box ran into.
// `pieces` are text-layer rectangles in reading order; `number` is 'own' for the
// number of this equation and 'other' for one that has a box of its own.
// A box can hold more than its formula, so by default only close rows belong together.
// Returns null when the box has no separate number to orient by.
export function equationFormulaRect(box, pieces, rowGap = 0.6) {
  const own = pieces.filter(p => p.number === 'own' && holds(box, p))
  if (!own.length) return null
  // Aligned equations can share one box and have a column of numbers.
  const edge = Math.max(...own.map(right))
  const numbers = own.filter(n => edge - right(n) <= n.height)
  const others = pieces.filter(p => p.number && !numbers.includes(p) && Math.abs(edge - right(p)) <= p.height)
  const numberLeft = Math.min(...numbers.map(n => n.left))
  const em = numbers[0].height

  const lines = textLines(pieces.filter(p => !numbers.includes(p) && !others.includes(p)), em)
  const margin = textMargin(wideLines(lines.filter(l => right(l) > box.left && l.left < edge && l.isPhrase), edge))
  // Only this text column counts: no margin line numbers and no column beside it.
  const column = lines.filter(l => right(l) > margin && l.left < edge)
  const onNumberRow = r => numbers.some(n => shared(n, r) >= Math.min(n.height, r.height) * 0.5 && right(r) <= n.left)
  const prose = proseLines(column.filter(l => !onNumberRow(l)), margin, edge, em)

  // A formula too wide for its number pushes the number onto a line of its own.
  const rows = column.filter(l => !prose.includes(l)).flatMap(l => l.pieces)
    .filter(p => right(p) <= numberLeft + 1 || (right(p) <= edge + 1 && numbers.every(n => shared(n, p) < n.height * 0.3)))
  const byRow = (a, b) => middle(a) - middle(b)
  const first = [...numbers].sort(byRow)[0], last = [...numbers].sort(byRow).at(-1)
  const previous = others.filter(p => middle(p) < middle(first)).sort(byRow).at(-1)
  const next = others.filter(p => middle(p) > middle(last)).sort(byRow)[0]
  const ceiling = previous ? rowBorder(previous, first, rows, em) : -Infinity
  const floor = next ? rowBorder(last, next, rows, em) : Infinity
  let open = rows.filter(p => shared(p, box) >= 0 && middle(p) > ceiling && middle(p) < floor)
  let formula = null
  let reach = numbers.reduce(union)
  for (let grown = true; grown;) {
    // The box can start inside the formula, so follow the formula past its left edge.
    const near = open.filter(p => shared(p, reach) >= -em * rowGap
      && (right(p) > box.left || (formula && formula.left - right(p) <= em)))
    grown = near.length > 0
    for (const p of near) {
      formula = formula ? union(formula, p) : { left: p.left, top: p.top, width: p.width, height: p.height }
      reach = union(reach, p)
    }
    open = open.filter(p => !near.includes(p))
  }
  if (!formula) return null

  // Large operators and brackets draw outside their text box, so leave some room.
  const blockers = [...prose, ...others, ...numbers].filter(p => shared(p, formula) < Math.min(p.height, em) * 0.5)
  const above = blockers.filter(p => middle(p) < middle(formula)).map(bottom)
  // A number right under the formula leaves the space above its digits to the brackets.
  const below = blockers.filter(p => middle(p) > middle(formula)).map(p => p.number ? p.top + p.height * 0.15 : p.top)
  const x0 = Math.min(formula.left, Math.max(box.left, formula.left - em * 0.4))
  const limit = right(formula) > numberLeft ? right(box) : Math.min(right(box), numberLeft)
  const x1 = Math.max(right(formula), Math.min(limit, right(formula) + em * 0.4))
  // A tall bracket can reach into the next row; the border between the rows still holds.
  const y0 = Math.max(ceiling, Math.min(formula.top, Math.max(box.top, formula.top - em * 0.5, ...above)))
  const y1 = Math.min(floor, Math.max(bottom(formula), Math.min(bottom(box), bottom(formula) + em * 0.5, ...below)))
  return { left: x0, top: y0, width: x1 - x0, height: y1 - y0 }
}

// Displayed formulas that have no box yet. Fractions, limits and further rows split one
// formula over many text lines, so the lines found on the page (`found`, each a list of
// rectangles) grow into the formula around them. Rows with a number each at the right
// margin stay apart; a block includes its number and names it in `number`.
// The distances, in text heights, were set on 721 pages of real papers, books and slides
// and checked on 101 others.
export function equationBlocks(found, pieces) {
  const seeds = found.filter(rects => rects.length).map(rects => rects.reduce(union))
  const body = quantile(pieces.map(p => p.height), 0.5)
  const lines = [...textLines(pieces.filter(p => !p.id), body), ...pieces.filter(p => p.id).map(p => ({ ...p, pieces: [p] }))]
  const pageEnd = Math.max(...lines.map(bottom))
  const blocks = []
  for (const seed of seeds) {
    if (blocks.some(b => b.pieces.some(p => holds(seed, p)))) continue
    // The text next to the formula shows its size and margin; lists and references differ.
    const phrases = lines.filter(l => l.isPhrase && across(l, seed) > 0).sort((a, b) => shared(b, seed) - shared(a, seed))
    const em = quantile(phrases.slice(0, 8).map(l => l.pieces[0].height), 0.5) || body
    const edge = quantile(phrases.map(right), 0.75) ?? Math.max(...lines.map(right))
    const margin = textMargin(wideLines(phrases, edge).slice(0, 8))
    // Short text lines end before their column does; it goes on to where the next one begins.
    const nextColumn = Math.min(...lines.filter(l => l.isPhrase && l.left >= edge).map(l => l.left))
    const column = lines.filter(l => right(l) > margin && l.left < nextColumn)
    const prose = proseLines(column, margin, edge, em)
    // Table rows, listings and the lines of a paragraph follow each other at one left edge.
    // A displayed formula has space around it or starts elsewhere.
    const isStacked = rows => column.some(l => !rows.includes(l) && rows.some(row =>
      Math.min(Math.abs(l.left - row.left), Math.abs(textLeft(l) - textLeft(row))) <= em * 0.5
      && Math.abs(shared(l, row)) <= em * 0.6))
    const isDisplayed = rows => hasMath(rows) && !isCode(rows) && !isStacked(rows)
    // A number at the text edge, or alone further right. Others, like the one in f(1), are part of a formula.
    const tags = column.filter(l => l.id && !prose.includes(l) && right(l) >= edge - em * 1.5
      && (right(l) <= edge + em * 1.5 || !column.some(o => o !== l && shared(o, l) > 0 && across(o, l) > -em)))
    const taken = new Set(blocks.flatMap(b => b.pieces))
    const open = column.filter(l => !prose.includes(l) && !tags.includes(l) && !(bottom(l) === pageEnd && /^\s*\d+\s*$/.test(l.text)))
      .flatMap(line => line.pieces.map(piece => ({ piece, line }))).filter(({ piece }) => !taken.has(piece))
    const members = open.filter(({ piece }) => holds(seed, piece)).map(({ piece }) => piece)
    if (!members.length) {
      // Inline math needs no box, but a line at the text margin can be a formula with words in it.
      const rows = prose.filter(l => l.pieces.some(p => holds(seed, p)))
      if (rows.length) blocks.push({ ...seed, pieces: rows.flatMap(l => l.pieces),
        isFormula: rows.every(l => !CLAUSE_RE.test(l.text) && l.pieces.every(p => holds(seed, p))) && isDisplayed(rows) })
      continue
    }

    const blockers = [...prose, ...blocks]
    let block = members.reduce(union), rest = open.filter(({ piece }) => !members.includes(piece))
    for (let count = 0; count < members.length;) {
      count = members.length
      rest = rest.filter(({ piece, line }) => {
        const next = union(block, piece)
        if (shared(piece, block) < -em * ROW_GAP || across(piece, block) < -em * 5
          // Words can stand beside symbols, as in a fraction; a phrase on a row of its own is a caption or a heading.
          || (line.isPhrase && !members.some(m => shared(m, piece) > 0))
          // Prose between two formulas keeps them apart.
          || prose.some(l => middle(l) > Math.min(bottom(block), bottom(piece)) && middle(l) < Math.max(block.top, piece.top))
          || blockers.some(b => across(b, next) > 0 && shared(b, next) > Math.min(b.height, em) * 0.5)) return true
        block = next
        members.push(piece)
        return false
      })
    }
    // Tables, listings and chart labels are full of words.
    const isWordy = proseWords(members.map(p => p.text).join(' ').normalize('NFKC')).length > 12
    const own = tags.filter(tag => shared(tag, block) > -em * 0.6).sort((a, b) => a.top - b.top)
    const borders = own.slice(1).map((tag, i) => rowBorder(own[i], tag, members, em))
    for (const [i, tag] of (own.length ? own : [null]).entries()) {
      const part = members.filter(p => middle(p) > (borders[i - 1] ?? -Infinity) && middle(p) <= (borders[i] ?? Infinity))
      if (!part.length) continue
      const all = [...part, ...tag?.pieces ?? []], rows = column.filter(l => l.pieces.some(p => part.includes(p)))
      blocks.push({ ...all.reduce(union), pieces: all, number: tag?.id,
        isFormula: Boolean(tag) || (!isWordy && isDisplayed(rows)) })
    }
  }
  // The other blocks were kept until here so that no formula grew into them.
  return blocks.filter(block => block.isFormula)
}

// The same numbers as in backend/services/pdf_parser.py: "(3)", "(1.4)", "(A-1)", "(II.3)", "(3a)", "（３．２）"
const EQUATION_NUMBER_RE = /[(（]\s*((?:(?:[IVXLCDM]+[.\-‐‑–—−]|[A-Z][.\-‐‑–—−]?)?\d{1,3}|[０-９]{1,3})(?:[.\-‐‑–—−．][\d０-９]{1,3})*[a-z]?|[IVXLCDM]+)\s*[)）]/g

// Text pieces for equationFormulaRect. A number can share a run with its formula,
// so runs are cut at every number. `measure(start, end)` returns the rectangles of
// a stretch of `fullText`; each run has { start, end, rect }.
export function equationPieces(fullText, runs, measure) {
  const matches = [...fullText.matchAll(EQUATION_NUMBER_RE)]
  const pieces = []
  const cut = (start, end, id) => {
    const text = fullText.slice(start, end)
    const from = start + text.length - text.trimStart().length
    const to = start + text.trimEnd().length
    if (to > from) for (const rect of measure(from, to)) pieces.push({ ...rect, text: text.trim(), id })
  }
  for (const run of runs) {
    const inside = matches.filter(m => m.index < run.end && m.index + m[0].length > run.start)
    if (!inside.length) {
      pieces.push({ ...run.rect, text: fullText.slice(run.start, run.end) })
      continue
    }
    let start = run.start
    for (const m of inside) {
      cut(start, Math.max(start, m.index))
      // A number spread over several runs is measured once, where it starts.
      if (m.index >= run.start) cut(m.index, m.index + m[0].length, m[1].normalize('NFKC').replace(/[‐‑–—−]/g, '-'))
      start = Math.max(start, Math.min(run.end, m.index + m[0].length))
    }
    cut(start, run.end)
  }
  return pieces
}

// The same pieces from PDF.js text content, for pages that are not on screen.
export function textContentPieces({ items, styles }, viewport) {
  const [a, b, c, d, e, f] = viewport.transform
  let fullText = ''
  const runs = []
  for (const item of items) {
    if (!item.str?.trim()) continue
    const [ia, ib, ic, id, x, y] = item.transform
    const height = Math.hypot(a * ic + c * id, b * ic + d * id)
    // Sideways text never belongs to a displayed equation.
    if (Math.abs(b * ia + d * ib) > 0.01 * Math.abs(a * ia + c * ib) || !(height > 0)) continue
    if (fullText) fullText += ' '
    const start = fullText.length
    fullText += item.str
    const rect = { left: a * x + c * y + e, top: b * x + d * y + f - height * (styles?.[item.fontName]?.ascent || 0.8), width: item.width * viewport.scale, height }
    runs.push({ start, end: fullText.length, rect })
  }
  // Characters are not measured here; their share of the run is close enough.
  const measure = (start, end) => runs.filter(run => run.start < end && run.end > start).map(({ start: s, end: t, rect }) => {
    const step = rect.width / (t - s), from = Math.max(s, start), to = Math.min(t, end)
    return { ...rect, left: rect.left + (from - s) * step, width: (to - from) * step }
  }).reduce((all, r) => {
    const last = all.at(-1)
    if (last && r.left - (last.left + last.width) <= r.height) last.width = r.left + r.width - last.left
    else all.push(r)
    return all
  }, [])
  return equationPieces(fullText, runs, measure)
}

// The formula inside a target's box, both in percent of the page; `right` is where its
// number ends. `labels` are the labels of all equations on the page; without a number to
// go by the box stays.
export function equationDisplayRect(target, labels, pieces, width, height) {
  const number = label => /^Equation\s+(\S+)/.exec(label)?.[1]
  const known = target.equationNumber ?? number(target.label), taken = new Set(labels.map(number))
  // Without a number of its own, "(X)" in RMS(X) must not pass for one.
  const isOwn = id => id === known || (target.label !== 'Equation' && !taken.has(id))
  // The "(X)" that ends a text line is no neighbour of (7) either.
  const isNumber = id => !known || /\d/.test(id) === /\d/.test(known)
  const box = { left: target.left / 100 * width, top: target.top / 100 * height, width: target.width / 100 * width, height: target.height / 100 * height }
  // MinerU's boxes end before the number, so reach to the nearest one on their rows.
  const tag = pieces.filter(p => p.id && p.id === known && right(p) > box.left && middle(p) >= box.top && middle(p) <= bottom(box))
    .sort((a, b) => a.left - b.left)[0]
  if (tag) box.width = Math.max(box.width, right(tag) - box.left)
  const rect = equationFormulaRect(
    box,
    pieces.map(p => p.id && isNumber(p.id) ? { ...p, number: isOwn(p.id) ? 'own' : 'other' } : p),
    // The box of an unnumbered target came from equationBlocks and holds nothing else.
    target.label === 'Equation' ? ROW_GAP : undefined,
  )
  return rect
    ? { left: rect.left / width * 100, top: rect.top / height * 100, width: rect.width / width * 100, height: rect.height / height * 100,
      right: Math.max(right(rect), right(box)) / width * 100 }
    : target
}

export function sentenceCharParts(range) {
  const parts = range.charParts ?? [{ start: range.charStart, end: range.charEnd }]
  const result = []
  for (const part of parts.filter(p => Number.isInteger(p.start) && Number.isInteger(p.end)
    && p.start >= 0 && p.end > p.start).sort((a, b) => a.start - b.start)) {
    const last = result.at(-1)
    if (last && part.start <= last.end) last.end = Math.max(last.end, part.end)
    else result.push({ start: part.start, end: part.end })
  }
  return result
}

// Big operators are drawn off their line, and the width of a letter is only estimated, so a letter can miss its
// glyph box. A few such letters, with the blanks around them, do not cut a sentence.
const SMALL_GAP = 7

export function inSmallGap({ charParts = [] }, index) {
  return charParts.some((part, i) => i && index >= charParts[i - 1].end && index < part.start
    && part.start - charParts[i - 1].end <= SMALL_GAP)
}

export function contiguousSentenceBounds(range, fullText) {
  const parts = sentenceCharParts(range)
  if (!parts.length || parts.at(-1).end > fullText.length) return null
  if (parts.some((part, index) => index && part.start - parts[index - 1].end > SMALL_GAP
    && fullText.slice(parts[index - 1].end, part.start).trim())) return null
  return { start: parts[0].start, end: parts.at(-1).end }
}

export function mappedSentenceRange(ranges, sentenceIdx) {
  const parts = ranges.filter(r => (r.originalSentenceIdx ?? r.sentenceIdx) === sentenceIdx)
  if (!parts.length) return null
  const charParts = sentenceCharParts({ charParts: parts.flatMap(sentenceCharParts) })
  return { ...parts[0], sentenceIdx, isEquation: false, charParts,
    charStart: charParts[0]?.start ?? -1, charEnd: charParts.at(-1)?.end ?? -1 }
}

// A sentence the backend could not pin to PDF glyphs (MinerU LaTeX, paragraphs
// merged across columns) keeps hover and translation pairing through the
// text-layer alignment. Exactly mapped sentences are never replaced, and a
// phrase repeated on the page is ambiguous, so no copy is guessed.
export function fillUnmappedRanges(ranges, fullText, align) {
  if (ranges.every(range => range.charParts?.length)) return ranges
  const page = normalizePdfText(fullText).clean
  const aligned = align()
  return ranges.map((range, index) => {
    const match = aligned[index]
    if (range.charParts?.length || !(match?.end > match?.start)) return range
    const text = normalizePdfText(fullText.slice(match.start, match.end)).clean
    return text && page.indexOf(text) === page.lastIndexOf(text) ? match : range
  })
}

// PyMuPDF uses the unrotated visible-page top left; PDF.js uses PDF bottom left.
export function projectSourceRects(mapping, viewport) {
  if (mapping?.status !== 'exact' || mapping.coordinate_space !== 'unrotated-top-left') return []
  const { pageX, pageY, pageHeight } = viewport.rawDims
  // Keep original glyph boxes for both hit testing and drawing. In particular,
  // never use display line boxes to decide which PDF.js characters belong here.
  const sourceBoxes = (mapping.segments || []).flatMap(segment => segment.rects || [])
  return sourceBoxes.flatMap(box => {
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)
        || box[2] <= box[0] || box[3] <= box[1]) return []
    const [x0, y0] = viewport.convertToViewportPoint(pageX + box[0], pageY + pageHeight - box[3])
    const [x1, y1] = viewport.convertToViewportPoint(pageX + box[2], pageY + pageHeight - box[1])
    return [{ left: Math.min(x0, x1), top: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }]
  })
}

export function sourceMappingMatchesRevision(mapping, revision) {
  return Boolean(mapping && revision && (mapping.layout_revision || mapping.source_revision) === revision)
}
