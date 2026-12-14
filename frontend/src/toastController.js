export function createToastController({
  toastEl,
  createElement = tag => document.createElement(tag),
  getDismissLabel = () => 'Dismiss',
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id),
  now = () => Date.now(),
} = {}) {
  let toastTimer = null
  let actionActive = false
  let remainingMs = 8000
  let startedAt = 0

  function stopTimer() {
    if (toastTimer !== null) {
      clearTimer(toastTimer)
      toastTimer = null
    }
  }

  function dismiss() {
    stopTimer()
    actionActive = false
    if (toastEl) toastEl.className = 'toast'
  }

  function armActionTimer(ms) {
    stopTimer()
    remainingMs = Math.max(1000, Number(ms) || 8000)
    startedAt = now()
    toastTimer = setTimer(dismiss, remainingMs)
  }

  if (toastEl?.addEventListener) {
    toastEl.addEventListener('mouseenter', () => {
      if (!actionActive) return
      stopTimer()
      const elapsed = Math.max(0, now() - startedAt)
      remainingMs = Math.max(1500, remainingMs - elapsed)
    })
    toastEl.addEventListener('mouseleave', () => {
      if (!actionActive) return
      armActionTimer(remainingMs)
    })
  }

  function showToast(msg, type = '') {
    if (!toastEl) return
    stopTimer()
    actionActive = false
    toastEl.textContent = msg
    toastEl.className = `toast ${type} show`
    toastTimer = setTimer(dismiss, 3000)
  }

  function showActionToast(msg, { actionLabel = '', onAction = null, type = 'info', durationMs = 8000 } = {}) {
    if (!toastEl) return
    stopTimer()
    actionActive = true

    const messageEl = createElement('span')
    messageEl.className = 'toast-message'
    messageEl.textContent = msg

    const nodes = [messageEl]
    if (actionLabel) {
      const actionBtn = createElement('button')
      actionBtn.type = 'button'
      actionBtn.className = 'toast-action-btn'
      actionBtn.textContent = actionLabel
      actionBtn.addEventListener('click', () => {
        dismiss()
        onAction?.()
      })
      nodes.push(actionBtn)
    }

    const closeBtn = createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'toast-close-btn'
    closeBtn.textContent = '×'
    closeBtn.setAttribute('aria-label', getDismissLabel())
    closeBtn.addEventListener('click', dismiss)
    nodes.push(closeBtn)

    toastEl.replaceChildren(...nodes)
    toastEl.className = `toast ${type} toast-action show`
    armActionTimer(durationMs)
  }

  return { showToast, showActionToast, dismiss }
}
