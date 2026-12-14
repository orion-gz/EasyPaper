/**
 * Pure layout & scaling math for declarative A2UI empirical charts
 * (`LineScatterChart` and `MatrixHeatmap`). Zero DOM dependencies so it
 * can be unit-tested directly under Node.
 */

const DEFAULT_PLOT_WIDTH = 380
const DEFAULT_PLOT_HEIGHT = 204

function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string') {
    const trimmed = v.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function formatCompactTick(num, decimals = null) {
  if (typeof num !== 'number' || !Number.isFinite(num)) return ''
  const abs = Math.abs(num)
  if (abs === 0) return '0'
  if (abs >= 1e12 || abs < 0.001) return num.toExponential(1)
  if (abs >= 1e9) return `${Number((num / 1e9).toFixed(1))}B`
  if (abs >= 1e6) return `${Number((num / 1e6).toFixed(1))}M`
  if (abs >= 1e4) return `${Number((num / 1e3).toFixed(1))}k`
  if (Number.isInteger(num)) return String(num)
  if (typeof decimals === 'number' && decimals >= 0 && decimals <= 6) {
    return String(Number(num.toFixed(decimals)))
  }
  if (abs >= 100) return String(Number(num.toFixed(1)))
  return String(Number(num.toFixed(2)))
}

function formatLogPowerTick(exp) {
  const val = Math.pow(10, exp)
  if (exp >= 0 && exp <= 3) return String(Math.round(val))
  if (exp === 4) return '10k'
  if (exp === 5) return '100k'
  if (exp === 6) return '1M'
  if (exp === 7) return '10M'
  if (exp === 8) return '100M'
  if (exp === 9) return '1B'
  if (exp === -1) return '0.1'
  if (exp === -2) return '0.01'
  return `1e${exp}`
}

function linearTickDecimals(minV, maxV) {
  const span = Math.abs(maxV - minV)
  if (!Number.isFinite(span) || span <= 0) return null
  if (span < 0.005) return 4
  if (span < 0.05) return 3
  return null
}

function buildSafeDomain(rawMin, rawMax, { padRatio, singlePad }) {
  const halfSpan = rawMax / 2 - rawMin / 2
  if (!Number.isFinite(halfSpan) || halfSpan <= 0) {
    const pad = Number.isFinite(singlePad) && singlePad > 0 ? singlePad : 1
    let dMin = rawMin - pad
    let dMax = rawMax + pad
    if (!Number.isFinite(dMin)) dMin = rawMin
    if (!Number.isFinite(dMax)) dMax = rawMax
    return [dMin, dMax]
  }
  const fullSpan = rawMax - rawMin
  const pad = Number.isFinite(fullSpan) ? fullSpan * padRatio : halfSpan * padRatio
  const candMin = rawMin - pad
  const candMax = rawMax + pad
  return [
    Number.isFinite(candMin) ? candMin : rawMin,
    Number.isFinite(candMax) ? candMax : rawMax,
  ]
}

function safeFraction(v, dMin, dMax) {
  const fullSpan = dMax - dMin
  if (Number.isFinite(fullSpan) && fullSpan > 0) {
    const ratio = (v - dMin) / fullSpan
    if (Number.isFinite(ratio)) return ratio
  }
  const halfSpan = dMax / 2 - dMin / 2
  if (Number.isFinite(halfSpan) && halfSpan > 0) {
    const ratio = (v / 2 - dMin / 2) / halfSpan
    if (Number.isFinite(ratio)) return ratio
  }
  return 0.5
}

/**
 * Compute SVG geometry for a multi-series line/scatter chart.
 *
 * @param {Array<{label:string, color?:string, dashed?:boolean, points:Array<{x:number, y:number, label?:string, highlight?:boolean, doc_id?:string, page_num?:number}>}>} rawSeries
 * @param {{ xScale?: 'linear'|'log', width?: number, height?: number, padL?: number, padR?: number, padT?: number, padB?: number, hasXLabel?: boolean, hasYLabel?: boolean }} [options]
 */
export function computeLineScatterLayout(rawSeries = [], options = {}) {
  const xScale = options.xScale === 'log' ? 'log' : 'linear'
  const width = Number.isFinite(options.width) && options.width > 80 ? options.width : DEFAULT_PLOT_WIDTH
  const height = Number.isFinite(options.height) && options.height > 80 ? options.height : DEFAULT_PLOT_HEIGHT
  const padL = Number.isFinite(options.padL) ? options.padL : (options.hasYLabel ? 56 : 44)
  const padR = Number.isFinite(options.padR) ? options.padR : 16
  const padT = Number.isFinite(options.padT) ? options.padT : 14
  const padB = Number.isFinite(options.padB) ? options.padB : (options.hasXLabel ? 36 : 24)
  const plotW = Math.max(40, width - padL - padR)
  const plotH = Math.max(40, height - padT - padB)

  const cleanedSeries = []
  let rawTxMin = Infinity
  let rawTxMax = -Infinity
  let rawYMin = Infinity
  let rawYMax = -Infinity

  for (const ser of Array.isArray(rawSeries) ? rawSeries : []) {
    if (!ser || typeof ser !== 'object' || !Array.isArray(ser.points)) continue
    const pts = []
    for (const pt of ser.points) {
      if (!pt || typeof pt !== 'object') continue
      const x = toFiniteNumber(pt.x)
      const y = toFiniteNumber(pt.y)
      if (x === null || y === null) continue
      if (xScale === 'log' && x <= 0) continue
      const tx = xScale === 'log' ? Math.log10(x) : x
      if (!Number.isFinite(tx)) continue
      if (tx < rawTxMin) rawTxMin = tx
      if (tx > rawTxMax) rawTxMax = tx
      if (y < rawYMin) rawYMin = y
      if (y > rawYMax) rawYMax = y
      pts.push({ ...pt, x, y, tx })
    }
    if (pts.length) {
      cleanedSeries.push({
        label: String(ser.label || ''),
        color: ser.color || null,
        dashed: Boolean(ser.dashed),
        points: pts,
      })
    }
  }

  if (!cleanedSeries.length) {
    return {
      width,
      height,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      xScale,
      series: [],
      xTicks: [],
      yTicks: [],
      zeroX: null,
      zeroY: null,
    }
  }

  const [domXMin, domXMax] = buildSafeDomain(rawTxMin, rawTxMax, {
    padRatio: 0.06,
    singlePad: xScale === 'log' ? 0.5 : Math.max(1, Math.min(1e300, Math.abs(rawTxMin) * 0.1 || 1)),
  })
  const [domYMin, domYMax] = buildSafeDomain(rawYMin, rawYMax, {
    padRatio: 0.12,
    singlePad: Math.max(1, Math.min(1e300, Math.abs(rawYMin) * 0.1 || 1)),
  })

  const mapX = (tx) => padL + safeFraction(tx, domXMin, domXMax) * plotW
  const mapY = (y) => padT + plotH - safeFraction(y, domYMin, domYMax) * plotH

  const series = cleanedSeries.map((ser) => {
    const mappedPoints = ser.points.map((pt) => ({
      x: pt.x,
      y: pt.y,
      cx: mapX(pt.tx),
      cy: mapY(pt.y),
      label: pt.label || '',
      highlight: Boolean(pt.highlight),
      doc_id: pt.doc_id || undefined,
      page_num: pt.page_num || undefined,
    }))
    const pathD = mappedPoints.length >= 2
      ? mappedPoints.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.cx.toFixed(1)} ${p.cy.toFixed(1)}`).join(' ')
      : ''
    return {
      label: ser.label,
      color: ser.color,
      dashed: ser.dashed,
      points: mappedPoints,
      pathD,
    }
  })

  // Build readable X ticks without adjacent crowding on log axes
  const xTicks = []
  if (xScale === 'log') {
    const minExp = Math.ceil(domXMin - 1e-9)
    const maxExp = Math.floor(domXMax + 1e-9)
    const exps = []
    for (let e = minExp; e <= maxExp && exps.length < 400; e += 1) exps.push(e)
    if (exps.length >= 2) {
      const targetMaxTicks = 5
      const picked = []
      if (exps.length <= targetMaxTicks) {
        picked.push(...exps)
      } else {
        const step = (exps.length - 1) / (targetMaxTicks - 1)
        const seen = new Set()
        for (let k = 0; k < targetMaxTicks; k += 1) {
          const e = exps[Math.round(k * step)]
          if (!seen.has(e)) {
            seen.add(e)
            picked.push(e)
          }
        }
      }
      picked.forEach((e) => {
        xTicks.push({ pos: mapX(e), value: Math.pow(10, e), label: formatLogPowerTick(e) })
      })
    } else {
      const midTx = rawTxMin / 2 + rawTxMax / 2
      const anchors = rawTxMax > rawTxMin ? [rawTxMin, midTx, rawTxMax] : [rawTxMin]
      anchors.forEach((t) => {
        const val = Math.pow(10, t)
        xTicks.push({ pos: mapX(t), value: val, label: formatCompactTick(val) })
      })
    }
  } else {
    const midX = rawTxMin / 2 + rawTxMax / 2
    const xDec = linearTickDecimals(rawTxMin, rawTxMax)
    const anchors = rawTxMax > rawTxMin ? [rawTxMin, midX, rawTxMax] : [rawTxMin]
    anchors.forEach((v) => {
      xTicks.push({ pos: mapX(v), value: v, label: formatCompactTick(v, xDec) })
    })
  }

  // Build readable Y ticks with adaptive decimals for narrow ranges
  const yTicks = []
  const midY = rawYMin / 2 + rawYMax / 2
  const yDec = linearTickDecimals(rawYMin, rawYMax)
  const yAnchors = rawYMax > rawYMin ? [rawYMin, midY, rawYMax] : [rawYMin]
  yAnchors.forEach((v) => {
    yTicks.push({ pos: mapY(v), value: v, label: formatCompactTick(v, yDec) })
  })

  const zeroX = xScale === 'linear' && domXMin < 0 && domXMax > 0 ? mapX(0) : null
  const zeroY = domYMin < 0 && domYMax > 0 ? mapY(0) : null

  return {
    width,
    height,
    padL,
    padR,
    padT,
    padB,
    plotW,
    plotH,
    xScale,
    series,
    xTicks,
    yTicks,
    zeroX,
    zeroY,
  }
}

/**
 * Compute normalization bounds for a 2D numeric heatmap matrix.
 *
 * @param {number[][]} values
 * @param {number|null} [explicitMin]
 * @param {number|null} [explicitMax]
 */
export function computeHeatmapScale(values, explicitMin = null, explicitMax = null) {
  let dataMin = Infinity
  let dataMax = -Infinity
  if (Array.isArray(values)) {
    for (const row of values) {
      if (!Array.isArray(row)) continue
      for (const cell of row) {
        const num = toFiniteNumber(cell)
        if (num === null) continue
        if (num < dataMin) dataMin = num
        if (num > dataMax) dataMax = num
      }
    }
  }

  if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
    dataMin = 0
    dataMax = 1
  }

  const cleanExpMin = toFiniteNumber(explicitMin)
  const cleanExpMax = toFiniteNumber(explicitMax)
  const hasExplicit = cleanExpMin !== null && cleanExpMax !== null && cleanExpMax > cleanExpMin
  const min = hasExplicit ? cleanExpMin : dataMin
  const max = hasExplicit ? cleanExpMax : dataMax

  const normalize = (v) => {
    const num = toFiniteNumber(v)
    if (num === null) return 0
    if (max <= min) return 0.5
    const ratio = safeFraction(num, min, max)
    return Math.max(0, Math.min(1, ratio))
  }

  return { min, max, normalize }
}
