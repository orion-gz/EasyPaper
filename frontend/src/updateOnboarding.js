import { renderGuideStepper } from './guideStepper.js'
import { mountLabScene } from './labGuideScenes.js'
import { t } from './i18n.js'
import { CURRENT_UPDATE_ONBOARDING_VERSION, UPDATE_ONBOARDING_VERSION_KEY } from './documentModes.js'
import './styles/update-onboarding.css'

// Features introduced by CURRENT_UPDATE_ONBOARDING_VERSION; each kind is a scene in labGuideScenes.js.
const slides = () => [
  { kind: 'whiteboard', title: t('navigation:whiteboard'), text: t('onboarding:update.whiteboardText') },
  { kind: 'graph', title: t('navigation:graph'), text: t('onboarding:update.graphText') },
  { kind: 'paper2code', title: t('navigation:paper2code'), text: t('onboarding:update.paper2codeText') },
]
const TICK = 80
const HOLD = 1600 // pause on the finished frame before the demo loops

export function createUpdateOnboarding({ openOverlayModal, closeOverlayModal, getMode }) {
  const $ = id => document.getElementById(id)
  const modal = $('update-onboarding-modal'), screen = $('update-onboarding-screen')
  const canvas = screen.querySelector('.lab-scene-canvas')
  const previous = $('update-onboarding-prev'), toggle = $('update-onboarding-toggle'), next = $('update-onboarding-next')
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let index = 0, elapsed = 0, paused = false, timer, animation

  const open = () => modal.classList.contains('is-visible')
  function tick() {
    clearTimeout(timer)
    const still = reducedMotion.matches
    animation.update(still ? animation.duration : elapsed, still)
    if (still || paused || !open()) return
    timer = setTimeout(() => {
      elapsed = elapsed >= animation.duration + HOLD ? 0 : elapsed + TICK
      tick()
    }, TICK)
  }
  function updateToggle() {
    toggle.title = paused ? t('onboarding:update.play') : t('onboarding:update.pause')
    toggle.setAttribute('aria-label', toggle.title)
    toggle.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paused ? '<path d="m8 5 11 7-11 7Z"/>' : '<path d="M9 5v14M15 5v14"/>'}</svg>`
    toggle.hidden = reducedMotion.matches
  }
  function render() {
    const list = slides(), slide = list[index]
    renderGuideStepper($('update-onboarding-stepper'), list.map(item => item.title), index)
    $('update-onboarding-heading').textContent = slide.title
    $('update-onboarding-text').textContent = slide.text
    $('update-onboarding-mode-note').hidden = getMode() === 'research'
    screen.setAttribute('aria-label', t('onboarding:update.demo', { feature: slide.title }))
    animation = mountLabScene(canvas, { kind: slide.kind })
    elapsed = 0
    previous.disabled = index === 0
    next.textContent = index === list.length - 1 ? t('onboarding:update.done') : t('onboarding:next')
    updateToggle()
    tick()
  }
  function close() {
    clearTimeout(timer)
    // ponytail: seen state is per browser; sync it through workspace settings if users complain about repeats.
    localStorage.setItem(UPDATE_ONBOARDING_VERSION_KEY, String(CURRENT_UPDATE_ONBOARDING_VERSION))
    closeOverlayModal(modal)
  }

  previous.onclick = () => { index -= 1; render() }
  next.onclick = () => {
    if (index === slides().length - 1) close()
    else { index += 1; render() }
  }
  toggle.onclick = () => { paused = !paused; updateToggle(); tick() }
  $('update-onboarding-close-btn').onclick = close
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close() }
  })
  document.addEventListener('easypaper:locale-changed', () => { if (open()) render() })

  return {
    show() {
      index = 0
      paused = false
      openOverlayModal(modal)
      render()
    },
  }
}
