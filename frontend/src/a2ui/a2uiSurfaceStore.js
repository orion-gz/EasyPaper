/**
 * Pure-JS A2UI v1.0 surface state store (DOM-independent, unit-testable).
 * Manages flattened adjacency-list components, JSON Pointer `dataModel`,
 * `{{ /path }}` interpolation, `visibleWhen` evaluation, incremental streaming
 * patches, and `renderer_to_agent` action payload serialization.
 */

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

function hasOwn(obj, key) {
  return obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)
}

export function isValidSurfacePayload(payload) {
  if (!payload || typeof payload !== 'object') return false
  if (typeof payload.rootId !== 'string' || !payload.rootId.trim()) return false
  if (!Array.isArray(payload.components) || payload.components.length === 0) return false
  return payload.components.some(c => c && typeof c === 'object' && c.id === payload.rootId)
}

function deepClone(value, depth = 0) {
  if (depth > 8 || value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(v => deepClone(v, depth + 1))
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN_SEGMENTS.has(k)) continue
    out[k] = deepClone(v, depth + 1)
  }
  return out
}

export function normalizePointer(path) {
  if (typeof path !== 'string') return ''
  let cleaned = path.trim()
  if (!cleaned) return ''
  if (cleaned.startsWith('$')) cleaned = cleaned.slice(1)
  if (!cleaned.startsWith('/')) cleaned = '/' + cleaned
  const segs = cleaned.split('/').filter(Boolean)
  if (!segs.length) return ''
  if (segs.some(seg => FORBIDDEN_SEGMENTS.has(seg) || seg === '.' || seg === '..')) return ''
  return '/' + segs.join('/')
}

function pointerSegments(path) {
  const norm = normalizePointer(path)
  return norm ? norm.split('/').filter(Boolean) : []
}

function getPathValue(rootObj, path) {
  const segs = pointerSegments(path)
  if (!segs.length) return undefined
  let cur = rootObj
  for (const seg of segs) {
    if (!hasOwn(cur, seg)) return undefined
    cur = cur[seg]
  }
  return cur
}

function setPathValue(rootObj, path, value) {
  const segs = pointerSegments(path)
  if (!segs.length) return
  let cur = rootObj
  for (let i = 0; i < segs.length - 1; i += 1) {
    const seg = segs[i]
    if (!hasOwn(cur, seg) || cur[seg] === null || typeof cur[seg] !== 'object' || Array.isArray(cur[seg])) {
      cur[seg] = {}
    }
    cur = cur[seg]
  }
  const last = segs[segs.length - 1]
  if (FORBIDDEN_SEGMENTS.has(last)) return
  cur[last] = value
}

export function createSurfaceStore(surfacePayload) {
  let surfaceId = String(surfacePayload?.surfaceId || 'surface')
  let rootId = String(surfacePayload?.rootId || '')
  let componentsById = new Map()
  let orderedComponents = []
  const dataModel = deepClone(
    surfacePayload?.dataModel && typeof surfacePayload.dataModel === 'object'
      ? surfacePayload.dataModel
      : {},
  )
  const dirtyPaths = new Set()
  const listeners = new Set()
  let revealed = false

  function seedComponentDefaults(components) {
    for (const comp of components) {
      if (!comp || typeof comp !== 'object' || !comp.bindPath) continue
      const p = normalizePointer(comp.bindPath)
      if (!p || dirtyPaths.has(p)) continue
      if (getPathValue(dataModel, p) !== undefined) continue
      if (comp.type === 'CheckBox') {
        setPathValue(dataModel, p, Boolean(comp.defaultChecked))
      } else if (comp.type === 'Slider' && comp.defaultValue !== undefined) {
        setPathValue(dataModel, p, Number(comp.defaultValue))
      } else if (comp.type === 'TextField' && comp.defaultValue !== undefined) {
        setPathValue(dataModel, p, String(comp.defaultValue))
      } else if (comp.type === 'ChoiceGroup') {
        if (comp.defaultValue !== undefined) {
          setPathValue(dataModel, p, deepClone(comp.defaultValue))
        } else if (comp.kind === 'checkbox') {
          setPathValue(dataModel, p, [])
        } else if (comp.kind === 'select' && Array.isArray(comp.options) && comp.options[0]?.id !== undefined) {
          setPathValue(dataModel, p, String(comp.options[0].id))
        }
      } else if (comp.type === 'Tabs' && comp.defaultTabId) {
        setPathValue(dataModel, p, comp.defaultTabId)
      }
    }
  }

  function loadComponents(payload) {
    if (!isValidSurfacePayload(payload)) return
    surfaceId = String(payload.surfaceId || surfaceId)
    rootId = String(payload.rootId)
    const nextMap = new Map()
    const nextList = []
    for (const comp of payload.components) {
      if (!comp || typeof comp !== 'object' || !comp.id) continue
      nextMap.set(comp.id, comp)
      nextList.push(comp)
    }
    componentsById = nextMap
    orderedComponents = nextList
    seedComponentDefaults(nextList)
  }

  function mergeIncomingDataModel(incoming, prefix = '', depth = 0) {
    if (depth > 4 || !incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return
    for (const [k, v] of Object.entries(incoming)) {
      if (FORBIDDEN_SEGMENTS.has(k) || k === '.' || k === '..') continue
      const p = normalizePointer(`${prefix}/${k}`)
      if (!p) continue
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        mergeIncomingDataModel(v, p, depth + 1)
      } else if (!dirtyPaths.has(p) && getPathValue(dataModel, p) === undefined) {
        setPathValue(dataModel, p, deepClone(v))
      }
    }
  }

  function notify() {
    for (const fn of listeners) {
      try { fn() } catch { /* isolate listener failure */ }
    }
  }

  loadComponents(surfacePayload)

  return {
    getSurfaceId: () => surfaceId,
    getRootId: () => rootId,
    getComponent: (id) => componentsById.get(id) || null,
    getAllComponents: () => orderedComponents,
    getDataModel: () => deepClone(dataModel),
    getAtPath: (path) => getPathValue(dataModel, path),
    setAtPath: (path, value) => {
      const p = normalizePointer(path)
      if (!p) return
      dirtyPaths.add(p)
      setPathValue(dataModel, p, value)
      notify()
    },
    toggleAtPath: (path) => {
      const p = normalizePointer(path)
      if (!p) return false
      const next = !Boolean(getPathValue(dataModel, p))
      dirtyPaths.add(p)
      setPathValue(dataModel, p, next)
      notify()
      return next
    },
    isRevealed: () => revealed,
    setRevealed: (flag) => {
      revealed = Boolean(flag)
      notify()
    },
    interpolateTemplate: (text) => {
      if (typeof text !== 'string') return ''
      return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, rawPath) => {
        const val = getPathValue(dataModel, rawPath)
        if (val === undefined || val === null) return ''
        if (Array.isArray(val)) return val.join(', ')
        return String(val)
      })
    },
    evaluateVisibility: (visibleWhen) => {
      if (!visibleWhen || typeof visibleWhen !== 'object' || !visibleWhen.path) return true
      const current = getPathValue(dataModel, visibleWhen.path)
      if ('equals' in visibleWhen) return current === visibleWhen.equals
      if ('notEquals' in visibleWhen) return current !== visibleWhen.notEquals
      if (visibleWhen.falsy) return !Boolean(current)
      return Boolean(current)
    },
    applyPatch: (nextPayload) => {
      if (!isValidSurfacePayload(nextPayload)) return false
      if (nextPayload.dataModel && typeof nextPayload.dataModel === 'object') {
        mergeIncomingDataModel(nextPayload.dataModel)
      }
      loadComponents(nextPayload)
      notify()
      return true
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

export function buildAgentActionPayload(action, store) {
  const actionName = String(action?.name || 'ask_followup')
  const surfaceId = store ? store.getSurfaceId() : ''
  const context = {}

  if (action?.context && typeof action.context === 'object') {
    Object.assign(context, deepClone(action.context))
  }

  let paths = Array.isArray(action?.includePaths) ? action.includePaths.map(normalizePointer).filter(Boolean) : []
  if (!paths.length && store && (actionName === 'submit_form' || actionName === 'submit_quiz')) {
    paths = store
      .getAllComponents()
      .filter(c => c && c.bindPath && ['CheckBox', 'ChoiceGroup', 'TextField', 'Slider'].includes(c.type))
      .map(c => normalizePointer(c.bindPath))
      .filter(Boolean)
  }

  const labelByPath = new Map()
  const optionLabelsByPath = new Map()
  if (store) {
    for (const comp of store.getAllComponents()) {
      if (!comp?.bindPath) continue
      const p = normalizePointer(comp.bindPath)
      if (comp.label) labelByPath.set(p, comp.label)
      if (comp.type === 'ChoiceGroup' && Array.isArray(comp.options)) {
        const optMap = new Map(comp.options.map(o => [o.id, o.label]))
        optionLabelsByPath.set(p, optMap)
      }
    }
  }

  const summaryParts = []
  for (const p of paths) {
    const val = store ? store.getAtPath(p) : undefined
    if (val === undefined) continue
    context[p] = val
    const fieldLabel = labelByPath.get(p) || p.replace(/^\//, '')
    const optMap = optionLabelsByPath.get(p)
    let displayVal
    if (Array.isArray(val)) {
      displayVal = val.map(v => optMap?.get(v) || String(v)).join(', ')
    } else if (optMap && typeof val === 'string') {
      displayVal = optMap.get(val) || val
    } else {
      displayVal = String(val)
    }
    if (displayVal) summaryParts.push(`${fieldLabel}: ${displayVal}`)
  }

  const basePrompt = String(action?.prompt || '').trim()
  let promptText = basePrompt
  if (summaryParts.length) {
    const summaryStr = summaryParts.join(' · ')
    promptText = basePrompt ? `${basePrompt} (${summaryStr})` : summaryStr
  }
  if (!promptText) promptText = actionName

  return {
    promptText,
    uiAction: {
      surface_id: surfaceId,
      action_name: actionName,
      context,
    },
  }
}
