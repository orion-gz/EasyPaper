import { t } from './i18n.js'
import './styles/guide-stepper.css'

// A current index past the last item marks the entire guide complete.
export function renderGuideStepper(list, labels, currentIndex) {
  const items = labels.map((label, index) => {
    const item = document.createElement('li')
    item.className = 'guide-step'
    const indicator = document.createElement('span')
    indicator.className = 'guide-step-indicator'
    indicator.setAttribute('aria-hidden', 'true')
    const name = document.createElement('span')
    name.className = 'guide-step-label'
    name.textContent = label
    item.append(indicator, name)
    if (index < currentIndex) {
      item.classList.add('is-completed')
      indicator.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
      const status = document.createElement('span')
      status.className = 'sr-only'
      status.textContent = ' (' + t('onboarding:stepCompleted') + ')'
      item.append(status)
    } else {
      indicator.textContent = String(index + 1)
      if (index === currentIndex) {
        item.classList.add('is-active')
        item.setAttribute('aria-current', 'step')
      }
    }
    return item
  })
  list.replaceChildren(...items)
}
