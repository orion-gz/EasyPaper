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

test('workspace-tabs.css defines 2px sliding accent bar, preserves active tab background, and animates sidebars', () => {
  const css = readFileSync(cssPath, 'utf8')

  // External indicator track keeps .workspace-tab-list containing only .workspace-tab elements
  assert.match(
    css,
    /\.workspace-tab-indicator-track\s*\{[\s\S]*position:\s*absolute;[\s\S]*inset:\s*0;[\s\S]*overflow:\s*hidden;[\s\S]*pointer-events:\s*none;[\s\S]*z-index:\s*2;/,
  )

  // Precision, Editorial, and unfocused split group sliding accent bar styles
  assert.match(
    css,
    /\.ui-sliding-tab\s*\{[\s\S]*height:\s*2px;[\s\S]*background:\s*var\(--control-accent\);/,
  )
  assert.match(css, /body\[data-ui-style="editorial"\]\s+\.ui-sliding-tab\s*\{[\s\S]*border-radius:\s*0 0 2px 2px;/)
  assert.match(
    css,
    /\.workspace-tab-groups\.is-split\s+\.workspace-tab-group:not\(\.focused\)\s+\.workspace-tab-indicator-track\s*\{[\s\S]*opacity:\s*0\.45;/,
  )
  assert.match(
    css,
    /\.workspace-tab-groups\.is-split\s+\.workspace-tab-group:not\(\.focused\)\s+\.ui-sliding-tab\s*\{[\s\S]*background:\s*var\(--border-strong\);/,
  )

  // Preserve .workspace-tab.active background-color (including themes.css --topbar-selected) with 180ms transition
  assert.match(
    css,
    /\.workspace-tab\s*\{[\s\S]*transition:\s*background-color 180ms ease,\s*border-color 180ms ease,\s*color 180ms ease,\s*box-shadow 180ms ease;/,
  )
  assert.match(css, /\.workspace-tab\.active\s*\{[^}]*background:\s*var\(--bg-surface\);/)
  assert.doesNotMatch(css, /\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.active/)
  assert.doesNotMatch(css, /\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.pane-active/)
  assert.doesNotMatch(css, /body\[data-theme-id\]\s+\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.active/)
  assert.doesNotMatch(css, /body\[data-theme-id\]\s+\.workspace-tab-list\.ui-sliding-host\s+\.workspace-tab\.pane-active/)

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

test('workspaceTabs.js mounts sliding indicators on sibling track, filters drop target tabs, skips FLIP on Alt+Arrow reorder, and triggers directional pane reveal', () => {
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

  // Indicator track is a sibling of list inside group (never appended into list)
  assert.match(source, /indicatorTrack\.className\s*=\s*'workspace-tab-indicator-track'/)
  assert.match(source, /group\.append\(list,\s*indicatorTrack,\s*actions\)/)
  assert.match(source, /indicatorHost:\s*group\.indicatorTrack/)
  assert.match(source, /variant:\s*'tab'/)
  assert.match(source, /activePredicate:.*active.*pane-active/)
  assert.match(source, /const\s+leftTabIndicator\s*=\s*bindSlidingIndicator\(leftGroup\.list,\s*createTabIndicatorOptions\(leftGroup\)\)/)
  assert.match(source, /const\s+rightTabIndicator\s*=\s*bindSlidingIndicator\(rightGroup\.list,\s*createTabIndicatorOptions\(rightGroup\)\)/)
  assert.match(source, /uiStyleObserver\.observe\(document\.body,\s*\{\s*attributes:\s*true,\s*attributeFilter:\s*\['data-ui-style'\]\s*\}\)/)

  // Defense-in-depth drop target filter ignores any non-tab element
  assert.match(source, /item\.matches\?\.\('\.workspace-tab'\)\s*&&\s*item\.dataset\.tabId\s*!==\s*dragId/)

  // FLIP tab rebuild restores scrollLeft inside each callback and can be skipped for Alt+Arrow reorder
  const renderBlock = source.slice(source.indexOf('function render()'), source.indexOf('function writeHistory('))
  assert.match(renderBlock, /const\s+skipFlip\s*=\s*suppressNextTabFlip/)
  assert.match(renderBlock, /skipFlip\s*\?\s*rebuildFn\(\)\s*:\s*flipChildrenMove\(list,\s*rebuildFn,\s*tabFlipOptions\)/)
  const rebuildCallbacks = [...renderBlock.matchAll(/runTabRebuild\((leftGroup|rightGroup)\.list,\s*\(\)\s*=>\s*\{([\s\S]*?)\}\)/g)]
  assert.equal(rebuildCallbacks.length, 3, 'expected left/right split and single-mode runTabRebuild callbacks')
  for (const [, groupName, body] of rebuildCallbacks) {
    const scrollVar = groupName === 'leftGroup' ? 'leftScroll' : 'rightScroll'
    assert.match(
      body,
      new RegExp(`replaceChildren\\(\\)[\\s\\S]*${groupName}\\.list\\.scrollLeft\\s*=\\s*${scrollVar}`),
      `expected ${groupName}.list scrollLeft to be restored inside runTabRebuild callback after replaceChildren()`,
    )
  }
  assert.match(renderBlock, /rightGroup\.list\.replaceChildren\(\)\s*if\s*\(rightGroup\.list\.scrollLeft\s*!==\s*rightScroll\)\s*rightGroup\.list\.scrollLeft\s*=\s*rightScroll/)
  assert.match(renderBlock, /leftTabIndicator\?\.sync\(enterNew\s*&&\s*!skipFlip\)/)
  assert.match(renderBlock, /rightTabIndicator\?\.sync\(enterNew\s*&&\s*!skipFlip\)/)

  // patchTabsInPlace refreshes localized aria-labels on both close and status elements
  const patchMatch = renderBlock.match(/const patchTabsInPlace\s*=\s*\([^)]*\)\s*=>\s*\{[\s\S]*?\n\s{4}\}/)
  assert.ok(patchMatch, 'expected patchTabsInPlace helper in render()')
  assert.match(
    patchMatch[0],
    /closeBtn\.setAttribute\('aria-label',\s*t\('navigation:tabs\.close',\s*\{\s*title:\s*title\(tab\)\s*\}\)\)/,
  )
  assert.match(
    patchMatch[0],
    /const statusEl = el\.querySelector\('\.workspace-tab-status'\)[\s\S]*if\s*\(statusEl\s*&&\s*tab\.status\)\s*\{[\s\S]*statusEl\.setAttribute\('aria-label',[\s\S]*navigation:tabs\.busy[\s\S]*navigation:tabs\.complete[\s\S]*navigation:tabs\.error/,
  )

  // Alt+Arrow keyboard reorder sets suppressNextTabFlip around store.reorderTabs
  assert.match(
    source,
    /if\s*\(event\.altKey\)\s*\{[\s\S]*?suppressNextTabFlip\s*=\s*true[\s\S]*?try\s*\{\s*store\.reorderTabs\([\s\S]*?\}\s*finally\s*\{\s*suppressNextTabFlip\s*=\s*false\s*\}/,
  )

  // Legacy duplicate drag-drop item.animate removed
  assert.doesNotMatch(source, /item\.animate\(\[\{\s*transform:\s*`translateX/)

  // Directional pane reveal wired in syncView() (works on sidebar openPage and single-pane close too)
  assert.match(source, /async function syncView[\s\S]*resolveTabSwitchDirection\(/)
  assert.match(source, /async function syncView[\s\S]*animateDirectionalReveal\(/)
  assert.match(source, /if\s*\(Boolean\(prevId\)\s*&&\s*prevId\s*!==\s*nextId\)/)
  assert.doesNotMatch(source, /prevVisible\.size\s*>\s*0[\s\S]{0,80}prevId\s*!==\s*nextId/)
})

test('workspaceTabs.js syncs splitMode on layout changes, renders Dock bound split pairs, and wires unified tab context menu', () => {
  const source = readFileSync(jsPath, 'utf8')
  assert.match(source, /easypaper:ui-layout-changed/)
  assert.match(source, /setSplitMode\(/)
  assert.match(source, /workspace-split-pair/)
  assert.match(source, /workspace-split-half/)
  assert.match(source, /openWorkspaceTabMenu\(/)
  assert.match(source, /buildTabContextMenuItems\(/)
  // Keyboard split-half reorder sync, keyboard closeSplitHalf hygiene, paired updateDropTarget guard, and Classic keepTabId unsplit.
  assert.match(source, /prevActivePairId\s*=\s*store\.activeSplitPairId/)
  assert.match(source, /closeSplitHalf\(store\.activeTabId\)/)
  assert.match(source, /closeSplitHalf\(item\.dataset\.tabId\)/)
  assert.match(source, /if\s*\(store\?\.splitMode\s*===\s*'pairs'\)\s*\{[\s\S]*?if\s*\(!event\)\s*return/)
  assert.match(source, /exitSplit\(splitSide,\s*targetDescriptor\.id\)/)

  // Deferred minor #2: endExternalDrag allows callers to suppress redundant synchronous render() before async drop actions.
  assert.match(source, /endExternalDrag:\s*\(\{\s*render:\s*shouldRender\s*=\s*true\s*\}\s*=\s*\{\}\)\s*=>/)

  // Deferred minor #4: hide() removes is-group-split alongside is-split.
  const hideMatch = source.match(/\bhide\(\)\s*\{[\s\S]*?\n    \},/)
  assert.ok(hideMatch && /shell\.classList\.remove\([^)]*'is-group-split'/.test(hideMatch[0]), 'hide() must remove is-group-split from shell')

  // Deferred minor #6: copy-title reports failure when clipboard copy fails instead of faking a success toast.
  const copyTitleMatch = source.match(/if\s*\(action\s*===\s*'copy-title'\)\s*\{[\s\S]*?\n        \}/)
  assert.ok(copyTitleMatch, 'expected copy-title action handler')
  assert.match(copyTitleMatch[0], /copyTextWithFeedback\(text\)/)
  assert.match(copyTitleMatch[0], /navigation:tabs\.titleCopied/)
  assert.match(copyTitleMatch[0], /navigation:tabs\.titleCopyFailed/)
})
