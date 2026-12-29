export const UI_LAYOUT_STORAGE_KEY = 'easypaper_ui_layout_v1'
export const UI_LAYOUTS = Object.freeze(['classic', 'dock', 'arc'])
export const DEFAULT_UI_LAYOUT = 'dock'

export function normalizeUiLayout(value) {
  return UI_LAYOUTS.includes(value) ? value : DEFAULT_UI_LAYOUT
}

export function loadUiLayout(storage = globalThis.localStorage) {
  try {
    return normalizeUiLayout(storage?.getItem(UI_LAYOUT_STORAGE_KEY))
  } catch {
    return DEFAULT_UI_LAYOUT
  }
}

export function saveUiLayout(layoutId, storage = globalThis.localStorage) {
  const normalized = normalizeUiLayout(layoutId)
  storage?.setItem(UI_LAYOUT_STORAGE_KEY, normalized)
  if (typeof window !== 'undefined') {
    syncDocumentUiLayout(normalized)
    window.dispatchEvent(new CustomEvent('easypaper:ui-layout-changed', { detail: { layout: normalized } }))
  }
  return normalized
}

export function applyUiLayout(target, layoutId) {
  if (!target) return normalizeUiLayout(layoutId)
  const normalized = normalizeUiLayout(layoutId)
  target.dataset.uiLayout = normalized
  if (target.ownerDocument && target === target.ownerDocument.body) {
    target.ownerDocument.documentElement.dataset.uiLayout = normalized
  }
  return normalized
}

export function syncDocumentUiLayout(layoutId = loadUiLayout(), doc = globalThis.document) {
  if (!doc?.body) return normalizeUiLayout(layoutId)
  const normalized = applyUiLayout(doc.body, layoutId)
  doc.querySelectorAll?.('iframe.workspace-document-frame').forEach(frame => {
    try {
      const childBody = frame.contentDocument?.body
      if (childBody) applyUiLayout(childBody, normalized)
    } catch {
      // Ignore cross-context frames before load completes
    }
  })
  return normalized
}

const syncedDocs = new WeakMap()

export function initUiLayoutSync(doc = globalThis.document) {
  if (!doc || typeof window === 'undefined') return () => {}
  if (syncedDocs.has(doc)) {
    syncDocumentUiLayout(loadUiLayout(), doc)
    return syncedDocs.get(doc)
  }
  const sync = () => syncDocumentUiLayout(loadUiLayout(), doc)
  sync()
  const onStorage = event => {
    if (event.key === null || event.key === UI_LAYOUT_STORAGE_KEY) sync()
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener('easypaper:ui-layout-changed', sync)
  const cleanup = () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('easypaper:ui-layout-changed', sync)
    syncedDocs.delete(doc)
  }
  syncedDocs.set(doc, cleanup)
  return cleanup
}
