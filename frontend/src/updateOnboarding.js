import { renderGuideStepper } from './guideStepper.js'
import { getLocale, t } from './i18n.js'
import { CURRENT_UPDATE_ONBOARDING_VERSION, UPDATE_ONBOARDING_VERSION_KEY } from './documentModes.js'
import './styles/update-onboarding.css'

// Features introduced by CURRENT_UPDATE_ONBOARDING_VERSION. Each kind has a screen recording per locale and theme in
// public/update-onboarding/, made by scripts/record-update-onboarding.mjs.
const slides = () => [
  { kind: 'whiteboard', title: t('navigation:whiteboard'), text: t('onboarding:update.whiteboardText'), researchOnly: true },
  { kind: 'graph', title: t('navigation:graph'), text: t('onboarding:update.graphText'), researchOnly: true },
  { kind: 'paper2code', title: t('navigation:paper2code'), text: t('onboarding:update.paper2codeText'), researchOnly: true },
  { kind: 'chat', title: t('onboarding:update.aiPanelTitle'), text: t('onboarding:update.aiPanelText') },
]

export function createUpdateOnboarding({ openOverlayModal, closeOverlayModal, getMode }) {
  const $ = id => document.getElementById(id)
  const modal = $('update-onboarding-modal'), video = $('update-onboarding-screen')
  const previous = $('update-onboarding-prev'), toggle = $('update-onboarding-toggle'), next = $('update-onboarding-next')
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let index = 0, paused = false

  const open = () => modal.classList.contains('is-visible')
  function playback() {
    if (paused || !open()) video.pause()
    else video.play().catch(() => {}) // a newer src or close() interrupted this play()
  }
  function updateToggle() {
    toggle.title = paused ? t('onboarding:update.play') : t('onboarding:update.pause')
    toggle.setAttribute('aria-label', toggle.title)
    toggle.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paused ? '<path d="m8 5 11 7-11 7Z"/>' : '<path d="M9 5v14M15 5v14"/>'}</svg>`
  }
  function render() {
    const list = slides(), slide = list[index]
    renderGuideStepper($('update-onboarding-stepper'), list.map(item => item.title), index)
    $('update-onboarding-heading').textContent = slide.title
    $('update-onboarding-text').textContent = slide.text
    $('update-onboarding-mode-note').hidden = !slide.researchOnly || getMode() === 'research'
    video.setAttribute('aria-label', t('onboarding:update.demo', { feature: slide.title }))
    const theme = document.body.classList.contains('light-theme') ? 'light' : 'dark'
    const src = `/update-onboarding/${slide.kind}-${getLocale() === 'ko' ? 'ko' : 'en'}-${theme}.webm`
    if (video.getAttribute('src') !== src) video.src = src
    previous.disabled = index === 0
    next.textContent = index === list.length - 1 ? t('onboarding:update.done') : t('onboarding:next')
    updateToggle()
    playback()
  }
  function close() {
    video.pause()
    // ponytail: seen state is per browser; sync it through workspace settings if users complain about repeats.
    localStorage.setItem(UPDATE_ONBOARDING_VERSION_KEY, String(CURRENT_UPDATE_ONBOARDING_VERSION))
    closeOverlayModal(modal)
  }

  previous.onclick = () => { index -= 1; render() }
  next.onclick = () => {
    if (index === slides().length - 1) close()
    else { index += 1; render() }
  }
  toggle.onclick = () => { paused = !paused; updateToggle(); playback() }
  // Reduced motion starts paused on the finished screen; play stays one click away.
  video.addEventListener('loadedmetadata', () => { if (paused) video.currentTime = 1e9 })
  $('update-onboarding-close-btn').onclick = close
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close() }
  })
  document.addEventListener('easypaper:locale-changed', () => { if (open()) render() })

  return {
    show() {
      index = 0
      paused = reducedMotion.matches
      openOverlayModal(modal)
      render()
    },
  }
}
