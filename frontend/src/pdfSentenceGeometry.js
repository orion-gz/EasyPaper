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
// one continuous line box without bridging multi-column gutters.
export function mergePdfSentenceLineRects(rects) {
  const valid = []
  for (const rect of rects || []) {
    const width = (rect.right ?? rect.left + rect.width) - rect.left
    const height = (rect.bottom ?? rect.top + rect.height) - rect.top
    if ([rect.left, rect.top, width, height].every(Number.isFinite) && width > 0 && height > 0) {
      valid.push({ left: rect.left, top: rect.top, width, height })
    }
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
  return lines.flatMap(line => {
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

export function contiguousSentenceBounds(range, fullText) {
  const parts = sentenceCharParts(range)
  if (!parts.length || parts.at(-1).end > fullText.length) return null
  if (parts.some((part, index) => index && fullText.slice(parts[index - 1].end, part.start).trim())) return null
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
