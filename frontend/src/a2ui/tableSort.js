/**
 * Strict numeric/unit comparator for A2UI Table sorting.
 * Only parses values as numeric when the entire cell matches a clean signed number
 * plus optional scientific/metric unit suffix — preventing model names such as
 * "ResNet-50" or "GPT-4" from being misparsed as negative numbers (-50, -4).
 */

const PURE_NUMERIC_UNIT_RE = /^\s*([+-]?\d{1,3}(?:,\d{3})*(?:\.\d+)?|[+-]?\d+(?:\.\d+)?)\s*(%|ms|s|sec|min|h|GB|MB|KB|TB|M|B|K|x|×|pp|pts|dB|Hz|kHz|MHz|GHz)?\s*$/i

function parseNumericCell(raw) {
  if (typeof raw !== 'string') return null
  const m = PURE_NUMERIC_UNIT_RE.exec(raw)
  if (!m) return null
  const num = Number(m[1].replace(/,/g, ''))
  return Number.isFinite(num) ? num : null
}

export function compareTableCellValues(rawA, rawB, sortDir = 1) {
  const av = String(rawA ?? '').trim()
  const bv = String(rawB ?? '').trim()
  const an = parseNumericCell(av)
  const bn = parseNumericCell(bv)
  if (an !== null && bn !== null) {
    return (an - bn) * sortDir
  }
  return av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' }) * sortDir
}
