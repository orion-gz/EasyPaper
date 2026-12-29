import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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

function extractKeyframes(css) {
  const clean = stripCssComments(css)
  const frames = new Map()
  const re = /@keyframes\s+([\w-]+)\s*\{/g
  let match
  while ((match = re.exec(clean)) !== null) {
    const open = match.index + match[0].length - 1
    const { body } = extractBalancedBlock(clean, open)
    frames.set(match[1], body)
    re.lastIndex = open + body.length + 2
  }
  return frames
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

function parseKeyframeStops(frameBody) {
  const stops = []
  let i = 0
  while (i < frameBody.length) {
    const open = frameBody.indexOf('{', i)
    if (open === -1) break
    const label = frameBody.slice(i, open).trim()
    const { body, endIndex } = extractBalancedBlock(frameBody, open)
    stops.push({ label, body: body.trim() })
    i = endIndex + 1
  }
  return stops
}

const REQUIRED_KEYFRAMES = [
  'ui-panel-reveal',
  'ui-panel-reveal-subtle',
  'ui-popover-in',
  'ui-popover-in-up',
  'ui-dialog-in',
  'ui-backdrop-in',
  'ui-slide-in-right',
  'ui-slide-out-right',
  'ui-slide-in-left',
  'ui-pop-spring',
  'ui-tab-enter',
]

test('main.js imports motion.css immediately after components.css', () => {
  const mainJs = readFrontend('src/main.js')
  assert.match(
    mainJs,
    /import\s+['"]\.\/styles\/components\.css['"]\s*\r?\nimport\s+['"]\.\/styles\/motion\.css['"]/,
    'main.js must import ./styles/motion.css on the line immediately after ./styles/components.css',
  )
})

test('ui-archetypes.css defines motion tokens, removes permanent will-change, and delegates tactile press', () => {
  const css = readFrontend('src/styles/ui-archetypes.css')
  const [rootRule] = extractRuleBodies(css, /^:root$/)
  assert.ok(rootRule, ':root rule must exist in ui-archetypes.css')

  for (const token of [
    '--ease-out-expo',
    '--ease-out-smooth',
    '--ease-out-spring',
    '--ease-in-quick',
    '--dur-press: 80ms',
    '--dur-fast: 140ms',
    '--dur-normal: 220ms',
    '--dur-smooth: 260ms',
    '--dur-layout: 280ms',
  ]) {
    assert.ok(rootRule.body.includes(token), `expected ${token} in ui-archetypes.css :root`)
  }

  const indicatorRules = extractRuleBodies(css, /^\.ui-sliding-indicator$/)
  assert.ok(indicatorRules.length > 0, '.ui-sliding-indicator rule must exist')
  for (const rule of indicatorRules) {
    assert.doesNotMatch(
      rule.body,
      /will-change\s*:\s*transform\s*,\s*width\s*,\s*height/,
      '.ui-sliding-indicator must not declare permanent will-change: transform, width, height',
    )
  }

  assert.doesNotMatch(
    stripCssComments(css),
    /\.doc-restore-btn[\s\S]{0,80}:active:not\(:disabled\)/,
    'narrow tactile press block should be removed from ui-archetypes.css (owned by motion.css)',
  )
})

test('components.css allows .icon-btn:active scale while keeping .icon-btn:hover transform: none', () => {
  const css = readFrontend('src/styles/components.css')
  const activeRules = extractRuleBodies(css, /\.icon-btn:active\b/)
  for (const rule of activeRules) {
    assert.doesNotMatch(rule.body, /transform\s*:\s*none/, '.icon-btn:active must not suppress transform with none')
  }

  const hoverRules = extractRuleBodies(css, /\.icon-btn:hover\b/)
  assert.ok(
    hoverRules.some((rule) => /transform\s*:\s*none\s*;/.test(rule.body)),
    '.icon-btn:hover must retain transform: none;',
  )
})

test('motion.css defines all 11 required compositor-only keyframes ending with transform: none or opacity 0/1', () => {
  assert.ok(existsSync(resolve(FRONTEND_DIR, 'src/styles/motion.css')), 'frontend/src/styles/motion.css must exist')
  const css = readFrontend('src/styles/motion.css')
  const frames = extractKeyframes(css)

  for (const name of REQUIRED_KEYFRAMES) {
    assert.ok(frames.has(name), `missing @keyframes ${name}`)
  }
  assert.ok(frames.has('ui-drawer-in-right'), 'missing @keyframes ui-drawer-in-right')
  assert.ok(frames.has('ui-fade-reduced'), 'missing @keyframes ui-fade-reduced')
  assert.ok(frames.has('ui-fade-reduced-surface'), 'missing @keyframes ui-fade-reduced-surface')
  assert.ok(frames.has('ui-fade-out-reduced'), 'missing @keyframes ui-fade-out-reduced')

  const forbiddenPropRe = /^(width|height|max-width|max-height|min-width|min-height|margin|margin-\w+|padding|padding-\w+|top|left|right|bottom|inset|flex|gap)$/i
  const allowedPropRe = /^(opacity|transform)$/i

  for (const [name, body] of frames.entries()) {
    const stops = parseKeyframeStops(body)
    assert.ok(stops.length >= 2, `@keyframes ${name} must define at least 2 stops`)

    for (const stop of stops) {
      const decls = stop.body.split(';').map((d) => d.trim()).filter(Boolean)
      for (const decl of decls) {
        const colon = decl.indexOf(':')
        assert.ok(colon > 0, `invalid declaration "${decl}" in @keyframes ${name}`)
        const prop = decl.slice(0, colon).trim()
        assert.ok(!forbiddenPropRe.test(prop), `forbidden layout property "${prop}" in @keyframes ${name}`)
        assert.ok(allowedPropRe.test(prop), `only opacity/transform allowed in @keyframes ${name}, found "${prop}"`)
      }
    }

    const finalStop = stops.find((stop) => /(^|,)\s*(to|100%)\s*(,|$)/.test(stop.label))
    assert.ok(finalStop, `@keyframes ${name} must have a "to" or "100%" final stop`)
    const hasTransformNone = /transform\s*:\s*none\b/.test(finalStop.body)
    const hasOpacityEnd = /opacity\s*:\s*(0|1)\b/.test(finalStop.body)
    assert.ok(
      hasTransformNone || hasOpacityEnd,
      `@keyframes ${name} final stop must end with transform: none or opacity: 0/1 (got: ${finalStop.body})`,
    )
    if (name !== 'ui-slide-out-right' && /\btransform\s*:/.test(finalStop.body)) {
      assert.ok(
        hasTransformNone,
        `entry @keyframes ${name} must settle at transform: none (got: ${finalStop.body})`,
      )
    }
  }

  // Spec 6.1 alignment for docked AI panel slide and spring pop
  const slideOutStops = parseKeyframeStops(frames.get('ui-slide-out-right'))
  const slideOutEnd = slideOutStops.find((s) => s.label === 'to' || s.label === '100%')
  assert.match(
    slideOutEnd.body,
    /opacity\s*:\s*0\b/,
    'ui-slide-out-right must end at opacity: 0',
  )
  assert.match(
    slideOutEnd.body,
    /transform\s*:\s*translate3d\(100%,\s*0,\s*0\)/,
    'ui-slide-out-right must end at transform: translate3d(100%, 0, 0)',
  )

  const slideInStops = parseKeyframeStops(frames.get('ui-slide-in-right'))
  const slideInStart = slideInStops.find((s) => s.label === 'from' || s.label === '0%')
  assert.match(
    slideInStart.body,
    /transform\s*:\s*translate3d\(24px,\s*0,\s*0\)/,
    'ui-slide-in-right must start from transform: translate3d(24px, 0, 0)',
  )

  const popStops = parseKeyframeStops(frames.get('ui-pop-spring'))
  assert.deepEqual(
    popStops.map((s) => [s.label, s.body.replace(/\s+/g, ' ').trim()]),
    [
      ['0%', 'transform: scale(1);'],
      ['35%', 'transform: scale(0.8);'],
      ['70%', 'transform: scale(1.18);'],
      ['100%', 'transform: none;'],
    ],
    'ui-pop-spring must match Spec 6.1 keyframes',
  )
})

test('motion.css defines tactile press, internal tab reveals, popover reveals, modal/toast curves', () => {
  const css = stripCssComments(readFrontend('src/styles/motion.css'))

  for (const selector of [
    '.btn',
    '.ai-action-btn',
    '.icon-btn',
    '.sidebar-nav-item',
    '.workspace-tab [role="tab"]',
    '.lib-status-tab',
    '.rh-tab-btn',
    '.lib-detail-more-item',
  ]) {
    assert.ok(css.includes(selector), `missing tactile press selector: ${selector}`)
  }
  assert.match(css, /scale\(0\.96\)/)
  assert.match(css, /scale\(0\.90\)/)
  assert.match(css, /scale\(0\.97\)/)
  assert.match(css, /scale\(0\.985\)/)
  assert.match(css, /var\(--ease-out-spring\)/)
  assert.match(css, /var\(--dur-press\)/)

  // Preserve filter hover transitions on primary CTAs (.file-btn, .lib-detail-open-btn, etc.)
  const baseTactileRules = extractRuleBodies(css, /^:is\([\s\S]*\.file-btn[\s\S]*\.lib-detail-open-btn[\s\S]*\)$/)
  assert.ok(
    baseTactileRules.some((rule) => /transition-property\s*:[^;]*\bfilter\b/.test(rule.body)),
    'tactile press base transition-property must preserve filter transitions for .file-btn / .lib-detail-open-btn',
  )

  for (const selector of [
    '.tab-pane.active',
    '.lib-detail-panel-section:not(.hidden)',
    '.document-workspace-runtime #outline-content:not([hidden])',
    '.document-thumbnails:not([hidden])',
    '#related-references-panel:not([hidden])',
  ]) {
    assert.ok(css.includes(selector), `missing internal reveal selector: ${selector}`)
  }
  assert.match(css, /ui-panel-reveal-subtle\s+var\(--dur-normal\)\s+var\(--ease-out-expo\)/)

  for (const selector of [
    '.lib-detail-more-menu:not(.hidden)',
    '.provider-picker.open .provider-picker-panel',
    '.library-context-menu:not(.hidden)',
    '.document-search:not([hidden])',
    '.rg-settings-popover:not(.hidden)',
    '.rg-search-dropdown:not(.hidden)',
    '.p2c-paper-dropdown:not(.hidden)',
    '.wb-board-dropdown:not(.hidden)',
    '.wb-views-popover:not(.hidden)',
    '.custom-select-picker.open-upward.open .provider-picker-panel',
    '.chat-input-footer .provider-picker.open .provider-picker-panel',
    '#reader-return:not([hidden])',
    '#reader-resume-notice:not([hidden])',
  ]) {
    assert.ok(css.includes(selector), `missing popover/menu reveal selector: ${selector}`)
  }
  assert.match(css, /ui-popover-in\s+190ms\s+var\(--ease-out-expo\)/)
  assert.match(css, /ui-popover-in-up\s+190ms\s+var\(--ease-out-expo\)/)

  // .wb-views-popover opens upward (bottom: calc(100% + 8px)), so it must use ui-popover-in-up
  const wbViewsRules = extractRuleBodies(css, /\.wb-views-popover:not\(\.hidden\)/)
  assert.ok(
    wbViewsRules.some((rule) => /animation\s*:\s*ui-popover-in-up\b/.test(rule.body)),
    '.wb-views-popover:not(.hidden) must animate upward with ui-popover-in-up',
  )
  assert.ok(
    !wbViewsRules.some((rule) => /animation\s*:\s*ui-popover-in\s/.test(rule.body)),
    '.wb-views-popover:not(.hidden) must not use downward ui-popover-in',
  )

  // Preserve fixed floating picker measurement (no scale transform before getBoundingClientRect)
  const fixedPickerRules = extractRuleBodies(css, /\.provider-picker\.open\s+\.provider-picker-panel\.is-fixed-floating\b/)
  assert.ok(
    fixedPickerRules.some((rule) => /animation\s*:\s*none\b/.test(rule.body)),
    '.provider-picker.open .provider-picker-panel.is-fixed-floating must keep animation: none',
  )

  // Open modals settle at transform: none so they do not keep a lingering containing block
  const modalVisibleRules = extractRuleBodies(css, /\.modal-overlay\.is-visible\s+\.modal-content\b/)
  assert.ok(
    modalVisibleRules.some((rule) => /transform\s*:\s*none\s*;/.test(rule.body)),
    '.modal-overlay.is-visible .modal-content must settle at transform: none;',
  )
  const primerVisibleRules = extractRuleBodies(css, /\.modal-overlay\.is-visible\s+\.primer-content\b/)
  assert.ok(
    primerVisibleRules.some((rule) => /transform\s*:\s*none\s*;/.test(rule.body)),
    '.modal-overlay.is-visible .primer-content must settle at transform: none;',
  )

  // Toast keeps horizontal centering translateX(-50%) and avoids intercepting clicks when hidden
  const toastRules = extractRuleBodies(css, /^\.toast$/)
  assert.ok(
    toastRules.some((rule) => /translateX\(-50%\)\s+translateY\(16px\)\s+scale\(0\.96\)/.test(rule.body)),
    '.toast hidden transform must preserve translateX(-50%)',
  )
  assert.ok(
    toastRules.some((rule) => /pointer-events\s*:\s*none\s*;/.test(rule.body)),
    '.toast hidden state must set pointer-events: none;',
  )
  const toastShowRules = extractRuleBodies(css, /^\.toast\.show$/)
  assert.ok(
    toastShowRules.some((rule) => /translateX\(-50%\)\s+translateY\(0\)\s+scale\(1\)/.test(rule.body)),
    '.toast.show transform must preserve translateX(-50%)',
  )
  assert.ok(
    toastShowRules.some((rule) => /pointer-events\s*:\s*auto\s*;/.test(rule.body)),
    '.toast.show must restore pointer-events: auto;',
  )
})

test('motion.css reduced-motion block neutralizes spatial motion, active scale, and command dialog', () => {
  const css = readFrontend('src/styles/motion.css')
  const reduced = extractMediaBlock(css, 'prefers-reduced-motion: reduce')
  assert.ok(reduced.length > 0, 'motion.css must contain @media (prefers-reduced-motion: reduce)')
  assert.match(reduced, /ui-fade-reduced\s+110ms\s+ease-out/, 'reduced motion must replace spatial animations with ui-fade-reduced 110ms ease-out')
  assert.match(reduced, /:active[\s\S]*?transform\s*:\s*none/, 'reduced motion must reset :active transform to none')
  assert.ok(
    reduced.includes('#reader-command-dialog[open]'),
    'reduced motion block must include #reader-command-dialog[open]',
  )
  assert.ok(
    reduced.includes('#reader-command-dialog[open]::backdrop'),
    'reduced motion block must include #reader-command-dialog[open]::backdrop',
  )
  assert.match(reduced, /110ms\s+ease/, 'reduced motion must keep opacity transitions snappy at 110ms ease')

  // Tactile-press selectors under reduced motion must drop transform and --ease-out-spring
  const reducedTactileRules = extractRuleBodies(
    reduced,
    /^:is\([\s\S]*\.btn[\s\S]*\.workspace-tab \[role="tab"\][\s\S]*\)$/,
  ).filter((rule) => !rule.header.includes(':active:not(:disabled)'))
  assert.ok(
    reducedTactileRules.length > 0,
    'reduced motion block must reset transitions on the tactile-press :is(...) list',
  )
  for (const rule of reducedTactileRules) {
    assert.match(rule.body, /transition-property\s*:/, 'reduced motion tactile rule must reset transition-property')
    const propMatch = rule.body.match(/transition-property\s*:\s*([^;]+);/)
    assert.ok(propMatch, 'reduced motion tactile rule must declare transition-property')
    assert.doesNotMatch(propMatch[1], /\btransform\b/, 'reduced motion tactile transition-property must drop transform')
    assert.match(propMatch[1], /\bfilter\b/, 'reduced motion tactile transition-property must keep filter')
    assert.match(rule.body, /transition-duration\s*:\s*110ms\s*;/, 'reduced motion tactile rule must use 110ms duration')
    assert.match(rule.body, /transition-timing-function\s*:\s*ease\s*;/, 'reduced motion tactile rule must use ease timing')
    assert.doesNotMatch(rule.body, /--ease-out-spring/, 'reduced motion tactile rule must not use --ease-out-spring')
  }

  const reducedTactileActiveRules = extractRuleBodies(reduced, /^:is\([\s\S]*\.btn[\s\S]*\.workspace-tab \[role="tab"\][\s\S]*\):active:not\(:disabled\)$/)
  assert.ok(
    reducedTactileActiveRules.some((rule) => /transition-duration\s*:\s*110ms\s*;/.test(rule.body) && /transition-timing-function\s*:\s*ease\s*;/.test(rule.body)),
    'reduced motion tactile :active rule must override --dur-press / --ease-in-quick with 110ms ease',
  )
})

test('reader-comfort.css animates #reader-command-dialog[open] and backdrop with ui-dialog-in / ui-backdrop-in', () => {
  const css = readFrontend('src/styles/reader-comfort.css')
  const dialogRules = extractRuleBodies(css, /^#reader-command-dialog\[open\]$/)
  assert.ok(
    dialogRules.some((rule) => /animation\s*:[^;]*\bui-dialog-in\b/.test(rule.body)),
    '#reader-command-dialog[open] must animate with ui-dialog-in',
  )

  const backdropRules = extractRuleBodies(css, /^#reader-command-dialog\[open\]::backdrop$/)
  assert.ok(
    backdropRules.some((rule) => /animation\s*:[^;]*\bui-backdrop-in\b/.test(rule.body)),
    '#reader-command-dialog[open]::backdrop must animate with ui-backdrop-in',
  )

  const itemRules = extractRuleBodies(css, /\.reader-command-item\b/)
  assert.ok(
    itemRules.some((rule) => /transition\s*:/.test(rule.body)),
    '.reader-command-item must declare a background-color / color transition',
  )
})

test('shell.css defines sidebar sliding pill, theme override, expo transition, scoped page reveal, and reduced motion', () => {
  const css = readFrontend('src/styles/shell.css')
  const [rootRule] = extractRuleBodies(css, /^:root$/)
  assert.ok(rootRule, ':root rule must exist in shell.css')
  assert.match(
    rootRule.body,
    /--sidebar-transition\s*:\s*width\s+260ms\s+var\(--ease-out-expo,\s*cubic-bezier\(0\.16,\s*1,\s*0\.3,\s*1\)\)/,
    'shell.css :root must set --sidebar-transition to width 260ms var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1))',
  )

  const slidingSidebarRules = extractRuleBodies(css, /^\.ui-sliding-sidebar$/)
  assert.ok(slidingSidebarRules.length > 0, '.ui-sliding-sidebar rule must exist in shell.css')
  assert.match(slidingSidebarRules[0].body, /border-radius\s*:\s*var\(--radius-md\)/)
  assert.match(slidingSidebarRules[0].body, /background\s*:\s*var\(--bg-elevated\)/)
  assert.match(slidingSidebarRules[0].body, /border\s*:\s*1px\s+solid\s+var\(--border-strong\)/)
  assert.match(slidingSidebarRules[0].body, /box-shadow\s*:\s*var\(--surface-hairline\)/)

  const themedSlidingRules = extractRuleBodies(css, /^body\[data-theme-id\]\s+\.ui-sliding-sidebar$/)
  assert.ok(themedSlidingRules.length > 0, 'body[data-theme-id] .ui-sliding-sidebar rule must exist in shell.css')
  assert.match(
    themedSlidingRules[0].body,
    /background\s*:\s*var\(--sidebar-selected,\s*var\(--bg-elevated\)\)/,
    'custom theme sliding sidebar pill must use var(--sidebar-selected, var(--bg-elevated))',
  )

  const activeResetRules = extractRuleBodies(
    css,
    /\.app-sidebar-nav\.ui-sliding-host\s+\.sidebar-nav-item\.active/,
  )
  assert.ok(
    activeResetRules.some(
      (rule) =>
        rule.header.includes('.app-sidebar-nav.ui-sliding-host .sidebar-nav-item.active') &&
        rule.header.includes('body[data-theme-id] .app-sidebar-nav.ui-sliding-host .sidebar-nav-item.active') &&
        /background\s*:\s*transparent\s*;/.test(rule.body) &&
        /border-color\s*:\s*transparent\s*;/.test(rule.body) &&
        /box-shadow\s*:\s*none\s*;/.test(rule.body) &&
        !/(^|[;\s])color\s*:/.test(rule.body),
    ),
    'shell.css must suppress static active background/border/shadow for both default and body[data-theme-id] without overriding color',
  )

  const pageRevealRules = extractRuleBodies(css, /^body:not\(\.has-tab-workspace\)\s+\.workspace-page\.active$/)
  assert.ok(
    pageRevealRules.some((rule) =>
      /animation\s*:\s*ui-panel-reveal\s+var\(--dur-normal,\s*220ms\)\s+var\(--ease-out-expo,\s*cubic-bezier\(0\.16,\s*1,\s*0\.3,\s*1\)\)/.test(
        rule.body,
      ),
    ),
    'shell.css must scope .workspace-page.active reveal animation to body:not(.has-tab-workspace)',
  )

  const reduced = extractMediaBlock(css, 'prefers-reduced-motion: reduce')
  assert.ok(reduced.length > 0, 'shell.css must contain @media (prefers-reduced-motion: reduce)')
  const reducedSidebarRules = extractRuleBodies(reduced, /^\.app-sidebar$/)
  assert.ok(
    reducedSidebarRules.some((rule) => /transition\s*:\s*none\s*;/.test(rule.body)),
    'shell.css reduced-motion must disable .app-sidebar width transition',
  )
  const reducedNavRules = extractRuleBodies(reduced, /\.sidebar-nav-icon/)
  assert.ok(
    reducedNavRules.some((rule) => /transition-duration\s*:\s*110ms\s*;/.test(rule.body)),
    'shell.css reduced-motion must shorten .sidebar-nav-icon transition-duration to 110ms',
  )
  const reducedPageRules = extractRuleBodies(reduced, /^body:not\(\.has-tab-workspace\)\s+\.workspace-page\.active$/)
  assert.ok(
    reducedPageRules.some((rule) => /animation\s*:\s*ui-fade-reduced-surface\s+110ms\s+ease-out\s*;/.test(rule.body)),
    'shell.css reduced-motion must degrade body:not(.has-tab-workspace) .workspace-page.active to ui-fade-reduced-surface 110ms ease-out',
  )
})

test('shell.css leaves .sidebar-tooltip untouched', () => {
  const css = readFrontend('src/styles/shell.css')
  const [tooltipRule] = extractRuleBodies(css, /^\.sidebar-tooltip$/)
  assert.ok(tooltipRule, '.sidebar-tooltip rule must exist in shell.css')
  assert.match(tooltipRule.body, /position\s*:\s*absolute\s*;/)
  assert.match(tooltipRule.body, /left\s*:\s*calc\(100%\s*\+\s*10px\)\s*;/)
})

test('main.js binds sidebar sliding indicator and triggers pulseIconPop on favorite activation', () => {
  const mainJs = readFrontend('src/main.js')
  assert.match(
    mainJs,
    /import\s*\{[^}]*\bpulseIconPop\b[^}]*\}\s*from\s*['"]\.\/interactiveUi\.js['"]/,
    'main.js must import pulseIconPop from ./interactiveUi.js',
  )
  assert.match(
    mainJs,
    /bindSlidingIndicator\(\s*sidebarNav\s*,\s*\{\s*itemSelector\s*:\s*['"]\.sidebar-nav-item['"]\s*,\s*variant\s*:\s*['"]sidebar['"]\s*\}\s*\)/,
    'main.js must bind bindSlidingIndicator on sidebarNav with variant: "sidebar"',
  )
  assert.match(
    mainJs,
    /if\s*\(\s*nowFav\s*\)\s*pulseIconPop\(\s*favBtn\.querySelector\(['"]svg['"]\)\s*\|\|\s*favBtn\s*\)/,
    'main.js must trigger pulseIconPop on .doc-card-fav-btn favorite activation',
  )
  assert.match(
    mainJs,
    /if\s*\(\s*nowFav\s*\)\s*pulseIconPop\(\s*\$\(['"]lib-detail-fav-btn['"]\)\?\.querySelector\(['"]svg['"]\)\s*\|\|\s*\$\(['"]lib-detail-fav-btn['"]\)\s*\)/,
    'main.js must trigger pulseIconPop on #lib-detail-fav-btn favorite activation',
  )
})
