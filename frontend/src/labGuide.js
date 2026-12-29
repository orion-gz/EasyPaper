import { renderGuideStepper } from './guideStepper.js'
import { mountLabScene } from './labGuideScenes.js'
import { t, getLocale } from './i18n.js'
import { UI_LOCALES } from './locales/manifest.js'
import { copyActionIconHtml, copyTextWithFeedback } from './citationCopy.js'
import { icon } from './icons.js'
import { sshLauncher } from './labSshLauncher.js'
import { defaultGuideParameters, validGuideParameters, installationScenes, connectionScenes, cliInstallPrompt, parseConnectionCode } from './labGuideFlow.js'

const labels = () => ({
  labPublicIpField: t('settings:labPublicIpField'),
  labDownloadSshUnix: t('settings:labDownloadSshUnix'),
  labDownloadSshWindows: t('settings:labDownloadSshWindows'),
  labDownloadSshHint: t('settings:labDownloadSshHint'),
  labMaintenanceTitle: t('settings:labMaintenanceTitle'),
  labMaintenanceNote: t('settings:labMaintenanceNote'),

  labAutomatedInference: t('settings:labAutomatedInference'),
  labAutomatedHttps: t('settings:labAutomatedHttps'),
  labDiagnosticsNote: t('settings:labDiagnosticsNote'),
  labEngineInstallNote: t('settings:labEngineInstallNote'),
  labEngineBindDocker: t('settings:labEngineBindDocker'),
  labEngineBindSystemd: t('settings:labEngineBindSystemd'),
  labEngineStartNote: t('settings:labEngineStartNote'),
  labEnginePullNote: t('settings:labEnginePullNote'),
  labEngineModelField: t('settings:labEngineModelField'),
  labEngineConfigureNote: t('settings:labEngineConfigureNote'),
  labAdminLoginNote: t('settings:labAdminLoginNote'),
  labAccountScene: t('settings:labAccountScene'),
  labAccountNote: t('settings:labAccountNote'),
  labAccountCurrentPassword: t('settings:labAccountCurrentPassword'),
  labAccountUsername: t('settings:labAccountUsername'),
  labAccountSubmit: t('settings:labAccountSubmit'),
  labAccountSaved: t('settings:labAccountSaved'),
  labInviteSsh: t('settings:labInviteSsh'),
  labInviteHttps: t('settings:labInviteHttps'),

  labInstallGuide: t('settings:labInstallGuide'),
  labCliInstall: t('settings:labCliInstall'),
  labCliStepConnect: t('settings:labCliStepConnect'),
  labCliStepPrompt: t('settings:labCliStepPrompt'),
  labCliCopyPrompt: t('settings:labCliCopyPrompt'),
  labCliShowPrompt: t('settings:labCliShowPrompt'),
  labCliStepCode: t('settings:labCliStepCode'),
  labCliCodeField: t('settings:labCliCodeField'),
  labCliApply: t('settings:labCliApply'),
  labConnectionGuide: t('settings:labConnectionGuide'),
  labInstallFirst: t('settings:labInstallFirst'),
  labInstallStep: t('settings:labInstallStep'),
  labMethodStep: t('settings:labMethodStep'),
  labAccessStep: t('settings:labAccessStep'),
  labInstallIntro: t('settings:labInstallIntro'),
  labMethodIntro: t('settings:labMethodIntro'),
  labAccessIntro: t('settings:labAccessIntro'),
  labSshChoice: t('settings:labSshChoice'),
  labHttpsChoice: t('settings:labHttpsChoice'),
  labHostField: t('settings:labHostField'),
  labUserField: t('settings:labUserField'),
  labPortField: t('settings:labPortField'),
  labLocalPortField: t('settings:labLocalPortField'),
  labDomainField: t('settings:labDomainField'),
  labCopyCommand: t('settings:labCopyCommand'),
  labCopiedCommand: t('settings:labCopiedCommand'),
  labCopyFailed: t('settings:labCopyFailed'),
  labInvalidParameters: t('settings:labInvalidParameters'),
  labDockerRun: t('settings:labDockerRun'),
  labSystemdRun: t('settings:labSystemdRun'),
  labSshNote: t('settings:labSshNote'),
  labAdminNote: t('settings:labAdminNote'),
  labDnsNote: t('settings:labDnsNote'),
  labCaddyNote: t('settings:labCaddyNote'),
  labProxyNote: t('settings:labProxyNote'),
  labVerifyNote: t('settings:labVerifyNote'),
  labConnectIntro: t('settings:labConnectIntro'),
  labConnectNote: t('settings:labConnectNote'),
  labServerUrlField: t('settings:labServerUrlField'),
  labAccountExample: t('settings:labAccountExample'),
  labPasswordExample: t('settings:labPasswordExample'),
  labEngineSetupNote: t('settings:labEngineSetupNote'),

  labSceneTools: t('settings:labSceneTools'),
  labScenePrevious: t('settings:labScenePrevious'),
  labWizardServer: t('settings:labWizardServer'),
  labWizardEngine: t('settings:labWizardEngine'),
  labWizardMembers: t('settings:labWizardMembers'),
  labWizardConnect: t('settings:labWizardConnect'),
  labWizardEnable: t('settings:labWizardEnable'),
  labWizardInvite: t('settings:labWizardInvite'),
  labWizardLogin: t('settings:labWizardLogin'),
  labWizardSpace: t('settings:labWizardSpace'),
  labWizardDemo: t('settings:labWizardDemo'),
  labWizardPause: t('settings:labWizardPause'),
  labWizardPlay: t('settings:labWizardPlay'),
  labWizardReplay: t('settings:labWizardReplay'),
  labWizardFrame: t('settings:labWizardFrame'),
  labWizardPrevious: t('settings:labWizardPrevious'),
  labWizardNext: t('settings:labWizardNext'),
  labWizardDone: t('settings:labWizardDone'),
  labWizardDetails: t('settings:labWizardDetails'),
  labDeployChoice: t('settings:labDeployChoice'),
  labSystemdHelp: t('settings:labSystemdHelp'),
  labReadyData: t('settings:labReadyData'),
  labReadyNetwork: t('settings:labReadyNetwork'),
  labReadyAccount: t('settings:labReadyAccount'),
  labChecklistProgress: t('settings:labChecklistProgress'),
  labMemberPath: t('settings:labMemberPath'),
  labSharedSpace: t('settings:labSharedSpace'),
  labCliSpace: t('settings:labCliSpace'),
  labPreviewName: t('settings:labPreviewName'),
  labPreviewSpace: t('settings:labPreviewSpace'),
  labPreviewInvalid: t('settings:labPreviewInvalid'),
  labCliReady: t('settings:labCliReady'),
  labCliNext: t('settings:labCliNext'),
  labCliWait: t('settings:labCliWait'),

  'labGuideTitle': t('settings:labGuideTitle'),
  'labAdvanced': t('settings:labAdvanced'),
  'labIntro': t('settings:labIntro'),
  'labGuideServer': t('settings:labGuideServer'),
  'labGuideEngine': t('settings:labGuideEngine'),
  'labGuideMembers': t('settings:labGuideMembers'),
  'labGuideServerText': t('settings:labGuideServerText'),
  'labGuideOllama': t('settings:labGuideOllama'),
  'labGuideVllm': t('settings:labGuideVllm'),
  'labGuideModels': t('settings:labGuideModels'),
  'labGuideNetwork': t('settings:labGuideNetwork'),
  'labGuideMembersText': t('settings:labGuideMembersText'),
  'labGuideCli': t('settings:labGuideCli'),
  'labCloseGuide': t('settings:labCloseGuide'),
  'labHelp_enabled': t('settings:labHelp_enabled'),
  'labHelp_password': t('settings:labHelp_password'),
  'labHelp_engine': t('settings:labHelp_engine'),
  'labHelp_url': t('settings:labHelp_url'),
  'labHelp_models': t('settings:labHelp_models'),
  'labHelp_default-model': t('settings:labHelp_default-model'),
  'labHelp_total-limit': t('settings:labHelp_total-limit'),
  'labHelp_user-limit': t('settings:labHelp_user-limit'),
  'labHelp_api-key': t('settings:labHelp_api-key'),
  'labHelp_username': t('settings:labHelp_username'),
  'labHelp_member-password': t('settings:labHelp_member-password'),
  'labHelp_personal-provider': t('settings:labHelp_personal-provider'),
  'labHelp_personal-model': t('settings:labHelp_personal-model'),
})

export function initializeLabGuide() {
  const panel = document.getElementById('tab-lab')
  const node = (tag, key) => {
    const element = document.createElement(tag)
    if (key) {
      element.dataset.i18n = `settings:${key}`
      element.textContent = labels()[key] || t(`settings:${key}`)
    }
    return element
  }
  const intro = node('p', 'labIntro')
  const open = node('button', 'labInstallGuide')
  open.type = 'button'
  open.className = 'btn btn-secondary'
  const introduction = node('div')
  introduction.className = 'lab-introduction'
  const connect = node('button', 'labConnectionGuide')
  connect.type = 'button'
  connect.className = 'btn btn-secondary'
  connect.disabled = true
  const unlockHint = node('p', 'labInstallFirst')
  unlockHint.id = 'lab-guide-unlock-hint'
  connect.setAttribute('aria-describedby', unlockHint.id)
  const cliOpen = node('button', 'labCliInstall')
  cliOpen.type = 'button'
  cliOpen.className = 'btn btn-secondary'
  introduction.append(intro, open, connect, cliOpen, unlockHint)
  panel.prepend(introduction)
  for (const input of document.querySelectorAll('#tab-lab input, #tab-lab select, #tab-lab textarea, #lab-personal-form input, #lab-personal-form select')) {
    const key = `labHelp_${input.id.replace('lab-', '')}`
    const help = node('p', key)
    help.id = `${input.id}-help`
    help.className = 'lab-field-help'
    help.setAttribute('popover', 'auto')
    const button = node('button')
    button.type = 'button'
    button.innerHTML = icon('helpCircle', 16, 'aria-hidden="true"')
    button.className = 'lab-help-button'
    const label = document.querySelector(`label[for="${input.id}"]`)
      || input.closest('label')?.querySelector('.toggle-switch-label')
    button.setAttribute('aria-label', `${label?.textContent || t('settings:labEnable')} ?`)
    button.setAttribute('aria-controls', help.id)
    button.setAttribute('aria-expanded', 'false')
    button.setAttribute('popovertarget', help.id)
    button.onclick = event => {
      event.preventDefault()
      if (help.matches(':popover-open')) {
        help.hidePopover()
        return
      }
      help.showPopover()
      const rect = button.getBoundingClientRect()
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - help.offsetWidth - 12))
      const top = rect.bottom + 8 + help.offsetHeight <= window.innerHeight - 12
        ? rect.bottom + 8
        : Math.max(12, rect.top - help.offsetHeight - 8)
      help.style.left = `${left}px`
      help.style.top = `${top}px`
    }
    help.addEventListener('toggle', () => {
      button.setAttribute('aria-expanded', String(help.matches(':popover-open')))
    })
    input.setAttribute('aria-describedby', help.id)
    const heading = node('span')
    heading.className = 'lab-field-heading'
    label.replaceWith(heading)
    heading.append(label, button)
    heading.append(help)
  }
  const dialog = node('dialog')
  dialog.className = 'modal-content lab-guide-dialog'
  dialog.setAttribute('aria-labelledby', 'lab-guide-title')
  const title = node('h2', 'labGuideTitle')
  title.id = 'lab-guide-title'
  const close = node('button', 'labCloseGuide')
  close.type = 'button'
  close.className = 'close-btn'
  close.removeAttribute('data-i18n')
  close.innerHTML = icon('x', 16, 'aria-hidden="true"')
  close.dataset.i18nAriaLabel = 'settings:labCloseGuide'
  close.setAttribute('aria-label', t('settings:labCloseGuide'))
  close.onclick = () => dialog.close()
  const header = node('div')
  header.className = 'modal-header'
  header.append(title, close)
  const body = node('div')
  body.className = 'lab-guide-body'
  const stepper = node('ol')
  stepper.className = 'guide-stepper'
  stepper.dataset.i18nAriaLabel = 'onboarding:stepperAria'
  stepper.setAttribute('aria-label', t('onboarding:stepperAria'))
  dialog.append(header, stepper, body)

  let mode = 'install'
  let deployment = 'docker'
  let method = 'ssh'
  let completedMethod
  let opener = open
  const parameters = { ...defaultGuideParameters }
  // Only completion and method are persisted; hostnames and credentials are not.
  try {
    const saved = JSON.parse(localStorage.getItem('easypaper.labGuide.v1') || 'null')
    if (['ssh', 'https'].includes(saved?.method)) {
      completedMethod = method = saved.method
      if (['docker', 'systemd'].includes(saved.deployment)) deployment = saved.deployment
      connect.disabled = false
      unlockHint.hidden = true
    }
  } catch { /* The guide also works when storage is unavailable. */ }
  const steps = [
    { title: 'labInstallStep', text: 'labInstallIntro' },
    { title: 'labMethodStep', text: 'labMethodIntro' },
    { title: 'labAccessStep', text: 'labAccessIntro' },
  ]
  let scenes
  let step = 0
  let frame = 0
  let elapsed = 0
  let timer
  let paused = false
  let animation
  let followedElement
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const description = node('p')
  const prerequisites = node('details')
  prerequisites.className = 'lab-guide-prerequisites'
  prerequisites.append(node('summary', 'labSceneTools'))
  const links = node('div')
  const renderPrerequisites = () => {
    links.replaceChildren()
    const resources = deployment === 'docker'
      ? [['Docker Compose', 'https://docs.docker.com/engine/install/ubuntu/']]
      : [['Node.js', 'https://nodejs.org/en/download'], ['Python', 'https://www.python.org/downloads/']]
    for (const [name, href] of resources) {
      const link = node('a')
      link.textContent = name
      link.href = href
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      links.append(link)
    }
  }
  prerequisites.append(links)
  const demo = node('div')
  demo.className = 'lab-guide-demo'
  const screen = node('div')
  screen.className = 'lab-guide-screen'
  screen.setAttribute('role', 'img')
  const screenTitle = node('div')
  const canvas = node('div')
  canvas.className = 'lab-scene-canvas'
  canvas.setAttribute('aria-hidden', 'true')
  screen.append(screenTitle, canvas)
  const sceneNote = node('p')
  sceneNote.id = 'lab-guide-scene-note'
  const caption = node('p')
  caption.setAttribute('role', 'status')
  caption.className = 'lab-guide-caption'
  const controls = node('div')
  controls.className = 'lab-guide-controls'
  const button = (key, action) => {
    const element = node('button', key)
    element.type = 'button'
    element.className = 'btn btn-secondary'
    element.onclick = action
    return element
  }
  const playbackIcons = {
    labScenePrevious: '<path d="m14 6-6 6 6 6"/>',
    labWizardPause: '<path d="M9 5v14M15 5v14"/>',
    labWizardPlay: '<path d="m8 5 11 7-11 7Z"/>',
    labWizardReplay: '<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6"/>',
    labWizardFrame: '<path d="m10 6 6 6-6 6"/>',
  }
  const setPlaybackIcon = (element, key) => {
    element.removeAttribute('data-i18n')
    element.dataset.i18nTitle = `settings:${key}`
    element.dataset.i18nAriaLabel = `settings:${key}`
    element.title = t(`settings:${key}`)
    element.setAttribute('aria-label', element.title)
    element.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${playbackIcons[key]}</svg>`
  }
  const stop = () => clearTimeout(timer)
  const updateToggle = () => {
    setPlaybackIcon(toggle, paused ? 'labWizardPlay' : 'labWizardPause')
    toggle.hidden = reducedMotion.matches
  }
  const paint = () => {
    animation.update(reducedMotion.matches ? animation.duration : elapsed, reducedMotion.matches)
    canvas.dataset.elapsed = String(elapsed)
    canvas.dataset.complete = String(reducedMotion.matches || elapsed >= animation.duration)
    const candidates = [...canvas.querySelectorAll('.is-active, .is-pressed, .lab-demo-result')]
    const active = candidates.filter(element => element.getClientRects().length).at(-1)
    if (!reducedMotion.matches && active && active !== followedElement) {
      const bounds = active.getBoundingClientRect()
      const viewport = body.getBoundingClientRect()
      if (bounds.bottom > viewport.bottom) body.scrollTop += bounds.bottom - viewport.bottom + 12
      else if (bounds.top < viewport.top) body.scrollTop -= viewport.top - bounds.top + 12
    }
    followedElement = active
  }
  const schedule = () => {
    stop()
    if (!dialog.open || paused || reducedMotion.matches || elapsed >= animation.duration) return
    timer = setTimeout(() => {
      elapsed += 80
      paint()
      schedule()
    }, 80)
  }
  const renderFrame = () => {
    stop()
    const scene = scenes[step][frame]
    renderCommands(scene)
    followedElement = undefined
    screenTitle.textContent = scene.title
    sceneNote.textContent = scene.note
    animation = mountLabScene(canvas, scene)
    animation.update(animation.duration, true)
    screen.setAttribute('aria-label', `${scene.title}. ${scene.note}. ${canvas.textContent}`)
    elapsed = reducedMotion.matches ? animation.duration : 0
    caption.textContent = t('settings:labSceneCount', { current: frame + 1, total: scenes[step].length })
    if (mode === 'connect') {
      const labels = scenes[step].map(scene => scene.kind === 'terminal'
        ? t('settings:labSshTunnelStep') : t('settings:labSignInStep'))
      renderGuideStepper(stepper, labels, frame)
    }
    backFrame.disabled = frame === 0
    const valid = validGuideParameters(parameters, scene.parameters || [])
    nextFrame.disabled = frame === scenes[step].length - 1 || !valid
    next.disabled = frame < scenes[step].length - 1 || !valid
    paused = false
    updateToggle()
    paint()
    schedule()
  }
  const toggle = button('labWizardPause', () => {
    paused = !paused
    if (!paused && elapsed >= animation.duration) elapsed = 0
    updateToggle()
    paint()
    schedule()
  })
  toggle.removeAttribute('data-i18n')
  const replay = button('labWizardReplay', () => {
    paused = false
    updateToggle()
    renderFrame()
  })
  const backFrame = button('labScenePrevious', () => { frame -= 1; renderFrame() })
  const nextFrame = button('labWizardFrame', () => { frame += 1; renderFrame() })
  for (const [element, key] of [[backFrame, 'labScenePrevious'], [toggle, 'labWizardPause'], [replay, 'labWizardReplay'], [nextFrame, 'labWizardFrame']]) {
    setPlaybackIcon(element, key)
  }
  controls.append(backFrame, toggle, replay, nextFrame, caption)
  demo.append(sceneNote, node('p', 'labWizardDemo'), screen)
  const reference = node('a', 'labWizardDetails')
  reference.href = 'https://github.com/orion-gz/EasyPaper/blob/main/docs/lab-mode.md'
  reference.target = '_blank'
  reference.rel = 'noopener noreferrer'
  const choices = node('div')
  choices.className = 'segmented-control'
  choices.setAttribute('role', 'group')
  const commandArea = node('div')
  commandArea.className = 'lab-guide-commands'
  const parameterFields = node('div')
  parameterFields.className = 'lab-guide-parameters'
  const snippet = node('div')
  snippet.className = 'lab-guide-snippet'
  const code = node('code')
  code.tabIndex = 0
  const copyStatus = node('p')
  copyStatus.setAttribute('role', 'status')
  const copy = button('labCopyCommand', async () => {
    await copyTextWithFeedback(code.textContent, {
      button: copy,
      onCopied: () => { copyStatus.textContent = t('settings:labCopiedCommand') },
      onError: () => { copyStatus.textContent = t('settings:labCopyFailed') },
    })
  })
  copy.className = 'icon-btn lab-guide-copy'
  copy.removeAttribute('data-i18n')
  copy.innerHTML = copyActionIconHtml('clipboard', 16)
  copy.dataset.i18nAriaLabel = 'settings:labCopyCommand'
  copy.dataset.i18nTitle = 'settings:labCopyCommand'
  copy.setAttribute('aria-label', t('settings:labCopyCommand'))
  copy.title = t('settings:labCopyCommand')
  snippet.append(code, copy)
  const downloads = node('div')
  downloads.className = 'lab-guide-choices'
  for (const [platform, key] of [['unix', 'labDownloadSshUnix'], ['windows', 'labDownloadSshWindows']]) {
    const download = button(key, () => {
      const file = sshLauncher(parameters, platform)
      const url = URL.createObjectURL(new Blob([file.content], { type: 'text/plain;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = file.name
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
    downloads.append(download)
  }
  const downloadHint = node('p', 'labDownloadSshHint')
  const maintenance = node('details')
  maintenance.className = 'lab-guide-maintenance'
  maintenance.append(node('summary', 'labMaintenanceTitle'), node('p', 'labMaintenanceNote'))
  const maintenanceCode = node('pre')
  maintenance.append(maintenanceCode)
  commandArea.append(parameterFields, snippet, copyStatus, downloads, downloadHint)
  const refreshScenes = () => {
    scenes = mode === 'install' ? installationScenes(deployment, method, parameters) : connectionScenes(completedMethod, parameters)
  }
  const renderCommands = scene => {
    parameterFields.replaceChildren()
    copyStatus.textContent = ''
    const updateCode = () => {
      refreshScenes()
      const current = scenes[step][frame]
      code.textContent = current.copy || current.commands?.map(([command]) => command).join('\n') || ''
      snippet.hidden = !code.textContent
      copy.disabled = !validGuideParameters(parameters, scene.parameters || [])
      downloads.hidden = downloadHint.hidden = !current.sshDownload
      for (const download of downloads.querySelectorAll('button')) download.disabled = copy.disabled
      nextFrame.disabled = frame === scenes[step].length - 1 || copy.disabled
      next.disabled = frame < scenes[step].length - 1 || copy.disabled
      copyStatus.textContent = copy.disabled ? t('settings:labInvalidParameters') : ''
    }
    const keys = { host: 'labHostField', user: 'labUserField', port: 'labPortField', localPort: 'labLocalPortField', domain: 'labDomainField', model: 'labEngineModelField', publicIp: 'labPublicIpField' }
    const advanced = node('details')
    advanced.className = 'lab-guide-advanced'
    advanced.append(node('summary', 'labAdvanced'))
    const advancedFields = node('div')
    advancedFields.className = 'lab-guide-parameters'
    advanced.append(advancedFields)
    const hasSshAddress = scene.parameters?.includes('host') && scene.parameters?.includes('user')
    const hints = { host: 'researcher@192.168.1.100', port: '22', localPort: '18000', domain: 'lab.example.com', model: 'qwen3:4b', publicIp: '203.0.113.10' }
    for (const name of scene.parameters || []) {
      if (hasSshAddress && name === 'user') continue
      const label = node('label', keys[name])
      const input = node('input')
      input.className = 'lab-guide-input'
      input.id = `lab-guide-param-${name}`
      input.value = hasSshAddress && name === 'host' ? `${parameters.user}@${parameters.host}` : parameters[name]
      input.placeholder = hints[name] || parameters[name]
      input.readOnly = scene.readOnlyParameters?.includes(name) || false
      input.setAttribute('aria-describedby', sceneNote.id)
      input.type = name.toLowerCase().includes('port') ? 'number' : 'text'
      if (input.type === 'number') { input.min = '1'; input.max = '65535' }
      input.autocomplete = 'off'
      input.spellcheck = false
      label.htmlFor = input.id
      input.oninput = () => {
        if (hasSshAddress && name === 'host') {
          const parts = input.value.trim().split('@')
          parameters.user = parts.length === 2 ? parts[0] : ''
          parameters.host = parts.length === 2 ? parts[1] : ''
        } else parameters[name] = input.value.trim()
        updateCode()
        // Keep the existing animation in sync without stealing input focus.
        stop()
        animation = mountLabScene(canvas, scenes[step][frame])
        screenTitle.textContent = scenes[step][frame].title
        animation.update(animation.duration, true)
        screen.setAttribute('aria-label', `${scene.note}. ${canvas.textContent}`)
        elapsed = animation.duration
        paint()
      }
      const field = node('div')
      field.className = 'form-group'
      field.append(label, input)
      const hint = node('p')
      hint.id = `${input.id}-hint`
      hint.className = 'lab-guide-field-hint'
      hint.textContent = input.placeholder
      input.setAttribute('aria-describedby', `${sceneNote.id} ${hint.id}`)
      field.append(hint)
      if (name === 'port' || name === 'localPort') advancedFields.append(field)
      else parameterFields.append(field)
    }
    if (advancedFields.childElementCount) parameterFields.append(advanced)
    updateCode()
    commandArea.hidden = !scene.parameters?.length && snippet.hidden
  }
  const renderChoices = () => {
    choices.replaceChildren()
    const options = mode === 'install' && step === 0
      ? [['docker', 'Docker'], ['systemd', 'systemd']]
      : mode === 'install' && step === 1
        ? [['ssh', t('settings:labSshChoice')], ['https', t('settings:labHttpsChoice')]] : []
    choices.hidden = !options.length
    choices.setAttribute('aria-label', t(step === 0 ? 'settings:labDeployChoice' : 'settings:labMethodStep'))
    for (const [value, text] of options) {
      const choice = node('button')
      choice.type = 'button'
      choice.onclick = () => {
        if (value === (step === 0 ? deployment : method)) return
        if (step === 0) deployment = value
        else method = value
        // Changing the installation path requires reviewing it before reconnecting.
        completedMethod = undefined
        connect.disabled = true
        unlockHint.hidden = false
        try { localStorage.removeItem('easypaper.labGuide.v1') } catch { /* optional persistence */ }
        refreshScenes()
        renderStep()
        choices.querySelector('[aria-pressed="true"]').focus()
      }
      choice.textContent = text
      choice.setAttribute('aria-pressed', String(value === (step === 0 ? deployment : method)))
      choices.append(choice)
    }
  }
  body.append(description, choices, prerequisites, demo, commandArea, maintenance, reference)
  const footer = node('div')
  footer.className = 'lab-guide-footer'
  const previous = button('labWizardPrevious', () => { step -= 1; renderStep() })
  const next = button('labWizardNext', () => {
    if (step === scenes.length - 1) {
      if (mode === 'install') {
        completedMethod = method
        connect.disabled = false
        unlockHint.hidden = true
        try { localStorage.setItem('easypaper.labGuide.v1', JSON.stringify({ method, deployment })) } catch { /* optional persistence */ }
      }
      dialog.close()
    } else { step += 1; renderStep() }
  })
  next.removeAttribute('data-i18n')
  next.className = 'btn btn-primary'
  footer.append(previous, next)
  dialog.append(controls, footer)
  const renderStep = () => {
    frame = 0
    paused = false
    if (mode === 'install') {
      renderGuideStepper(stepper, steps.map(item => t(`settings:${item.title}`)), step)
    }
    description.textContent = t(`settings:${mode === 'install' ? steps[step].text : 'labConnectIntro'}`)
    if (mode === 'install' && step === 0) {
      renderPrerequisites()
    }
    prerequisites.hidden = mode !== 'install' || step !== 0
    renderChoices()
    maintenance.hidden = mode !== 'install'
    maintenanceCode.textContent = `sudo bash deploy/lab/diagnose.sh --deployment ${deployment}\nsudo bash deploy/lab/update.sh --deployment ${deployment}\nsudo bash deploy/lab/rollback.sh --deployment ${deployment} --snapshot SNAPSHOT_ID`
    previous.disabled = step === 0
    next.textContent = t(`settings:${step === scenes.length - 1 ? 'labWizardDone' : 'labWizardNext'}`)
    updateToggle()
    const hasScenes = scenes[step].length > 0
    demo.hidden = controls.hidden = commandArea.hidden = !hasScenes
    next.disabled = false
    if (hasScenes) renderFrame()
    else stop()
    body.scrollTop = 0
    const current = stepper.querySelector('[aria-current="step"]')
    current.tabIndex = -1
    current.focus({ preventScroll: true })
  }
  reducedMotion.addEventListener('change', () => {
    updateToggle()
    if (!animation || controls.hidden) return
    paint()
    schedule()
  })
  panel.append(dialog)
  const showGuide = guideMode => {
    mode = guideMode
    opener = mode === 'install' ? open : connect
    title.removeAttribute('data-i18n')
    title.textContent = t(`settings:${mode === 'install' ? 'labInstallGuide' : 'labConnectionGuide'}`)
    refreshScenes()
    step = 0
    paused = false
    dialog.showModal()
    renderStep()
  }
  open.onclick = () => showGuide('install')
  connect.onclick = () => showGuide('connect')
  dialog.addEventListener('close', () => { stop(); opener.focus() })

  // Install with an agent CLI on the server; its connection code unlocks the connection guide.
  const cliDialog = node('dialog')
  cliDialog.className = 'modal-content lab-cli-dialog'
  cliDialog.setAttribute('aria-labelledby', 'lab-cli-title')
  const cliTitle = node('h2', 'labCliInstall')
  cliTitle.id = 'lab-cli-title'
  const cliClose = close.cloneNode(true)
  cliClose.onclick = () => cliDialog.close()
  const cliHeader = node('div')
  cliHeader.className = 'modal-header'
  cliHeader.append(cliTitle, cliClose)
  const cliStep = (key, ...children) => {
    const item = node('li')
    item.append(node('p', key), ...children)
    return item
  }
  const cliLinks = node('div')
  cliLinks.className = 'lab-cli-links'
  for (const [name, href] of [['Claude Code', 'https://github.com/anthropics/claude-code'], ['Codex', 'https://github.com/openai/codex'], ['Antigravity (agy)', 'https://antigravity.google/docs/install']]) {
    const link = node('a')
    link.textContent = name
    link.href = href
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    cliLinks.append(link)
  }
  const promptText = node('textarea')
  promptText.className = 'lab-cli-prompt'
  promptText.readOnly = true
  promptText.rows = 10
  promptText.spellcheck = false
  promptText.dataset.i18nAriaLabel = 'settings:labCliShowPrompt'
  promptText.setAttribute('aria-label', t('settings:labCliShowPrompt'))
  const promptDetails = node('details')
  promptDetails.append(node('summary', 'labCliShowPrompt'), promptText)
  const promptStatus = node('p')
  promptStatus.className = 'lab-cli-status'
  promptStatus.setAttribute('role', 'status')
  const copyPrompt = button('labCliCopyPrompt', async () => {
    await copyTextWithFeedback(promptText.value, {
      button: copyPrompt,
      copiedLabel: t('viewer:citation.copied'),
      onCopied: () => { promptStatus.textContent = t('settings:labCopiedCommand') },
      onError: () => {
        // Insecure origins have no Clipboard API; leave the prompt selected for manual copy.
        promptStatus.textContent = t('settings:labCopyFailed')
        promptDetails.open = true
        promptText.select()
      },
    })
  })
  copyPrompt.className = 'btn btn-primary'
  copyPrompt.removeAttribute('data-i18n')
  copyPrompt.innerHTML = copyActionIconHtml('copy', 14)
  const copyPromptLabel = node('span', 'labCliCopyPrompt')
  copyPromptLabel.dataset.copyLabel = ''
  copyPrompt.append(copyPromptLabel)
  const codeForm = node('form')
  codeForm.className = 'form-group lab-cli-code'
  const codeLabel = node('label', 'labCliCodeField')
  codeLabel.htmlFor = 'lab-cli-code'
  const codeInput = node('input')
  codeInput.id = 'lab-cli-code'
  codeInput.autocomplete = 'off'
  codeInput.spellcheck = false
  codeInput.placeholder = 'easypaper-lab:v1:…'
  const codeStatus = node('p')
  codeStatus.id = 'lab-cli-code-status'
  codeStatus.className = 'lab-cli-status is-error'
  codeStatus.setAttribute('role', 'status')
  codeInput.setAttribute('aria-describedby', codeStatus.id)
  const apply = node('button', 'labCliApply')
  apply.type = 'submit'
  apply.className = 'btn btn-primary'
  const codeRow = node('div')
  codeRow.append(codeInput, apply)
  codeForm.append(codeLabel, codeRow)
  codeForm.onsubmit = event => {
    event.preventDefault()
    let values
    try { values = parseConnectionCode(codeInput.value) } catch (error) {
      codeStatus.textContent = error.message
      codeInput.setAttribute('aria-invalid', 'true')
      codeInput.focus()
      return
    }
    deployment = values.deployment
    method = completedMethod = values.method
    // Hostnames stay in memory, like values typed into the guide.
    for (const name of ['host', 'user', 'port', 'domain', 'model']) if (values[name]) parameters[name] = values[name]
    connect.disabled = false
    unlockHint.hidden = true
    try { localStorage.setItem('easypaper.labGuide.v1', JSON.stringify({ method, deployment })) } catch { /* optional persistence */ }
    cliDialog.close()
    showGuide('connect')
  }
  const cliSteps = node('ol')
  cliSteps.className = 'lab-cli-steps'
  cliSteps.append(
    cliStep('labCliStepConnect', cliLinks),
    cliStep('labCliStepPrompt', copyPrompt, promptStatus, promptDetails),
    cliStep('labCliStepCode', codeForm, codeStatus),
  )
  cliDialog.append(cliHeader, cliSteps)
  panel.append(cliDialog)
  cliOpen.onclick = () => {
    // Built on open so the agent talks in the current UI language.
    promptText.value = cliInstallPrompt(UI_LOCALES[getLocale()]?.nativeName || 'English')
    promptStatus.textContent = codeStatus.textContent = ''
    codeInput.removeAttribute('aria-invalid')
    cliDialog.showModal()
  }
}
