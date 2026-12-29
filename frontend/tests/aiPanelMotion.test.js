import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createPanelVisibilityController } from '../src/aiPanel/panelState.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FRONTEND_DIR = resolve(__dirname, '..')
const readFrontend = (relPath) => readFileSync(resolve(FRONTEND_DIR, relPath), 'utf8')
const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

function extractBalancedBlock(source, openBraceIndex) {
  let depth = 0
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return { body: source.slice(openBraceIndex + 1, i), endIndex: i }
    }
  }
  throw new Error(`Unbalanced brace starting at index ${openBraceIndex}`)
}

function extractRuleBodies(css, selectorPattern) {
  const clean = stripCssComments(css)
  const matches = []
  let i = 0
  while (i < clean.length) {
    const open = clean.indexOf('{', i)
    if (open === -1) break
    const header = clean.slice(i, open).trim()
    const { body, endIndex } = extractBalancedBlock(clean, open)
    if (header.startsWith('@media')) {
      matches.push(...extractRuleBodies(body, selectorPattern))
    } else if (selectorPattern.test(header)) {
      matches.push({ header, body })
    }
    i = endIndex + 1
  }
  return matches
}

function extractMediaBlock(css, querySubstring) {
  const clean = stripCssComments(css)
  const blocks = []
  const re = /@media\s*([^{]+)\{/g
  let match
  while ((match = re.exec(clean)) !== null) {
    const open = match.index + match[0].length - 1
    const { body } = extractBalancedBlock(clean, open)
    if (match[1].includes(querySubstring)) blocks.push(body)
    re.lastIndex = open + body.length + 2
  }
  return blocks.join('\n')
}

function createFakeRoot({ hidden = true } = {}) {
  const classes = new Set()
  const listeners = new Map()
  return {
    hidden,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    addEventListener(type, fn) {
      const set = listeners.get(type) || new Set()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    dispatch(type, event) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event)
    },
    listenerCount(type) {
      return listeners.get(type)?.size || 0
    },
  }
}

function createFakeTimers() {
  let nextId = 1
  const scheduled = new Map()
  const cleared = []
  return {
    scheduled,
    cleared,
    setTimer(fn, ms) {
      const id = nextId++
      scheduled.set(id, { id, fn, ms })
      return id
    },
    clearTimer(id) {
      cleared.push(id)
      scheduled.delete(id)
    },
    runAll() {
      for (const entry of [...scheduled.values()]) {
        scheduled.delete(entry.id)
        entry.fn()
      }
    },
  }
}

test('open sets hidden=false, removes is-closing, reports isOpen=true, and notifies listener', () => {
  const root = createFakeRoot({ hidden: true })
  root.classList.add('is-closing')
  const events = []
  const ctrl = createPanelVisibilityController({
    root,
    onOpenStateChange: (isOpen) => events.push(isOpen),
  })

  assert.equal(ctrl.isOpen(), false)
  ctrl.setOpen(true)
  assert.equal(root.hidden, false)
  assert.equal(root.classList.contains('is-closing'), false)
  assert.equal(ctrl.isOpen(), true)
  assert.deepEqual(events, [true])

  // Inline panels start open and ignore close requests
  const inlineRoot = createFakeRoot({ hidden: false })
  const inlineEvents = []
  const inlineCtrl = createPanelVisibilityController({
    root: inlineRoot,
    inline: true,
    onOpenStateChange: (isOpen) => inlineEvents.push(isOpen),
  })
  assert.equal(inlineCtrl.isOpen(), true)
  inlineCtrl.setOpen(false)
  assert.equal(inlineCtrl.isOpen(), true)
  assert.equal(inlineRoot.hidden, false)
  assert.equal(inlineRoot.classList.contains('is-closing'), false)
  assert.deepEqual(inlineEvents, [true])
})

test('animated close hides on animationend (ignoring children) or on 210ms fallback timer', () => {
  // Path A: animationend on root completes close and clears timer
  const rootA = createFakeRoot({ hidden: true })
  const timersA = createFakeTimers()
  const eventsA = []
  const ctrlA = createPanelVisibilityController({
    root: rootA,
    onOpenStateChange: (isOpen) => eventsA.push(isOpen),
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: timersA.setTimer,
    clearTimer: timersA.clearTimer,
  })

  ctrlA.setOpen(true)
  ctrlA.setOpen(false)
  assert.deepEqual(eventsA, [true, false])
  assert.equal(ctrlA.isOpen(), false)
  assert.equal(rootA.classList.contains('is-closing'), true)
  assert.equal(rootA.hidden, false)
  assert.equal(timersA.scheduled.size, 1)
  assert.equal([...timersA.scheduled.values()][0].ms, 210)
  assert.equal(rootA.listenerCount('animationend'), 1)

  // Bubbled child animationend must be ignored
  rootA.dispatch('animationend', { target: {} })
  assert.equal(rootA.hidden, false)
  assert.equal(rootA.classList.contains('is-closing'), true)
  assert.equal(timersA.scheduled.size, 1)

  // Root animationend finishes close cleanly
  rootA.dispatch('animationend', { target: rootA })
  assert.equal(rootA.hidden, true)
  assert.equal(rootA.classList.contains('is-closing'), false)
  assert.equal(timersA.scheduled.size, 0)
  assert.equal(rootA.listenerCount('animationend'), 0)

  // Path B: fallback timer fires when animationend never arrives
  const rootB = createFakeRoot({ hidden: true })
  const timersB = createFakeTimers()
  const ctrlB = createPanelVisibilityController({
    root: rootB,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: timersB.setTimer,
    clearTimer: timersB.clearTimer,
  })
  ctrlB.setOpen(true)
  ctrlB.setOpen(false)
  assert.equal(rootB.hidden, false)
  assert.equal(rootB.classList.contains('is-closing'), true)

  timersB.runAll()
  assert.equal(rootB.hidden, true)
  assert.equal(rootB.classList.contains('is-closing'), false)
  assert.equal(rootB.listenerCount('animationend'), 0)
})

test('mid-close reopen cancels pending close timer and keeps panel open', () => {
  const root = createFakeRoot({ hidden: true })
  const timers = createFakeTimers()
  const events = []
  const ctrl = createPanelVisibilityController({
    root,
    onOpenStateChange: (isOpen) => events.push(isOpen),
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  })

  ctrl.setOpen(true)
  ctrl.setOpen(false)
  const pendingTimer = [...timers.scheduled.values()][0]
  assert.ok(pendingTimer)

  ctrl.setOpen(true)
  assert.equal(timers.scheduled.size, 0)
  assert.deepEqual(timers.cleared, [pendingTimer.id])
  assert.equal(root.classList.contains('is-closing'), false)
  assert.equal(root.hidden, false)
  assert.equal(ctrl.isOpen(), true)
  assert.equal(root.listenerCount('animationend'), 0)
  assert.deepEqual(events, [true, false, true])

  // Even if the stale timer callback or animationend runs, panel stays open
  pendingTimer.fn()
  root.dispatch('animationend', { target: root })
  assert.equal(root.hidden, false)
  assert.equal(ctrl.isOpen(), true)
})

test('immediate close, reduced motion, non-browser env, already-hidden, and destroy skip fallback timers', () => {
  // immediate: true while closing cancels prior timer synchronously
  const root1 = createFakeRoot({ hidden: true })
  const timers1 = createFakeTimers()
  const ctrl1 = createPanelVisibilityController({
    root: root1,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: timers1.setTimer,
    clearTimer: timers1.clearTimer,
  })
  ctrl1.setOpen(true)
  ctrl1.setOpen(false)
  const oldId = [...timers1.scheduled.keys()][0]
  ctrl1.setOpen(false, { immediate: true })
  assert.deepEqual(timers1.cleared, [oldId])
  assert.equal(timers1.scheduled.size, 0)
  assert.equal(root1.hidden, true)
  assert.equal(root1.classList.contains('is-closing'), false)
  assert.equal(root1.listenerCount('animationend'), 0)

  // reducedMotion: true uses 110ms opacity-only close animation (no translation) and hides via animationend or 140ms fallback
  const root2 = createFakeRoot({ hidden: true })
  const timers2 = createFakeTimers()
  const ctrl2 = createPanelVisibilityController({
    root: root2,
    reducedMotion: () => true,
    canAnimate: () => true,
    setTimer: timers2.setTimer,
    clearTimer: timers2.clearTimer,
  })
  ctrl2.setOpen(true)
  ctrl2.setOpen(false)
  assert.equal(root2.hidden, false)
  assert.equal(root2.classList.contains('is-closing'), true)
  assert.equal(timers2.scheduled.size, 1)
  assert.equal([...timers2.scheduled.values()][0].ms, 140)
  timers2.runAll()
  assert.equal(root2.hidden, true)
  assert.equal(root2.classList.contains('is-closing'), false)

  // canAnimate: false (non-browser / no matchMedia)
  const root3 = createFakeRoot({ hidden: true })
  const timers3 = createFakeTimers()
  const ctrl3 = createPanelVisibilityController({
    root: root3,
    reducedMotion: () => false,
    canAnimate: () => false,
    setTimer: timers3.setTimer,
    clearTimer: timers3.clearTimer,
  })
  ctrl3.setOpen(true)
  ctrl3.setOpen(false)
  assert.equal(root3.hidden, true)
  assert.equal(root3.classList.contains('is-closing'), false)
  assert.equal(timers3.scheduled.size, 0)

  // destroy clears pending timer and animationend listener
  const root4 = createFakeRoot({ hidden: true })
  const timers4 = createFakeTimers()
  const ctrl4 = createPanelVisibilityController({
    root: root4,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: timers4.setTimer,
    clearTimer: timers4.clearTimer,
  })
  ctrl4.setOpen(true)
  ctrl4.setOpen(false)
  assert.equal(timers4.scheduled.size, 1)
  assert.equal(root4.listenerCount('animationend'), 1)
  ctrl4.destroy()
  assert.equal(timers4.scheduled.size, 0)
  assert.equal(root4.classList.contains('is-closing'), false)
  assert.equal(root4.listenerCount('animationend'), 0)

  // Already hidden schedules no timer
  const root5 = createFakeRoot({ hidden: true })
  const timers5 = createFakeTimers()
  const ctrl5 = createPanelVisibilityController({
    root: root5,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: timers5.setTimer,
    clearTimer: timers5.clearTimer,
  })
  ctrl5.setOpen(false)
  assert.equal(root5.hidden, true)
  assert.equal(timers5.scheduled.size, 0)

  // Active exit animation defers fallback hide until animation finishes, and redundant setOpen(false) mid-close does not reset timer
  let exitPlayState = 'running'
  const root6 = createFakeRoot({ hidden: true })
  root6.getAnimations = () => [{ animationName: 'ui-slide-out-right', playState: exitPlayState }]
  const timers6 = createFakeTimers()
  const ctrl6 = createPanelVisibilityController({
    root: root6,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: timers6.setTimer,
    clearTimer: timers6.clearTimer,
  })
  ctrl6.setOpen(true)
  ctrl6.setOpen(false)
  const firstTimerId = [...timers6.scheduled.keys()][0]
  ctrl6.setOpen(false)
  assert.deepEqual([...timers6.scheduled.keys()], [firstTimerId], 'redundant close mid-flight should not reschedule')
  timers6.runAll()
  assert.equal(root6.hidden, false, 'active exit animation must not be cut short by fallback timer')
  assert.equal(root6.classList.contains('is-closing'), true)
  exitPlayState = 'finished'
  timers6.runAll()
  assert.equal(root6.hidden, true)
  assert.equal(root6.classList.contains('is-closing'), false)
})

test('fallback timer ignores paused or unrelated animations and caps retries on stuck running animations', () => {
  // Paused exit animation does NOT defer fallback (finalizes on first fallback tick)
  const pausedRoot = createFakeRoot({ hidden: true })
  pausedRoot.getAnimations = () => [{ animationName: 'ui-slide-out-right', playState: 'paused' }]
  const pausedTimers = createFakeTimers()
  const pausedCtrl = createPanelVisibilityController({
    root: pausedRoot,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: pausedTimers.setTimer,
    clearTimer: pausedTimers.clearTimer,
  })
  pausedCtrl.setOpen(true)
  pausedCtrl.setOpen(false)
  pausedTimers.runAll()
  assert.equal(pausedRoot.hidden, true)
  assert.equal(pausedRoot.classList.contains('is-closing'), false)
  assert.equal(pausedTimers.scheduled.size, 0)

  // Unrelated running animation targeting root does NOT defer fallback
  const unrelatedRoot = createFakeRoot({ hidden: true })
  unrelatedRoot.getAnimations = () => [{ animationName: 'other-anim', effect: { target: unrelatedRoot }, playState: 'running' }]
  const unrelatedTimers = createFakeTimers()
  const unrelatedCtrl = createPanelVisibilityController({
    root: unrelatedRoot,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: unrelatedTimers.setTimer,
    clearTimer: unrelatedTimers.clearTimer,
  })
  unrelatedCtrl.setOpen(true)
  unrelatedCtrl.setOpen(false)
  unrelatedTimers.runAll()
  assert.equal(unrelatedRoot.hidden, true)
  assert.equal(unrelatedRoot.classList.contains('is-closing'), false)
  assert.equal(unrelatedTimers.scheduled.size, 0)

  // Persistently running exit animation defers up to 4 retries, then deterministically finalizes
  const stuckRoot = createFakeRoot({ hidden: true })
  stuckRoot.getAnimations = () => [{ animationName: 'ui-slide-out-right', playState: 'running' }]
  const stuckTimers = createFakeTimers()
  const stuckCtrl = createPanelVisibilityController({
    root: stuckRoot,
    reducedMotion: () => false,
    canAnimate: () => true,
    setTimer: stuckTimers.setTimer,
    clearTimer: stuckTimers.clearTimer,
  })
  stuckCtrl.setOpen(true)
  stuckCtrl.setOpen(false)
  for (let i = 0; i < 4; i += 1) {
    stuckTimers.runAll()
    assert.equal(stuckRoot.hidden, false, `expected deferral on retry ${i + 1}`)
    assert.equal(stuckRoot.classList.contains('is-closing'), true)
    assert.equal(stuckTimers.scheduled.size, 1)
  }
  stuckTimers.runAll()
  assert.equal(stuckRoot.hidden, true)
  assert.equal(stuckRoot.classList.contains('is-closing'), false)
  assert.equal(stuckTimers.scheduled.size, 0)
})

test('ai-panel.css defines compositor-only slide transitions, no margin-right transition, popover/list reveals, and reduced-motion fallbacks', () => {
  const css = readFrontend('src/styles/ai-panel.css')

  const enterRules = extractRuleBodies(css, /^\.ai-panel:not\(\[hidden\]\):not\(\.ai-panel--inline\)$/)
  assert.ok(enterRules.length > 0, 'missing .ai-panel:not([hidden]):not(.ai-panel--inline) rule')
  assert.match(
    enterRules[0].body,
    /animation\s*:\s*ui-drawer-in-right\s+var\(--dur-smooth,\s*260ms\)\s+var\(--ease-out-expo,\s*cubic-bezier\(0\.16,\s*1,\s*0\.3,\s*1\)\)/,
  )

  const shadowRules = extractRuleBodies(css, /^\.ai-panel:not\(\.ai-panel--inline\)$/)
  assert.ok(shadowRules.some((r) => /box-shadow\s*:\s*var\(--shadow-md\)\s*;/.test(r.body)), 'non-inline .ai-panel keeps consistent elevation shadow')

  const exitRules = extractRuleBodies(css, /^\.ai-panel\.is-closing:not\(\.ai-panel--inline\)$/)
  assert.ok(exitRules.length > 0, 'missing .ai-panel.is-closing:not(.ai-panel--inline) rule')
  assert.match(
    exitRules[0].body,
    /animation\s*:\s*ui-slide-out-right\s+180ms\s+var\(--ease-in-quick,\s*cubic-bezier\(0\.4,\s*0,\s*1,\s*1\)\)\s+forwards/,
  )
  assert.match(exitRules[0].body, /pointer-events\s*:\s*none\s*;/)
  assert.doesNotMatch(exitRules[0].body, /box-shadow\s*:/, 'exit state must not snap box-shadow at frame 0')

  const wideMedia = extractMediaBlock(css, 'min-width: 1024px')
  const pushRules = extractRuleBodies(wideMedia, /^body\.ai-panel-open\s+#workspace-tab-panel$/)
  assert.ok(pushRules.length > 0, 'missing wide-screen push rule for #workspace-tab-panel')
  assert.match(pushRules[0].body, /margin-right\s*:\s*(?:calc\(\s*)?var\(--ai-panel-width,\s*400px\)/)
  assert.doesNotMatch(pushRules[0].body, /transition/i)
  assert.doesNotMatch(stripCssComments(css), /#workspace-tab-panel[^}]*transition\s*:[^}]*margin-right/i)

  const listRules = extractRuleBodies(css, /^\.ai-panel-list:not\(\[hidden\]\)$/)
  assert.ok(listRules.some((r) => /animation\s*:[^;]*\bui-panel-reveal-subtle\b/.test(r.body)))

  const cmdRules = extractRuleBodies(css, /^\.ai-panel-commands:not\(\[hidden\]\)$/)
  assert.ok(cmdRules.some((r) => /animation\s*:[^;]*\bui-popover-in-up\b/.test(r.body)))

  const reduced = extractMediaBlock(css, 'prefers-reduced-motion: reduce')
  const reducedPanels = extractRuleBodies(reduced, /\.ai-panel:not\(\[hidden\]\):not\(\.ai-panel--inline\)/)
  assert.ok(
    reducedPanels.some(
      (r) =>
        r.header.includes('.ai-panel-list:not([hidden])') &&
        r.header.includes('.ai-panel-commands:not([hidden])') &&
        /animation\s*:\s*ui-fade-reduced\s+110ms\s+ease-out\s*;/.test(r.body),
    ),
    'reduced-motion must degrade .ai-panel, .ai-panel-list, and .ai-panel-commands to ui-fade-reduced 110ms ease-out',
  )
  const reducedClosing = extractRuleBodies(reduced, /^\.ai-panel\.is-closing:not\(\.ai-panel--inline\)$/)
  assert.ok(
    reducedClosing.some((r) => /animation\s*:\s*ui-fade-out-reduced\s+110ms\s+ease-out\s+forwards\s*;/.test(r.body)),
    'reduced-motion must degrade .ai-panel.is-closing to 110ms opacity-only fade-out',
  )
})

test('panelState.js stays CSS-free and aiPanel.js routes visibility checks through visibility.isOpen()', () => {
  const stateSource = readFrontend('src/aiPanel/panelState.js')
  const panelSource = readFrontend('src/aiPanel/aiPanel.js')

  assert.doesNotMatch(stateSource, /import\s+['"].*\.css['"]/)
  assert.match(panelSource, /import\s*\{[^}]*\bcreatePanelVisibilityController\b[^}]*\}\s*from\s*['"]\.\/panelState\.js['"]/)

  const rawHiddenChecks = [...panelSource.matchAll(/!?\broot\.hidden\b(?!\s*=)/g)]
  assert.equal(rawHiddenChecks.length, 0, `expected zero raw root.hidden reads in aiPanel.js, found ${rawHiddenChecks.length}`)

  assert.match(panelSource, /if\s*\(on\)\s*\{\s*reopen\s*=\s*visibility\.isOpen\(\);\s*setOpen\(false,\s*\{\s*immediate:\s*true\s*\}\)\s*\}/)
  assert.match(panelSource, /toggle\(\)\s*\{\s*if\s*\(!suspended\)\s*setOpen\(!visibility\.isOpen\(\)\)\s*\}/)
})
