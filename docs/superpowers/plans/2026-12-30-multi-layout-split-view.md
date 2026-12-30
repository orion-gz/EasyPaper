# Multi-Layout Split View (Floating Dock, Arc Rail, Classic) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable Arc-browser-style independent split view pairs (Mode A) with drag-and-drop and a unified right-click context menu (including Unsplit) across Floating Dock, Arc Spatial Rail (expanded and collapsed), and Classic layouts.

**Architecture:** Extend `workspaceTabsStore.js` with `splitMode: 'groups' | 'pairs'`, persistent `splitPairs`, and automatic layout-switch handoff while keeping Classic's 2-group split untouched. Extract pure drop-zone/visual-order helpers (`workspaceSplitDrop.js`) and a zoom-calibrated singleton context menu (`workspaceTabMenu.js`), then wire them through `workspaceTabs.js`, `workspaceLayoutChrome.js`, and layout-scoped CSS.

**Tech Stack:** Vanilla ES Modules JavaScript, CSS custom properties, Node native test runner (`node --test`), Vite 8, Playwright E2E, i18next (`validate-locales.mjs`).

**Spec:** [2026-12-30-multi-layout-split-view-design.md](file:///home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/docs/superpowers/specs/2026-12-30-multi-layout-split-view-design.md)

## Global Constraints

- Work exclusively in git worktree `/home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view` on branch `feature/multi-layout-split-view`.
- Preserve 100% compatibility with existing Classic 2-group split behavior and tests (`workspaceTabsStore.test.js`, `workspaceTabsMotion.test.js`, `layoutAnimations.test.js`, `workspace-split-view.spec.js`).
- Never reload document iframes when creating, switching, swapping, or unsplitting views.
- Enforce DOM single-ownership: a tab ID may appear in at most one pair in `splitPairs`, and in `'pairs'` mode `activeTabId` may never be solo while also belonging to a pair.
- Keep `workspaceTabsMotion.test.js` contracts intact (`.workspace-tab-indicator-track`, 3 Classic `runTabRebuild` callbacks, `.workspace-tab` transitions) and `layoutAnimations.test.js` contracts intact (`bindSlidingIndicator(arcOpenDocsList, { itemSelector: '.arc-doc-tab', ... indicatorClass: 'ui-sliding-arc-doc' })`, zero `display: none` on sliding indicators outside `.dock-has-doc-tabs`).
- Every added locale key must exist in all 4 locales (`ko`, `en`, `ja`, `zh-Hans`), have a description in `frontend/src/locales/developer-context.json`, be literally referenced via `t('navigation:...')`, and pass `npm run validate:i18n` with zero hardcoded Korean UI literals.
- Follow `DESIGN.md` ("The Quiet Study Desk"): quiet architectural neutrals, monochrome ink active states, no purple glassmorphism, no AI sparkle icons (use `assistant`), no bounce easing, full `prefers-reduced-motion` support.
- Context menu positioning must use the two-point `0px`/`100px` `getBoundingClientRect()` calibration for `document.documentElement.style.zoom`.

## Review Focus

1. **Iframe drag safety & Studio popover drag survival**: Starting a drag from Dock buttons, Studio popover items, or Arc sidebar items while a PDF iframe is mounted must arm `is-tab-pointer-down`, defer hiding `.dock-studio-menu` via `requestAnimationFrame` (never synchronously inside `dragstart`), and clean up on `Escape`/cancel. *(Pinned in Task 4 & Task 5)*
2. **Classic exit-split → Dock/Arc round-trip invariant**: Creating `(A | B)` in Dock, switching to Classic, calling `closeSplit`, and switching back to Dock must dissolve `(A | B)` while keeping unrelated pairs like `(C | D)` intact so reload routing and context menus never contradict solo state. *(Pinned in Task 1 & Task 5)*
3. **Collapsed Arc sidebar (`58px`) geometry, hit-testing, and context menu**: Collapsed `.arc-split-pair` (`44px × 34px`) and `.arc-doc-tab`/`.sidebar-nav-item` (`38px`) must support tab-to-tab drop, sidebar-to-canvas drop, clicking each half, and right-clicking without horizontal clipping or off-screen menus. *(Pinned in Task 2, Task 4 & Task 5)*
4. **Dock Page+Page split with zero documents & reload**: Creating `(Dashboard | Library)` with no open PDFs must morph Dock into circular buttons + capsule, restore across reload, and morph back to centered text pill on Unsplit/Close. *(Pinned in Task 4 & Task 5)*
5. **Context menu on inactive/busy tabs and `closedTabs` hygiene**: `refresh` activates an inactive tab before refreshing and stays disabled when `busy`; closing a `page:*` split half or calling `closeOtherTabs` in Dock/Arc never pushes permanent pages onto `closedTabs` ahead of closed PDFs. *(Pinned in Task 1, Task 2, Task 3 & Task 5)*

---

### Task 1: Store Mode A Split Pairs & Layout Handoff

**Files:**
- Modify: `frontend/src/workspaceTabsStore.js:1-495`
- Test: `frontend/tests/workspaceTabsStore.test.js`

**Interfaces:**
- Consumes: existing `createTabsStore`, `sanitizeSplitRatio`, `SPLIT_RATIO_DEFAULT`, `tabKey`, `WORKSPACE_PAGES` in `frontend/src/workspaceTabsStore.js`.
- Produces on `createTabsStore({ storage, key, mode, minimal, splitMode = 'groups', onStorageError })`:
  - Getters: `splitMode`, `splitPairs`, `activeSplitPairId`, `activeSplitPair`, `activeViewSplit` (`{ mode, leftId, rightId, focused, ratio, pairId } | null`), `splitTabIds`
  - Read helpers: `getPairOf(id)` (`{ pair, side: 'left' | 'right' } | null`), `getPaneOf(id)` (works in both modes)
  - Mutators:
    - `setSplitMode(nextMode: 'groups' | 'pairs')`
    - `ensureTab(kind, target, title?) -> Tab` (does not change `activeTabId` or `activeSplitPairId`)
    - `pairTabs(leftId, rightId, { focused = 'right', ratio = SPLIT_RATIO_DEFAULT, activate = true } = {}) -> SplitPair | null`
    - `replacePairSlot(pairId, side, sourceId, { activate = true } = {}) -> SplitPair | null`
    - `unsplitPair(pairId, { keepTabId } = {}) -> Tab | null`
    - `closeOtherTabs(keepTabId, { keepPair = true, keepStandalonePages = false } = {}) -> Tab | null`
    - Mode-aware updates to `splitTab(id, side, { companionId, targetPairId } = {})`, `activateTab(id)`, `openTab(kind, target, title, opts)`, `focusPane(side)`, `swapSplit(pairId?)`, `setSplitRatio(ratio, pairId?)`, `closeSplit(keepSide)`, `closeTab(id, { remember = true })`, `reorderTabs(id, beforeId)`

- [ ] **Step 1: Ensure worktree frontend dependencies are installed and baseline unit tests run**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && ([ -d node_modules ] || npm ci --prefer-offline) && npm run test:unit
```
Expected: All existing unit tests pass (0 failures).

- [ ] **Step 2: Write failing unit tests for `'pairs'` mode in `frontend/tests/workspaceTabsStore.test.js`**

Add tests covering:
1. `pairs mode creates independent split pairs, switches solo without destroying pairs, and restores pair on click` — creates `(document:a | page:library)` and `(document:b | page:notes)`, activates standalone `document:c` verifying `activeViewSplit === null` while `splitPairs.length === 2`, clicks `page:library` verifying `activeSplitPairId` returns to first pair with `focused === 'right'` and preserved `ratio`.
2. `pairs mode pairTabs vs replacePairSlot enforces single-pair membership and slot targeting` — verifies dropping `notes` onto `library` via `splitTab('page:notes', 'right', { companionId: 'page:library' })` pairs `(library | notes)` and frees `document:a` standalone; verifies `splitTab('document:c', 'left', { targetPairId })` replaces left slot preserving ratio; verifies dropping partner onto opposite half swaps sides.
3. `pairs mode ensureTab, unsplitPair (active & inactive), closeTab, and closeOtherTabs preserve closedTabs hygiene` — verifies `ensureTab` adds missing page without changing `activeTabId`; `unsplitPair` on inactive pair keeps current screen untouched; `unsplitPair` on active pair keeps `keepTabId` solo without closing partner; closing `page:*` half with `{ remember: false }` does not displace closed PDFs in `reopenTab()`; `closeOtherTabs(id, { keepPair: true, keepStandalonePages: true })` closes other documents, dissolves other pairs without pushing pages to `closedTabs`, and activates `id`.
4. `setSplitMode hands off active split across groups <-> pairs and enforces strict solo/paired invariant` — verifies Dock `(a | library)` → Classic (`split.leftActiveId === 'document:a'`, `split.rightActiveId === 'page:library'`, `ratio` preserved) → `closeSplit('right')` (solo `library`) → Dock dissolves `(a | library)` while keeping unrelated `(b | notes)` intact.
5. `pairs mode persists splitPairs and activeSplitPairId across reload and sanitizes duplicates, general mode, and minimal mode` — verifies persistence/reload of multiple pairs + `activeSplitPairId` + `ratio`, deduplication of corrupt snapshots where one tab appears in two pairs, discarding pairs referencing general-blocked `page:graph`, and hiding non-minimal pairs when `minimal` toggles.

- [ ] **Step 3: Run store tests to verify RED**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && node --test tests/workspaceTabsStore.test.js
```
Expected: FAIL on all 5 new tests (missing `splitMode`, `splitPairs`, `ensureTab`, `pairTabs`, `unsplitPair`, `closeOtherTabs`, etc.).

- [ ] **Step 4: Implement `'pairs'` mode and new APIs in `frontend/src/workspaceTabsStore.js`**

Implement in `frontend/src/workspaceTabsStore.js`:
- Add internal `splitMode` (`'groups'` default), `splitPairs = []`, `activeSplitPairId = null`, and monotonic `pairSeq` helper generating `'pair:<n>'`.
- Update `save()` to persist `...(splitPairs.length ? { splitPairs } : {})` and `...(activeSplitPairId ? { activeSplitPairId } : {})` inside the v1 JSON snapshot.
- Add `reconcileSplitPairs()` enforcing: distinct valid tab IDs in `tabs`, each tab in at most one pair, `sanitizeSplitRatio(ratio)`, valid `focused`, clearing invalid/invisible `activeSplitPairId`, and enforcing the strict solo/paired invariant when `splitMode === 'pairs'`.
- Implement `visibleSplitPairs()`, `getPairOf(id)`, `activeSplitPair`, `activeViewSplit`, updated `getPaneOf(id)` and `splitTabIds`.
- Implement `setSplitMode(nextMode)`, `ensureTab(kind, target, title)`, `pairTabs(leftId, rightId, opts)`, `replacePairSlot(pairId, side, sourceId, opts)`, `unsplitPair(pairId, opts)`, `closeOtherTabs(keepTabId, opts)`.
- Branch `splitTab`, `openTab`, `activateTab`, `focusPane`, `swapSplit`, `setSplitRatio`, `closeSplit`, `closeTab`, `reorderTabs` cleanly on `splitMode === 'pairs'` while leaving `'groups'` mode behavior identical.
- Update `restoreWorkspace()` and `setMinimal()` to restore/reconcile `splitPairs` and `activeSplitPairId`.

- [ ] **Step 5: Run full unit test suite to verify GREEN**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && npm run test:unit
```
Expected: All existing and new unit tests pass (0 failures).

- [ ] **Step 6: Commit Task 1**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view && git add frontend/src/workspaceTabsStore.js frontend/tests/workspaceTabsStore.test.js && git commit -m "feat(tabs): add Mode A splitPairs state model and layout handoff to store"
```

---

### Task 2: Pure Drop-Zone Helpers, Unified Tab Context Menu & Menu Locales

**Files:**
- Create: `frontend/src/workspaceSplitDrop.js`
- Create: `frontend/src/workspaceTabMenu.js`
- Modify: `frontend/src/locales/ko/navigation.json`
- Modify: `frontend/src/locales/en/navigation.json`
- Modify: `frontend/src/locales/ja/navigation.json`
- Modify: `frontend/src/locales/zh-Hans/navigation.json`
- Modify: `frontend/src/locales/developer-context.json`
- Test: `frontend/tests/workspaceSplitDrop.test.js`
- Test: `frontend/tests/workspaceTabMenu.test.js`

**Interfaces:**
- Produces from `frontend/src/workspaceSplitDrop.js`:
  - `buildVisualTabEntries(tabs, splitPairs, { includeStandalonePages = false } = {}) -> Array<{ type: 'pair', pair, leftTab, rightTab, anchorIndex } | { type: 'tab', tab, anchorIndex }>`
  - `classifyHorizontalTabDrop({ clientX, rect, allowReorder = true }) -> { mode: 'reorder-before' | 'reorder-after' | 'split-left' | 'split-right' }` (outer 25% edges reorder when `allowReorder`, inner 50% splits at midpoint; when `!allowReorder`, splits at midpoint)
  - `classifyVerticalTabDrop({ clientX, clientY, rect, allowReorder = true, minEdgePx = 6 }) -> { mode: 'reorder-before' | 'reorder-after' | 'split-left' | 'split-right' }` (top/bottom `Math.max(minEdgePx, rect.height * 0.22)` reorder when `allowReorder`, middle splits left/right at horizontal midpoint; when `!allowReorder`, entire tile splits left/right at horizontal midpoint)
- Produces from `frontend/src/workspaceTabMenu.js`:
  - `buildTabContextMenuItems(context) -> Array<{ type: 'item', action, icon, label, disabled?, danger?, title? } | { type: 'separator' }>` where `context = { layout, kind, tabId, isOpen, isNavShortcut, inSplit, splitSide, splitRatio, canSplit, canMoveOtherPane, canRefresh, refreshBusy, canFind, canReopen, canClose, canCloseOthers }`
  - `openWorkspaceTabMenu({ x, y, items, anchor?, onAction }) -> { close }`
  - `closeWorkspaceTabMenu()`

- [ ] **Step 1: Write failing unit tests in `frontend/tests/workspaceSplitDrop.test.js` and `frontend/tests/workspaceTabMenu.test.js`**

Test in `workspaceSplitDrop.test.js`:
- `buildVisualTabEntries` orders standalone docs and bound pairs by earliest member tab index, hides standalone `page:*` when `includeStandalonePages: false`, keeps `page+page` pairs visible even with zero open documents.
- `classifyHorizontalTabDrop` returns `reorder-before` (<25%), `split-left` (25%–50%), `split-right` (50%–75%), `reorder-after` (>75%) when `allowReorder: true`, and only `split-left`/`split-right` when `allowReorder: false`.
- `classifyVerticalTabDrop` handles expanded `216×30` rows AND collapsed `38×34` icon tiles: top/bottom `6px` edges reorder when `allowReorder: true`, middle splits left/right; when `allowReorder: false` (nav targets), entire `38×34` tile splits left/right cleanly.

Test in `workspaceTabMenu.test.js`:
- Non-split open document tab shows `split-left`, `split-right`, `refresh`, `find`, `ask-ai`, `copy-title`, `close`, `close-others` (and `reopen` only when `canReopen: true`).
- Split tab shows `unsplit`, `swap`, and `reset-ratio` only when `Math.abs(splitRatio - 0.5) > 0.01`, plus `move-other-pane` only in Classic when `canMoveOtherPane: true`.
- Standalone permanent Dock/Arc nav shortcut (`isNavShortcut: true, inSplit: false`) omits `close`, `find`, `copy-title`, while keeping `split-left`, `split-right`, `refresh`, `ask-ai`.
- Busy document tab disables `refresh` with `tabs.refreshBusy` tooltip; single-tab workspace disables `split-left`/`split-right`.

- [ ] **Step 2: Run new unit tests to verify RED**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && node --test tests/workspaceSplitDrop.test.js tests/workspaceTabMenu.test.js
```
Expected: FAIL (`ERR_MODULE_NOT_FOUND`).

- [ ] **Step 3: Implement `frontend/src/workspaceSplitDrop.js` and `frontend/src/workspaceTabMenu.js`, and add menu locale keys**

1. Create `frontend/src/workspaceSplitDrop.js` implementing `buildVisualTabEntries`, `classifyHorizontalTabDrop`, and `classifyVerticalTabDrop`.
2. Create `frontend/src/workspaceTabMenu.js` implementing `buildTabContextMenuItems`, `openWorkspaceTabMenu`, and `closeWorkspaceTabMenu`:
   - Uses `icon(...)` (never `sparkles`; uses `assistant`, `unlink`, `arrowLeftRight`, `columns`, `splitLeft`, `splitRight`, `refreshCw`, `search`, `copy`, `undo2`, `x`, `minus`) and literal `t('navigation:tabs.*')` calls.
   - Positions singleton `.library-context-menu.workspace-tab-context-menu` with the two-point `0px`/`100px` zoom ratio calibration from `chatItemMenu.js`, clamped inside viewport margins.
   - Supports full keyboard navigation (`ArrowDown`, `ArrowUp`, `Home`, `End`, `Escape`, `Tab`), outside `pointerdown`/`scroll`/`resize` dismissal, and `contextmenu` suppression on the menu itself.
3. Add the menu locale keys (`tabs.unsplit`, `tabs.splitResetRatio`, `tabs.moveToOtherPane`, `tabs.refreshTab`, `tabs.askAi`, `tabs.copyTitle`, `tabs.reopenTab`, `tabs.closeTab`, `tabs.closeOtherTabs`) to `frontend/src/locales/{ko,en,ja,zh-Hans}/navigation.json` and `frontend/src/locales/developer-context.json`.

- [ ] **Step 4: Run unit tests and i18n validation to verify GREEN**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && npm run validate:i18n && npm run test:unit
```
Expected: `validate:i18n` passes cleanly and all unit tests pass.

- [ ] **Step 5: Commit Task 2**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view && git add frontend/src/workspaceSplitDrop.js frontend/src/workspaceTabMenu.js frontend/src/locales/ frontend/tests/workspaceSplitDrop.test.js frontend/tests/workspaceTabMenu.test.js && git commit -m "feat(tabs): add unified tab context menu and split drop-zone helpers"
```

---

### Task 3: Workspace Tabs Runtime Integration (Dock Bound Pairs, Unified Drag, Context Menu Actions & Layout Sync)

**Files:**
- Modify: `frontend/src/workspaceTabs.js`
- Modify: `frontend/src/locales/{ko,en,ja,zh-Hans}/navigation.json`
- Modify: `frontend/src/locales/developer-context.json`
- Test: `frontend/tests/workspaceTabsMotion.test.js`

**Interfaces:**
- Consumes: Task 1 store APIs (`setSplitMode`, `ensureTab`, `pairTabs`, `replacePairSlot`, `unsplitPair`, `closeOtherTabs`, `activeViewSplit`, `splitPairs`, `activeSplitPairId`, `getPairOf`), Task 2 (`buildVisualTabEntries`, `classifyHorizontalTabDrop`, `buildTabContextMenuItems`, `openWorkspaceTabMenu`, `closeWorkspaceTabMenu`).
- Produces callbacks passed into `installWorkspaceLayoutChrome(...)`:
  - `armPointerDown()`
  - `beginExternalDrag(descriptor, event, sourceEl)`
  - `endExternalDrag()`
  - `getDragSource()`
  - `splitWithTarget(sourceDescriptor, side, { companionId?, targetPairId? })`
  - `reorderOrUnbindTab(sourceId, beforeId)`
  - `openContextMenu(targetDescriptor, { x, y, anchor })`
  - `closeSplitHalf(tabId)`
  - `syncTabs({ tabs, activeTabId, split, splitPairs, activeSplitPairId, activeViewSplit })`

- [ ] **Step 1: Add unit assertion in `frontend/tests/workspaceTabsMotion.test.js` for paired-mode sync and preserved Classic invariants**

Add a test asserting that `workspaceTabs.js` syncs `splitMode` on `easypaper:ui-layout-changed`, renders `.workspace-split-pair` / `.workspace-split-half` for Dock paired tabs, and preserves Classic's 3 `runTabRebuild` callbacks.

- [ ] **Step 2: Run motion test to verify RED**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && node --test tests/workspaceTabsMotion.test.js
```
Expected: FAIL on the new assertion.

- [ ] **Step 3: Wire multi-layout split pairs, Dock capsule rendering, unified drag, and context menu actions in `frontend/src/workspaceTabs.js` + remaining 2 locale keys**

1. Add `tabs.splitPairLabel` and `tabs.titleCopied` to `frontend/src/locales/{ko,en,ja,zh-Hans}/navigation.json` and `frontend/src/locales/developer-context.json`.
2. Add `resolveSplitMode()` (`isMinimalUi() || layout === 'classic' ? 'groups' : 'pairs'`), pass `splitMode: resolveSplitMode()` when creating `store` in `start()`, and listen to `easypaper:ui-layout-changed` (and `setMinimal`) to call `store.setSplitMode(resolveSplitMode())`, `syncView({ push: false })`, and sync sliding indicators.
3. Update view/chrome consumers to read `store.activeViewSplit`:
   - `syncView`, `applyFocusMarkers`, `focusSplitPane`, `resizer`, `moveSplitResize`, `finishSplitResize`, `resizer` keydown, `splitDropBoundary`, `loaderForTab`, `syncLoadingFor`, `closeTab` split-change check, and `Alt+Shift+Arrow` shortcut.
   - `renderSplitChrome()`: keep `#workspace-tab-panel` split + `.workspace-split-resizer` active for all layouts when `activeViewSplit` is non-null, while enabling Classic's 2-column `tabGroupsEl.is-split` / `tabSplitDivider` / `rightGroup` / `leftGroup.actions` / `rightGroup.actions` ONLY when `activeViewSplit?.mode === 'groups'`.
   - `openDocument()`: only auto-target opposite split pane when `store.splitMode === 'groups' && store.split` (preserving Classic E2E while keeping Dock/Arc Mode A pairs intact).
4. Add Dock paired-capsule rendering inside `render()` when `store.splitMode === 'pairs' && !isMinimalUi()` (keeping Classic's 3 `runTabRebuild` callbacks intact):
   - Use `buildVisualTabEntries(store.visibleTabs, store.splitPairs, { includeStandalonePages: false })`.
   - Render `.workspace-split-pair[data-pair-id]` containing two `.workspace-split-half` items separated by `.workspace-split-pair-divider`, with `aria-label={t('navigation:tabs.splitPairLabel', { left, right })}`, active/pane-active classes, click activation, close button (`closeSplitHalf` passes `{ remember: false }` for `page:*` halves in Dock/Arc), `draggable="true"`, and right-click context menu.
5. Unify drag state around `dragSource = { id, kind, target, title, origin, fromPairId } | null`:
   - Allow dragging pages not yet in `store.tabs` (`canSplitSource(sourceId)` checks whether a companion exists, not just `visibleTabs.length >= 2`).
   - Update `updateSplitDropContent(source)` to show `source.title` and detect pair-swap gestures when dragging one half of `activeViewSplit` to the opposite side.
   - Upgrade `bindTabStripDrag` for `dock` mode using `classifyHorizontalTabDrop` (outer 25% reorder / inner 50% `pairTabs`; dropping onto `.workspace-split-half` highlights that half and calls `replacePairSlot`).
   - Update `outlet` `dragenter`/`dragover`/`drop` to use `dragSource` and `splitWithTarget`.
6. Implement `openTabContextMenu(targetDescriptor, { x, y, anchor })` and wire `contextmenu` on `tabGroupsEl`:
   - Builds items via `buildTabContextMenuItems(...)` and executes all actions:
     - `split-left` / `split-right`: ensures target tab exists if page, calls `splitTab(id, side)` + `syncView`.
     - `unsplit`: Classic `exitSplit(clickedSide)` or Dock/Arc `store.unsplitPair(pair.id, { keepTabId: id })` + `syncView` (only if active) / `render()`.
     - `swap`: `store.swapSplit(pair?.id)` + `syncView`.
     - `reset-ratio`: `store.setSplitRatio(SPLIT_RATIO_DEFAULT, pair?.id)` + `applySplitRatioVisual`.
     - `move-other-pane`: `store.moveTabToGroup(id, oppositeSide)` + `syncView`.
     - `refresh`: activates target tab/pair first if not visible; for document triggers existing `prepareRefresh()` reload pipeline (reusing extracted `refreshDocumentTab(id)`); for page calls `syncView({ push: false, refreshPageIds: new Set([id]) })`.
     - `find`: activates document tab if needed and calls `runtime.find()`.
     - `ask-ai`: activates/focuses tab and clicks `#ai-panel-toggle` if `aria-expanded !== 'true'`.
     - `copy-title`: writes title to `navigator.clipboard.writeText` and toasts `t('navigation:tabs.titleCopied')`.
     - `reopen`: triggers existing reopen flow.
     - `close`: closes tab (`remember: false` for Dock/Arc `page:*` split halves).
     - `close-others`: flushes/releases closed document frames and calls `store.closeOtherTabs(id, { keepPair: true, keepStandalonePages: store.splitMode === 'pairs' })` + `syncView`.
7. Pass the new drag/menu/split callbacks and `{ tabs, activeTabId, split, splitPairs, activeSplitPairId, activeViewSplit }` to `layoutChrome.syncTabs(...)`.

- [ ] **Step 4: Run i18n validation and full unit tests to verify GREEN**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && npm run validate:i18n && npm run test:unit
```
Expected: `validate:i18n` passes and all unit tests pass (including `workspaceTabsMotion.test.js` and `layoutAnimations.test.js`).

- [ ] **Step 5: Commit Task 3**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view && git add frontend/src/workspaceTabs.js frontend/src/locales/ frontend/tests/workspaceTabsMotion.test.js && git commit -m "feat(tabs): integrate paired split rendering, unified drag, and tab context menu"
```

---

### Task 4: Floating Dock & Arc Spatial Rail Chrome + Multi-Layout CSS

**Files:**
- Modify: `frontend/src/workspaceLayoutChrome.js`
- Modify: `frontend/src/styles/workspace-tabs.css`
- Modify: `frontend/src/styles/workspace-layouts.css`
- Test: `frontend/tests/layoutAnimations.test.js`

**Interfaces:**
- Consumes: Task 2 (`buildVisualTabEntries`, `classifyVerticalTabDrop`), Task 3 callbacks passed to `installWorkspaceLayoutChrome` (`armPointerDown`, `beginExternalDrag`, `endExternalDrag`, `getDragSource`, `splitWithTarget`, `reorderOrUnbindTab`, `openContextMenu`, `closeSplitHalf`).
- Produces:
  - Dock morphing on `docTabs.length > 0 || splitPairs.length > 0`, draggable/right-clickable Dock page buttons, recent-Studio button, and Studio popover menu items (with rAF `.is-drag-hidden` survival), `.in-active-split` companion highlight.
  - Arc `.arc-open-docs` rendering `.arc-split-pair` / `.arc-split-half` + `.arc-doc-tab`, expanded (`236px`) 2-column split row and collapsed (`58px`) `44px × 34px` dual-icon split pill, Arc sidebar tab-to-tab / nav-to-tab / tab-to-nav / nav-to-nav / half-slot drag-and-drop and right-click context menus in both expanded and collapsed states.

- [ ] **Step 1: Add layout animation/CSS assertions in `frontend/tests/layoutAnimations.test.js`**

Add assertions verifying:
- `workspace-layouts.css` defines `.workspace-split-pair` (Dock pill), `.arc-split-pair` (Arc expanded 2-column & collapsed dual-icon), `.workspace-tab-context-menu` layout variants, and reduced-motion rules for split-pair transitions.
- Existing `layoutAnimations.test.js` invariants (`.arc-doc-tab`, `ui-sliding-arc-doc`, no extra `display: none` on sliding pills) stay intact.

- [ ] **Step 2: Run `layoutAnimations.test.js` to verify RED**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && node --test tests/layoutAnimations.test.js
```
Expected: FAIL on the new CSS/chrome assertions.

- [ ] **Step 3: Implement Dock & Arc chrome interactions in `frontend/src/workspaceLayoutChrome.js`**

1. **Dock morph & nav highlights**:
   - Compute `hasDockCapsuleItems = docTabs.length > 0 || splitPairs.length > 0` and toggle `dock-has-doc-tabs` on `document.body` and `shell`.
   - Highlight Dock nav buttons: `.active` for focused page (`activeTabId === 'page:' + page`), `.in-active-split` when page is the unfocused companion pane in `activeViewSplit`.
   - Set `draggable="true"` on `.dock-nav-item[data-dock-page]`, `.dock-studio-item[data-dock-page]`, and toggle `draggable` on `.dock-nav-item[data-dock-studio]` whenever `lastStudioPage` is set.
   - Bind `pointerdown`/`mousedown` → `armPointerDown()`, `dragstart` → `beginExternalDrag({ id: tabKey('page', page), kind: 'page', target: page, title: pageLabel(page), origin: ... }, event, el)` (for `.dock-studio-item`, schedule `requestAnimationFrame(() => dockStudioMenu.classList.add('is-drag-hidden'))` without hiding synchronously!), `dragend` → remove `.is-drag-hidden`, close Studio menu if dragged from it, and call `endExternalDrag()`.
   - Bind `contextmenu` on `dockNavCluster` and `dockStudioMenu` → `openContextMenu(...)`.
2. **Arc open-docs & bound split pairs (expanded + collapsed)**:
   - Show `arcOpenDocs` when `docTabs.length > 0 || splitPairs.length > 0`.
   - Render `buildVisualTabEntries(tabs, splitPairs, { includeStandalonePages: false })` inside `arcOpenDocsList`:
     - Standalone docs keep `.arc-doc-tab[data-arc-tab]` (`draggable="true"`, close button).
     - Split pairs render `.arc-split-pair[data-pair-id]` (with `.is-active-pair` when active) containing two `.arc-split-half[data-arc-tab][data-pair-id][data-split-side]` elements (icon + truncated title + status + `.arc-doc-close`, `draggable="true"`, descriptive `title` and `aria-label`).
   - Keep `arcDocsIndicator` bound to `.arc-doc-tab` and sync cleanly (it hides naturally when a split pair is active).
   - Mark `#app-sidebar-nav .sidebar-nav-item[data-page]` with `draggable="true"` when `document.body.dataset.uiLayout === 'arc'` (synced on `syncTabs` and `easypaper:ui-layout-changed`), and toggle `.in-active-split` when that page is the unfocused companion pane in `activeViewSplit`.
3. **Arc sidebar drag-and-drop (tab-to-tab AND sidebar-to-canvas, expanded AND collapsed)**:
   - Bind `pointerdown`/`mousedown`, `dragstart`, `dragend` on `arcOpenDocsList` (`.arc-doc-tab`, `.arc-split-half`) and `sidebarNav` (`.sidebar-nav-item[data-page]` when `layout === 'arc'`).
   - Bind `dragover`, `dragleave`, `drop` on `arcOpenDocsList` and `sidebarNav` using `classifyVerticalTabDrop`:
     - Target `.arc-split-half`: highlights that specific half (`drop-split-slot`) and calls `splitWithTarget(source, halfSide, { targetPairId })`.
     - Target `.arc-doc-tab`: `allowReorder = (source.origin === 'arc-doc' || (source.origin === 'split-half' && source.kind === 'document'))`; reorder edge calls `reorderOrUnbindTab`, center calls `splitWithTarget(source, side, { companionId: targetTabId })`.
     - Target `.sidebar-nav-item[data-page]` (when `layout === 'arc'`): `allowReorder = false`; ignores self-drop; splits via `splitWithTarget(source, side, { companionId: 'page:' + targetPage })`.
   - Bind `contextmenu` on `arcOpenDocsList` (`.arc-doc-tab`, `.arc-split-half`) and `sidebarNav` (`.sidebar-nav-item[data-page]` when `layout === 'arc'`) → `openContextMenu(...)`.

- [ ] **Step 4: Add styles in `frontend/src/styles/workspace-tabs.css` and `frontend/src/styles/workspace-layouts.css`**

1. `workspace-tabs.css`:
   - Add shared `.workspace-split-pair`, `.workspace-split-half`, `.workspace-split-pair-divider`, and `.drop-split-left` / `.drop-split-right` / `.drop-split-slot` styles without altering any selector asserted by `workspaceTabsMotion.test.js`.
2. `workspace-layouts.css`:
   - **Dock**: ensure `body[data-ui-layout="dock"]:not(.minimal-ui) .workspace-tab-group` stays a single horizontal pill capsule even when `#tab-workspace.is-split` (never overridden by Classic's 2-column grid, never hiding `.workspace-tab-group` when it contains `.workspace-split-pair`!), style `.workspace-split-pair` and focused/companion `.workspace-split-half` in light & dark themes, style `.dock-nav-item.in-active-split`, and style `.dock-studio-menu.is-drag-hidden { opacity: 0; pointer-events: none; }`.
   - **Arc**: style `.arc-split-pair` (expanded 2-column Arc container matching Image #2 in EasyPaper's quiet palette), `.arc-split-half` active/companion/hover/close states, collapsed `.app-sidebar.collapsed` (`padding-inline: 6px`) + `.arc-split-pair` (`44px × 34px` dual-icon capsule with `12px` icons), `.sidebar-nav-item.in-active-split`, and crisp sidebar drop indicators (`drop-split-left`, `drop-split-right`, `drop-split-slot`, `drop-before-y`, `drop-after-y`) that read clearly at both `236px` and `58px`.
   - **Context menu**: layout-matched radius/surface overrides for `.workspace-tab-context-menu` under `dock`, `arc`, and `classic`.
   - **Reduced motion**: include `.workspace-split-pair`, `.workspace-split-half`, `.arc-split-pair`, `.arc-split-half` in `@media (prefers-reduced-motion: reduce)`.

- [ ] **Step 5: Run unit tests, i18n check, and Vite build to verify GREEN**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && npm run test:unit && npm run build
```
Expected: All unit tests pass, `validate:i18n` passes, and `vite build` succeeds with zero errors.

- [ ] **Step 6: Commit Task 4**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view && git add frontend/src/workspaceLayoutChrome.js frontend/src/styles/workspace-tabs.css frontend/src/styles/workspace-layouts.css frontend/tests/layoutAnimations.test.js && git commit -m "feat(layouts): add Floating Dock and Arc Rail split view chrome and styling"
```

---

### Task 5: End-to-End Verification Across Dock, Arc (Expanded & Collapsed), Classic & Layout Switching

**Files:**
- Create: `frontend/tests/e2e/workspace-multi-layout-split.spec.js`
- Verify existing: `frontend/tests/e2e/workspace-split-view.spec.js`, `frontend/tests/e2e/workspace-tabs.spec.js`

**Interfaces:**
- Consumes: built `frontend/dist` bundle served by Playwright (`playwright.config.js`), `mockBaseRoutes`, `gotoApp`, `SAMPLE_PDF_A`, `SAMPLE_PDF_B` from `frontend/tests/e2e/helpers.js`.
- Produces: Comprehensive Playwright E2E regression suite covering every layout, drag path, sidebar state, Mode A behavior, context menu action, and layout transition.

- [ ] **Step 1: Write Playwright E2E suite `frontend/tests/e2e/workspace-multi-layout-split.spec.js`**

Tests to include:
1. **Floating Dock: drag dock button & tab to split, Mode A bound capsule, page+page morph, live iframe preservation, context menu Unsplit & utilities, reload persistence**:
   - Start in `uiLayout: 'dock'`. Drag `Library` dock button while on `Dashboard` (zero docs) → Dock morphs (`dock-has-doc-tabs`), capsule shows `.workspace-split-pair` `(Dashboard | Library)`. Right-click → **Unsplit** → morphs back to centered text pill.
   - Open `EEGNet` (`split-a`) and `BERT` (`split-b`); mark `window.__liveMarker = 'A'` on `EEGNet` iframe.
   - Drag `Library` dock button onto right viewport while viewing `EEGNet` → bound `.workspace-split-pair` `(EEGNet | Library)` appears in capsule and both panes render side-by-side.
   - Click `BERT` → solo `BERT` renders while `(EEGNet | Library)` remains bound in capsule.
   - Click `EEGNet` half inside `(EEGNet | Library)` → split view restores immediately with `window.__liveMarker === 'A'` (never reloaded!).
   - Resize resizer, reload page → `(EEGNet | Library)` and split ratio persist.
   - Right-click `(EEGNet | Library)` → Swap panes, Reset ratio (50:50), Copy title, Refresh, Close other tabs, and **Unsplit** (keeps clicked tab solo without closing partner).
   - Drag a Studio popover item (`History`) onto viewport → creates split pair cleanly without drag cancellation.
2. **Arc Expanded: tab-to-tab drag, sidebar-to-canvas drag, bound 2-column split row, Mode A switching, and right-click context menu**:
   - Start in `uiLayout: 'arc'` (expanded `236px` sidebar).
   - Open `split-a` and `split-b`. Drag `split-b` `.arc-doc-tab` directly onto `split-a` `.arc-doc-tab` (tab-to-tab) → bound `.arc-split-pair` `(split-a | split-b)` renders side-by-side in `.arc-open-docs-list` and both iframes mount in split view.
   - Drag `Library` `.sidebar-nav-item[data-page="library"]` onto main viewport (sidebar-to-canvas) → updates split cleanly.
   - Open `split-c`, switch to solo `split-c`, then click bound pair → returns to split view (Mode A).
   - Right-click sidebar nav item & split half → verify Split left/right, **Unsplit**, Swap, Find in document, Open AI Assistant, Close other tabs, Reopen closed tab.
3. **Arc Collapsed (`58px`): compact dual-icon split pill, tab-to-tab drag, sidebar-to-canvas drag, and right-click context menu**:
   - In `uiLayout: 'arc'`, click `#sidebar-toggle-btn` to collapse sidebar (`.app-sidebar.collapsed`).
   - Drag collapsed `split-b` icon onto collapsed `split-a` icon (tab-to-tab) → bound `.arc-split-pair` fits cleanly inside collapsed sidebar width (`box.width <= 48`, zero horizontal overflow).
   - Right-click collapsed `.arc-split-half` → menu opens inside viewport bounds → click **Unsplit**.
   - Drag collapsed `Library` nav icon onto main viewport right half (sidebar-to-canvas) → split view opens cleanly and bound collapsed pair renders.
4. **Classic context menu Unsplit & Layout Switching Round-Trip (`Dock → Classic → Unsplit → Dock`)**:
   - In `dock`, create two split pairs `(split-a | Library)` (active) and `(split-b | Notes)` (inactive).
   - Switch layout to `classic` via `saveUiLayout` / `easypaper:ui-layout-changed` → `(split-a | Library)` remains split in Classic with Classic top tab groups!
   - Right-click Classic `.workspace-tab` → click **Unsplit** → Classic exits split keeping `Library` solo.
   - Switch layout back to `dock` → `Library` stays solo (`activeViewSplit` off), `(split-a | Library)` was cleanly dissolved, and unrelated `(split-b | Notes)` is still preserved!

- [ ] **Step 2: Build dist and run the new E2E spec + existing split/tabs E2E specs**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && npm run build && npx playwright test tests/e2e/workspace-multi-layout-split.spec.js tests/e2e/workspace-split-view.spec.js tests/e2e/workspace-tabs.spec.js
```
Expected: All Playwright tests in all 3 spec files pass (0 failures). Fix any defects discovered and re-run until 100% green.

- [ ] **Step 3: Run full frontend unit test suite, i18n check, and final build verification**

Run:
```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view/frontend && npm run validate:i18n && npm run test:unit && npm run build
```
Expected: 100% green with zero warnings or errors.

- [ ] **Step 4: Commit Task 5**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view && git add frontend/tests/e2e/workspace-multi-layout-split.spec.js && git commit -m "test(e2e): verify multi-layout split view across Dock, Arc, and Classic"
```
