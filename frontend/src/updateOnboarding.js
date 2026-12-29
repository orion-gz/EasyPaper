import { renderGuideStepper } from './guideStepper.js'
import { getLocale, t } from './i18n.js'
import { CURRENT_UPDATE_ONBOARDING_VERSION, UPDATE_ONBOARDING_VERSION_KEY } from './documentModes.js'
import './styles/update-onboarding.css'

// `since` is the tour version that introduced the slide. The automatic tour shows only slides newer than the version the
// user last saw; Settings replays the current version. Recordings come first and lists last, the newest first in both.
// Each kind has a screen recording per locale and theme in public/update-onboarding/, made by
// scripts/record-update-onboarding.mjs.
// A slide with `items` is a plain list instead.
const slides = () => [
  { since: 5, kind: 'sandbox', title: t('onboarding:update.sandboxTitle'), text: t('onboarding:update.sandboxText') },
  { since: 5, kind: 'zoom', title: t('onboarding:update.zoomTitle'), text: t('onboarding:update.zoomText') },
  { since: 5, kind: 'formula', title: t('onboarding:update.formulaTitle'), text: t('onboarding:update.formulaText') },
  { since: 5, kind: 'strength', title: t('onboarding:update.strengthTitle'), text: t('onboarding:update.strengthText'), researchOnly: true },
  { since: 4, kind: 'brief', title: t('onboarding:update.briefTitle'), text: t('onboarding:update.briefText'), researchOnly: true },
  { since: 4, kind: 'search', title: t('onboarding:update.searchTitle'), text: t('onboarding:update.searchText') },
  { since: 4, kind: 'writing', title: t('navigation:writing'), text: t('onboarding:update.writingText'), researchOnly: true },
  { since: 4, kind: 'related', title: t('onboarding:update.relatedTitle'), text: t('onboarding:update.relatedText'), researchOnly: true },
  { since: 4, kind: 'cite', title: t('onboarding:update.citeTitle'), text: t('onboarding:update.citeText'), researchOnly: true },
  { since: 4, kind: 'zotero', title: t('onboarding:update.zoteroTitle'), text: t('onboarding:update.zoteroText') },
  { since: 4, kind: 'explain', title: t('onboarding:update.explainTitle'), text: t('onboarding:update.explainText') },
  { since: 3, kind: 'a2ui', title: t('onboarding:update.a2uiTitle'), text: t('onboarding:update.a2uiText') },
  { since: 1, kind: 'whiteboard', title: t('navigation:whiteboard'), text: t('onboarding:update.whiteboardText'), researchOnly: true },
  { since: 1, kind: 'graph', title: t('navigation:graph'), text: t('onboarding:update.graphText'), researchOnly: true },
  { since: 1, kind: 'paper2code', title: t('navigation:paper2code'), text: t('onboarding:update.paper2codeText'), researchOnly: true },
  { since: 2, kind: 'chat', title: t('onboarding:update.aiPanelTitle'), text: t('onboarding:update.aiPanelText') },
  { since: 5, title: t('onboarding:update.moreTitle'), text: t('onboarding:update.moreParsingText'), items: [
    [t('onboarding:update.morePreviews'), t('onboarding:update.morePreviewsText')],
    [t('onboarding:update.moreSplits'), t('onboarding:update.moreSplitsText')],
    [t('onboarding:update.moreCjk'), t('onboarding:update.moreCjkText')],
    [t('onboarding:update.moreScanPages'), t('onboarding:update.moreScanPagesText')],
    [t('onboarding:update.moreNumbers'), t('onboarding:update.moreNumbersText')],
    [t('onboarding:update.moreSaved'), t('onboarding:update.moreSavedText')],
    [t('onboarding:update.moreFlicker'), t('onboarding:update.moreFlickerText')],
  ] },
  { since: 4, title: t('onboarding:update.moreTitle'), text: t('onboarding:update.moreReadingText'), items: [
    [t('onboarding:update.moreMath'), t('onboarding:update.moreMathText')],
    [t('onboarding:update.moreScans'), t('onboarding:update.moreScansText')],
    [t('onboarding:update.moreSourceOnly'), t('onboarding:update.moreSourceOnlyText')],
    [t('onboarding:update.moreGlossary'), t('onboarding:update.moreGlossaryText')],
    [t('onboarding:update.moreLanguages'), t('onboarding:update.moreLanguagesText')],
  ] },
  { since: 4, title: t('onboarding:update.moreTitle'), text: t('onboarding:update.moreAiText'), items: [
    [t('onboarding:update.moreLive'), t('onboarding:update.moreLiveText')],
    [t('onboarding:update.moreErrors'), t('onboarding:update.moreErrorsText')],
    [t('onboarding:update.moreVisuals'), t('onboarding:update.moreVisualsText')],
    [t('onboarding:update.moreNewModels'), t('onboarding:update.moreNewModelsText')],
    [t('onboarding:update.moreTags'), t('onboarding:update.moreTagsText')],
    [t('onboarding:update.moreFaster'), t('onboarding:update.moreFasterText')],
  ] },
  { since: 3, title: t('onboarding:update.moreTitle'), text: t('onboarding:update.moreText'), items: [
    [t('onboarding:update.moreAiPanel'), t('onboarding:update.moreAiPanelText')],
    [t('onboarding:update.moreZoom'), t('onboarding:update.moreZoomText')],
    [t('onboarding:update.moreSentences'), t('onboarding:update.moreSentencesText')],
    [t('onboarding:update.moreModels'), t('onboarding:update.moreModelsText')],
    [t('onboarding:update.moreLocalOnly'), t('onboarding:update.moreLocalOnlyText')],
  ] },
]

// The feature tour of a first install: what the app does, not what changed. General mode leaves out the Research tools.
const featureSlides = research => [
  { kind: 'viewer', title: t('onboarding:features.viewerTitle'), text: t('onboarding:features.viewerText') },
  { kind: 'a2ui', title: t('onboarding:features.chatTitle'), text: t('onboarding:features.chatText') },
  { kind: 'explain', title: t('onboarding:update.explainTitle'), text: t('onboarding:update.explainText') },
  { kind: 'annotate', title: t('onboarding:features.annotateTitle'), text: t('onboarding:features.annotateText') },
  { kind: 'search', title: t('onboarding:update.searchTitle'), text: t('onboarding:update.searchText') },
  ...research ? [
    { kind: 'brief', title: t('onboarding:update.briefTitle'), text: t('onboarding:update.briefText') },
    { kind: 'related', title: t('onboarding:update.relatedTitle'), text: t('onboarding:update.relatedText') },
    { kind: 'writing', title: t('navigation:writing'), text: t('onboarding:update.writingText') },
  ] : [],
  { title: t('onboarding:features.moreTitle'), text: t('onboarding:features.moreText'), items: [
    ...research ? [
      [t('onboarding:features.moreMaps'), t('onboarding:features.moreMapsText')],
      [t('navigation:paper2code'), t('onboarding:update.paper2codeText')],
    ] : [[t('onboarding:update.moreSourceOnly'), t('onboarding:update.moreSourceOnlyText')]],
    [t('onboarding:update.sandboxTitle'), t('onboarding:features.moreVisualsText')],
    [t('onboarding:update.moreGlossary'), t('onboarding:update.moreGlossaryText')],
    [t('onboarding:features.moreImport'), t('onboarding:features.moreImportText')],
    [t('onboarding:update.zoteroTitle'), t('onboarding:features.moreZoteroText')],
    [t('onboarding:features.moreBackup'), t('onboarding:features.moreBackupText')],
  ] },
]

export function createUpdateOnboarding({ openOverlayModal, closeOverlayModal, getMode }) {
  const $ = id => document.getElementById(id)
  const modal = $('update-onboarding-modal'), video = $('update-onboarding-screen'), more = $('update-onboarding-list')
  const previous = $('update-onboarding-prev'), toggle = $('update-onboarding-toggle'), next = $('update-onboarding-next')
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  let index = 0, paused = false, getSlides = () => [], openDocument = null

  const open = () => modal.classList.contains('is-visible')
  function playback() {
    if (paused || video.hidden || !open()) video.pause()
    else video.play().catch(() => {}) // a newer src or close() interrupted this play()
  }
  function updateToggle() {
    toggle.title = paused ? t('onboarding:update.play') : t('onboarding:update.pause')
    toggle.setAttribute('aria-label', toggle.title)
    toggle.innerHTML = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paused ? '<path d="m8 5 11 7-11 7Z"/>' : '<path d="M9 5v14M15 5v14"/>'}</svg>`
  }
  function render() {
    const list = getSlides(), slide = list[index]
    $('update-onboarding-title').textContent = openDocument ? t('onboarding:features.title') : t('onboarding:update.title')
    $('update-onboarding-stepper').setAttribute('aria-label', openDocument ? t('onboarding:features.stepperAria') : t('onboarding:update.stepperAria'))
    renderGuideStepper($('update-onboarding-stepper'), list.map(item => item.title), index)
    $('update-onboarding-heading').textContent = slide.title
    $('update-onboarding-text').textContent = slide.text
    $('update-onboarding-mode-note').hidden = !slide.researchOnly || getMode() === 'research'
    video.hidden = toggle.hidden = Boolean(slide.items)
    more.hidden = !slide.items
    if (slide.items) {
      more.replaceChildren(...slide.items.map(([name, text]) => {
        const item = document.createElement('li'), title = document.createElement('strong')
        title.textContent = name
        item.append(title, text)
        return item
      }))
    } else {
      video.setAttribute('aria-label', t('onboarding:update.demo', { feature: slide.title }))
      const theme = document.body.classList.contains('light-theme') ? 'light' : 'dark'
      const src = `/update-onboarding/${slide.kind}-${getLocale() === 'ko' ? 'ko' : 'en'}-${theme}.webm`
      if (video.getAttribute('src') !== src) video.src = src
    }
    previous.disabled = index === 0
    next.textContent = index < list.length - 1 ? t('onboarding:next') : openDocument ? t('onboarding:open') : t('onboarding:update.done')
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
    if (index < getSlides().length - 1) { index += 1; render() }
    else { close(); openDocument?.() }
  }
  toggle.onclick = () => { paused = !paused; updateToggle(); playback() }
  // Reduced motion starts paused on the finished screen; play stays one click away.
  video.addEventListener('loadedmetadata', () => { if (paused) video.currentTime = 1e9 })
  $('update-onboarding-close-btn').onclick = close
  modal.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close() }
  })
  document.addEventListener('easypaper:locale-changed', () => { if (open()) render() })

  function start(tour, onFinish = null) {
    getSlides = tour
    openDocument = onFinish
    index = 0
    paused = reducedMotion.matches
    openOverlayModal(modal)
    render()
  }

  return {
    // seen: the tour version the user last saw; 0 shows every slide.
    show: (seen = 0) => start(() => slides().filter(slide => slide.since > seen)),
    // The last button of the feature tour opens the first document.
    showFeatures: onFinish => start(() => featureSlides(getMode() === 'research'), onFinish),
  }
}
