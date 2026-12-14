/**
 * Safe zero-`eval` recursive-descent mathematical expression parser & evaluator
 * for EasyPaper's declarative `FormulaExplorer` A2UI widget.
 */

const FORBIDDEN_NAMES = new Set(['__proto__', 'constructor', 'prototype', 'window', 'document', 'globalThis', 'eval', 'Function'])
const MAX_EXPR_LEN = 200
const MAX_DEPTH = 24

const CONSTANTS = Object.freeze({
  pi: Math.PI,
  e: Math.E,
})

const UNARY_FUNCS = Object.freeze({
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  log: Math.log,
  ln: Math.log,
  sqrt: Math.sqrt,
  abs: Math.abs,
  tanh: Math.tanh,
  sigmoid: (v) => 1 / (1 + Math.exp(-v)),
  relu: (v) => (v > 0 ? v : 0),
  floor: Math.floor,
  ceil: Math.ceil,
})

const BINARY_FUNCS = Object.freeze({
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
})

function hasOwn(obj, key) {
  return obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)
}

function tokenizeMath(src) {
  if (typeof src !== 'string') return null
  const text = src.trim()
  if (!text || text.length > MAX_EXPR_LEN) return null
  const tokens = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < text.length && text[i + 1] >= '0' && text[i + 1] <= '9')) {
      const start = i
      let hasDot = false
      while (i < text.length) {
        const c = text[i]
        if (c >= '0' && c <= '9') i += 1
        else if (c === '.' && !hasDot) { hasDot = true; i += 1 }
        else break
      }
      // Optional scientific notation exponent (e.g. 1e-5, 2.5E+3)
      if (i < text.length && (text[i] === 'e' || text[i] === 'E')) {
        let j = i + 1
        if (j < text.length && (text[j] === '+' || text[j] === '-')) j += 1
        const expDigitsStart = j
        while (j < text.length && text[j] >= '0' && text[j] <= '9') j += 1
        if (j > expDigitsStart) i = j
      }
      const num = Number(text.slice(start, i))
      if (!Number.isFinite(num)) return null
      tokens.push({ kind: 'NUM', value: num })
      continue
    }
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const start = i
      i += 1
      while (i < text.length) {
        const c = text[i]
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c === '_') i += 1
        else break
      }
      const ident = text.slice(start, i)
      if (FORBIDDEN_NAMES.has(ident)) return null
      tokens.push({ kind: 'IDENT', value: ident })
      continue
    }
    if ('+-*/^(),'.includes(ch)) {
      tokens.push({ kind: ch, value: ch })
      i += 1
      continue
    }
    return null
  }
  tokens.push({ kind: 'EOF', value: null })
  return tokens
}

export function parseMathExpression(expr) {
  const tokens = tokenizeMath(expr)
  if (!tokens) return null
  let pos = 0
  const peek = () => tokens[pos] || tokens[tokens.length - 1]
  const next = () => tokens[pos++]

  function parseAddSub(depth) {
    if (depth > MAX_DEPTH) return null
    let left = parseMulDiv(depth)
    if (!left) return null
    while (peek().kind === '+' || peek().kind === '-') {
      const op = next().kind
      const right = parseMulDiv(depth)
      if (!right) return null
      left = { type: 'bin', op, left, right }
    }
    return left
  }

  function parseMulDiv(depth) {
    if (depth > MAX_DEPTH) return null
    let left = parseUnary(depth)
    if (!left) return null
    while (peek().kind === '*' || peek().kind === '/') {
      const op = next().kind
      const right = parseUnary(depth)
      if (!right) return null
      left = { type: 'bin', op, left, right }
    }
    return left
  }

  function parseUnary(depth) {
    if (depth > MAX_DEPTH) return null
    if (peek().kind === '+' || peek().kind === '-') {
      const op = next().kind
      const operand = parseUnary(depth + 1)
      if (!operand) return null
      return { type: 'unary', op, operand }
    }
    return parsePower(depth)
  }

  function parsePower(depth) {
    if (depth > MAX_DEPTH) return null
    const base = parsePrimary(depth)
    if (!base) return null
    if (peek().kind === '^') {
      next()
      const exp = parseUnary(depth + 1)
      if (!exp) return null
      return { type: 'bin', op: '^', left: base, right: exp }
    }
    return base
  }

  function parsePrimary(depth) {
    if (depth > MAX_DEPTH) return null
    const tok = peek()
    if (tok.kind === 'NUM') {
      next()
      return { type: 'num', value: tok.value }
    }
    if (tok.kind === 'IDENT') {
      next()
      const name = tok.value
      if (peek().kind === '(') {
        next()
        const args = []
        if (peek().kind !== ')') {
          while (true) {
            const arg = parseAddSub(depth + 1)
            if (!arg) return null
            args.push(arg)
            if (peek().kind === ',') { next(); continue }
            break
          }
        }
        if (peek().kind !== ')') return null
        next()
        if (hasOwn(UNARY_FUNCS, name) && args.length === 1) {
          return { type: 'call1', fn: name, arg: args[0] }
        }
        if (hasOwn(BINARY_FUNCS, name) && args.length === 2) {
          return { type: 'call2', fn: name, arg1: args[0], arg2: args[1] }
        }
        return null
      }
      if (hasOwn(CONSTANTS, name)) {
        return { type: 'num', value: CONSTANTS[name] }
      }
      return { type: 'var', name }
    }
    if (tok.kind === '(') {
      next()
      const inner = parseAddSub(depth + 1)
      if (!inner || peek().kind !== ')') return null
      next()
      return inner
    }
    return null
  }

  const ast = parseAddSub(0)
  if (!ast || peek().kind !== 'EOF') return null
  return ast
}

function evalAst(node, scope) {
  if (!node) return NaN
  switch (node.type) {
    case 'num':
      return node.value
    case 'var': {
      if (!hasOwn(scope, node.name)) return NaN
      const v = Number(scope[node.name])
      return Number.isFinite(v) ? v : NaN
    }
    case 'unary': {
      const v = evalAst(node.operand, scope)
      return node.op === '-' ? -v : v
    }
    case 'bin': {
      const l = evalAst(node.left, scope)
      const r = evalAst(node.right, scope)
      if (!Number.isFinite(l) || !Number.isFinite(r)) return NaN
      let out
      if (node.op === '+') out = l + r
      else if (node.op === '-') out = l - r
      else if (node.op === '*') out = l * r
      else if (node.op === '/') out = r === 0 ? NaN : l / r
      else if (node.op === '^') out = Math.pow(l, r)
      else return NaN
      return Number.isFinite(out) ? out : NaN
    }
    case 'call1': {
      const fn = hasOwn(UNARY_FUNCS, node.fn) ? UNARY_FUNCS[node.fn] : null
      if (!fn) return NaN
      const a = evalAst(node.arg, scope)
      if (!Number.isFinite(a)) return NaN
      const out = fn(a)
      return Number.isFinite(out) ? out : NaN
    }
    case 'call2': {
      const fn = hasOwn(BINARY_FUNCS, node.fn) ? BINARY_FUNCS[node.fn] : null
      if (!fn) return NaN
      const a1 = evalAst(node.arg1, scope)
      const a2 = evalAst(node.arg2, scope)
      if (!Number.isFinite(a1) || !Number.isFinite(a2)) return NaN
      const out = fn(a1, a2)
      return Number.isFinite(out) ? out : NaN
    }
    default:
      return NaN
  }
}

export function evaluateMathExpression(astOrExpr, scope = {}) {
  const ast = typeof astOrExpr === 'string' ? parseMathExpression(astOrExpr) : astOrExpr
  if (!ast) return NaN
  return evalAst(ast, scope)
}

export function sampleCurvePoints(astOrExpr, xRange = [-4, 4], params = {}, steps = 96) {
  const ast = typeof astOrExpr === 'string' ? parseMathExpression(astOrExpr) : astOrExpr
  if (!ast) return { segments: [], yMin: 0, yMax: 1 }
  const xMin = Number(xRange?.[0])
  const xMax = Number(xRange?.[1])
  if (!Number.isFinite(xMin) || !Number.isFinite(xMax) || xMax <= xMin) {
    return { segments: [], yMin: 0, yMax: 1 }
  }
  const n = Math.max(16, Math.min(240, Math.round(steps)))
  const rawPoints = []
  const finiteYs = []

  for (let i = 0; i <= n; i += 1) {
    const x = xMin + ((xMax - xMin) * i) / n
    const y = evalAst(ast, { ...params, x })
    if (Number.isFinite(y) && Math.abs(y) < 1e6) {
      rawPoints.push({ x, y })
      finiteYs.push(y)
    } else {
      rawPoints.push(null)
    }
  }

  if (!finiteYs.length) return { segments: [], yMin: -1, yMax: 1 }

  // Robust y-bounds: trim extreme pole spikes (5th..95th percentile safeguard when huge span)
  const sorted = [...finiteYs].sort((a, b) => a - b)
  let yMin = sorted[0]
  let yMax = sorted[sorted.length - 1]
  if (sorted.length >= 10) {
    const p05 = sorted[Math.floor(sorted.length * 0.05)]
    const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95))]
    const coreSpan = Math.max(p95 - p05, 1e-4)
    if (yMax - yMin > coreSpan * 12) {
      yMin = p05 - coreSpan * 0.5
      yMax = p95 + coreSpan * 0.5
    }
  }

  const jumpThreshold = Math.max((yMax - yMin) * 1.4, 1)
  const segments = []
  let current = []
  for (const pt of rawPoints) {
    if (!pt || pt.y < yMin - jumpThreshold || pt.y > yMax + jumpThreshold) {
      if (current.length) { segments.push(current); current = [] }
      continue
    }
    if (current.length) {
      const prev = current[current.length - 1]
      if (Math.abs(pt.y - prev.y) > jumpThreshold) {
        segments.push(current)
        current = [pt]
        continue
      }
    }
    current.push(pt)
  }
  if (current.length) segments.push(current)

  if (Math.abs(yMax - yMin) < 1e-6) {
    yMin -= 1
    yMax += 1
  }
  return { segments, yMin, yMax }
}
