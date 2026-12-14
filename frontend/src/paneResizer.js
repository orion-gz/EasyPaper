// A handle between a list pane and the pane to its right (Paper notes, AI Chats): dragging it or
// the arrow keys set the list's width as `--pane-width` on the pane, kept per page in localStorage.
// Double-click returns to the page's default width. Each page's CSS decides how the width applies.
import { t } from './i18n.js'

const STEP = 16

export function installPaneResizer(handle, { pane, storageKey, min = 260, maxRatio = 0.6 }) {
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-orientation', 'vertical')
  handle.setAttribute('aria-label', t('common:ui.resizePanes'))
  handle.tabIndex = 0

  const apply = width => pane.style.setProperty('--pane-width', `${width}px`)
  const save = width => { try { localStorage.setItem(storageKey, String(width)) } catch { /* width is a convenience */ } }
  const clamp = width => {
    const max = (handle.parentElement?.getBoundingClientRect().width || Infinity) * maxRatio
    return Math.round(Math.max(min, Math.min(width, max)))
  }
  try {
    const saved = Number(localStorage.getItem(storageKey))
    if (saved > 0) apply(saved)
  } catch { /* default width */ }

  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return
    event.preventDefault()
    handle.setPointerCapture(event.pointerId)
    document.body.classList.add('pane-resizing')
    const startX = event.clientX
    const startWidth = pane.getBoundingClientRect().width
    let width = startWidth
    const move = moveEvent => apply(width = clamp(startWidth + moveEvent.clientX - startX))
    const up = () => {
      handle.removeEventListener('pointermove', move)
      document.body.classList.remove('pane-resizing')
      if (width !== startWidth) save(width)
    }
    handle.addEventListener('pointermove', move)
    handle.addEventListener('pointerup', up, { once: true })
    handle.addEventListener('pointercancel', up, { once: true })
  })
  handle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const width = clamp(pane.getBoundingClientRect().width + (event.key === 'ArrowRight' ? STEP : -STEP))
    apply(width)
    save(width)
  })
  handle.addEventListener('dblclick', () => {
    pane.style.removeProperty('--pane-width')
    try { localStorage.removeItem(storageKey) } catch { /* convenience */ }
  })
}
