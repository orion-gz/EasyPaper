import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { resolveTabSwitchDirection } from '../src/workspaceTabsStore.js'

const cssPath = resolve(import.meta.dirname, '../src/styles/workspace-tabs.css')
const jsPath = resolve(import.meta.dirname, '../src/workspaceTabs.js')
const storePath = resolve(import.meta.dirname, '../src/workspaceTabsStore.js')

test('resolveTabSwitchDirection resolves forward, backward, close, and neutral switches', () => {
  const order = ['page:dashboard', 'document:a', 'document:b', 'page:library']

  // Moving to higher/lower index
  assert.equal(resolveTabSwitchDirection(order, order, 'page:dashboard', 'document:b'), 1)
  assert.equal(resolveTabSwitchDirection(order, order, 'document:a', 'document:b'), 1)
  assert.equal(resolveTabSwitchDirection(order, order, 'page:library', 'document:a'), -1)
  assert.equal(resolveTabSwitchDirection(order, order, 'document:b', 'page:dashboard'), -1)

  // Same tab or missing IDs (initial mount / empty)
  assert.equal(resolveTabSwitchDirection(order, order, 'document:a', 'document:a'), 0)
  assert.equal(resolveTabSwitchDirection(order, order, null, 'document:a'), 0)
  assert.equal(resolveTabSwitchDirection(order, order, undefined, 'document:a'), 0)
  assert.equal(resolveTabSwitchDirection(order, order, 'document:a', null), 0)

  // Newly opened tab not present in prevOrder
  assert.equal(
    resolveTabSwitchDirection(order, [...order, 'document:c'], 'document:b', 'document:c'),
    0,
  )

  // Previous tab not present in prevOrder
  assert.equal(
    resolveTabSwitchDirection(['page:dashboard'], order, 'document:x', 'page:dashboard'),
    0,
  )

  // Closing an active tab reveals neighbor using prevOrder indices
  assert.equal(
    resolveTabSwitchDirection(order, ['page:dashboard', 'document:a', 'page:library'], 'document:b', 'document:a'),
    -1,
  )
  assert.equal(
    resolveTabSwitchDirection(order, ['page:dashboard', 'document:b', 'page:library'], 'document:a', 'document:b'),
    1,
  )

  // Guard against non-array prevOrder
  assert.equal(resolveTabSwitchDirection(null, order, 'document:a', 'document:b'), 0)
})

test('workspace-tabs.css defines sliding tab indicator variants, suppresses static active chrome, and animates sidebars', () => {
  const css = readFileSync(cssPath, 'utf8')

  // Precision, custom theme, unfocused split group, and Editorial sliding tab styles
  assert.match(css, /\.ui-sliding-tab\s*\{[\s\S]*border-radius:\s*var\(--radius-md\)/)
  assert.match(css, /\.ui-sliding-tab\s*\{[\s\S]*background:\s*var\(--bg-surface\)/)
  assert.match(css, /body\[data-theme-id\]\s+\.ui-sliding-tab\s*\{[\s\S]*var\(--topbar-selected/)
  assert.match(
    css,
    /\.workspace-tab-groups\.is-split\s+\.workspace-tab-group:not\(\.focused\)\s+\.ui-sliding-tab\s*\{/,
  )
  assert.match(css, /body\[data-ui-style="editorial"\]\s+\.ui-sliding-tab\s*\{/)
  assert.match(css, /body\[data-ui-style="editorial"\]\s+\.ui-sliding-tab::before\s*\{/)

  // Suppress static active & pane-active backgrounds (including body[data-theme-id] specificity)
  assert.match(css, /\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.active/)
  assert.match(css, /\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.pane-active/)
  assert.match(
    css,
    /body\[data-theme-id\]\s+\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.active/,
  )
  assert.match(
    css,
    /body\[data-theme-id\]\s+\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.pane-active/,
  )
  assert.match(
    css,
    /body\[data-ui-style="editorial"\]\s+\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.active:not\(\.drop-before\):not\(\.drop-after\)::before\s*\{\s*content:\s*none;/,
  )

  // Document runtime sidebar entrance animations
  assert.match(
    css,
    /\.document-workspace-runtime\s+#outline-sidebar:not\(\.hidden\)\s*\{[\s\S]*animation:\s*ui-slide-in-left\b/,
  )
  assert.match(
    css,
    /\.document-workspace-runtime\s+#chat-sidebar:not\(\.hidden\)\s*\{[\s\S]*animation:\s*ui-slide-in-right\b/,
  )

  // Reduced-motion opacity-only fallback for both sidebars
  assert.match(
    css,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*\.document-workspace-runtime\s+#outline-sidebar:not\(\.hidden\)[\s\S]*\.document-workspace-runtime\s+#chat-sidebar:not\(\.hidden\)[\s\S]*ui-fade-reduced\s+110ms\s+ease-out/,
  )
})

test('workspaceTabs.js binds sliding indicators, uses flipChildrenMove in render, removes duplicate drop FLIP, and triggers directional pane reveal', () => {
  const source = readFileSync(jsPath, 'utf8')
  const storeSource = readFileSync(storePath, 'utf8')

  // Store stays free of CSS imports so Node --test can import resolveTabSwitchDirection directly
  assert.doesNotMatch(storeSource, /import\s+['"].*\.css['"]/)
  assert.match(source, /resolveTabSwitchDirection[\s\S]*from\s+['"]\.\/workspaceTabsStore\.js['"]/)
  const interactiveImport = source.match(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/interactiveUi\.js['"]/)
  assert.ok(interactiveImport, 'expected interactiveUi.js import')
  assert.match(interactiveImport[1], /\bbindSlidingIndicator\b/)
  assert.match(interactiveImport[1], /\banimateDirectionalReveal\b/)
  assert.match(interactiveImport[1], /\bflipChildrenMove\b/)

  // Sliding indicators bound for leftGroup.list and rightGroup.list with variant: 'tab'
  assert.match(source, /variant:\s*'tab'/)
  assert.match(source, /activePredicate:.*active.*pane-active/)
  assert.match(source, /const\s+leftTabIndicator\s*=\s*bindSlidingIndicator\(leftGroup\.list,\s*tabIndicatorOptions\)/)
  assert.match(source, /const\s+rightTabIndicator\s*=\s*bindSlidingIndicator\(rightGroup\.list,\s*tabIndicatorOptions\)/)

  // FLIP tab rebuild restores scrollLeft inside each callback before measuring Last rects
  assert.match(source, /function render\(\)[\s\S]*flipChildrenMove\(leftGroup\.list,/)
  assert.match(source, /function render\(\)[\s\S]*flipChildrenMove\(rightGroup\.list,/)
  const renderBlock = source.slice(source.indexOf('function render()'), source.indexOf('function writeHistory('))
  const flipCallbacks = [...renderBlock.matchAll(/flipChildrenMove\((leftGroup|rightGroup)\.list,\s*\(\)\s*=>\s*\{([\s\S]*?)\},\s*tabFlipOptions\)/g)]
  assert.equal(flipCallbacks.length, 3, 'expected left/right split and single-mode flipChildrenMove callbacks')
  for (const [, groupName, body] of flipCallbacks) {
    const scrollVar = groupName === 'leftGroup' ? 'leftScroll' : 'rightScroll'
    assert.match(
      body,
      new RegExp(`replaceChildren\\(\\)[\\s\\S]*${groupName}\\.list\\.scrollLeft\\s*=\\s*${scrollVar}`),
      `expected ${groupName}.list scrollLeft to be restored inside flipChildrenMove callback after replaceChildren()`,
    )
  }
  assert.match(renderBlock, /rightGroup\.list\.replaceChildren\(\)\s*if\s*\(rightGroup\.list\.scrollLeft\s*!==\s*rightScroll\)\s*rightGroup\.list\.scrollLeft\s*=\s*rightScroll/)
  assert.match(source, /function render\(\)[\s\S]*leftTabIndicator\?\.sync\(/)
  assert.match(source, /function render\(\)[\s\S]*rightTabIndicator\?\.sync\(/)

  // Legacy duplicate drag-drop item.animate removed
  assert.doesNotMatch(source, /item\.animate\(\[\{\s*transform:\s*`translateX/)

  // Directional pane reveal wired in syncView() (works on single-pane close too)
  assert.match(source, /async function syncView[\s\S]*resolveTabSwitchDirection\(/)
  assert.match(source, /async function syncView[\s\S]*animateDirectionalReveal\(/)
  assert.match(source, /Boolean\(prevId\)\s*&&\s*prevId\s*!==\s*nextId\s*&&\s*!refreshPageIds\?\.has\(nextId\)/)
  assert.doesNotMatch(source, /prevVisible\.size\s*>\s*0[\s\S]{0,80}prevId\s*!==\s*nextId/)
})
