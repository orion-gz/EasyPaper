# Multi-Layout Split View (Floating Dock, Arc Rail, Classic) Design

**Date:** 2026-12-30
**Branch / Worktree:** `feature/multi-layout-split-view` (`/home/ubuntu/programming/projects/EasyPaper/worktrees/feature-multi-layout-split-view`)
**Status:** Draft (pending user approval)

---

## 1. Intent & Why

Split View currently works only in `classic` layout (via VS Code-style left/right top tab bar groups). However, EasyPaper defaults to **Morphing Floating Dock (`dock`)** and also offers **Arc Spatial Rail (`arc`)**. In both layouts:
- There is no drag-to-split entry from Dock buttons, Studio menu items, or Arc sidebar tabs/pages.
- Split pairs cannot be seen as a bound pair in the Dock pill capsule or the Arc sidebar.
- Tabs lack a right-click context menu for splitting, **unsplitting (분할 보기 해제)**, swapping, or quick tab management.

Users need to compare a paper alongside Library, Notes, Graph, or another paper in `dock` and `arc` using **Arc-browser-style bound split tabs (Mode A)**: once paired (e.g. `(EEGNet | Library)`), the pair lives as an independent bound tab item. Switching to another tab opens that tab solo without destroying the pair, and clicking the pair returns immediately to the split view with its ratio and live document iframes preserved.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Mode A Independent Split Pairs (`splitPairs`)** for `dock` and `arc`:
   - Multiple split pairs can coexist (e.g. `(EEGNet | Library)` and `(BERT | Notes)`).
   - Clicking a standalone tab switches to solo view while preserving all split pairs intact.
   - Clicking either half of a split pair restores that split view with focus on the clicked half and its saved split ratio.
   - Persists in localStorage per workspace scope (`origin + user + mode`) and restores across reloads.
2. **Classic Compatibility & Seamless Layout Switching**:
   - Preserve existing `classic` 2-group split behavior (`split`) and all existing unit/E2E tests.
   - Switching layout (`classic` ↔ `dock` ↔ `arc`) transfers the currently displayed split seamlessly without reloading document iframes.
3. **Floating Dock (`dock`) Split Interactions & Bound Pill UI**:
   - Create splits by dragging: (a) top Dock page buttons, (b) the Studio dock button (when resolved to a recent Studio page) or any item in the Studio popover menu, or (c) open capsule tabs/halves onto the viewport (left/right) or onto another tab in the capsule.
   - Render bound split pairs `(EEGNet | Library)` inside the pill capsule. When page+page pairs exist with zero document tabs open, still morph the dock to circular buttons so the capsule displays the pair.
4. **Arc Spatial Rail (`arc`) Split Interactions & Bound Rail UI (Expanded & Collapsed)**:
   - Create splits via **both**: (a) dragging sidebar tabs/pages directly onto another sidebar tab/page (**tab-to-tab**), and (b) dragging sidebar tabs/pages directly onto the main viewport (**sidebar-to-canvas**).
   - Support **both expanded (`236px`) and collapsed (`58px`)** sidebar states for visual rendering, tab-to-tab drag, sidebar-to-canvas drag, and right-click context menus.
   - Render bound split pairs in one shared container: 2-column Arc pill pair when expanded, compact dual-icon `[left | right]` split pill when collapsed.
5. **Unified Right-Click Context Menu (`classic`, `dock`, `arc`)**:
   - Provide **Split View 해제 (Unsplit)** across all three layouts (classic, dock, arc), plus Split Left/Right, Swap Panes, Reset Split Ratio (50:50), Move to Opposite Pane (Classic multi-tab), Refresh, Find in Document, Open AI Assistant, Copy Title, Reopen Closed Tab, Close Tab, and Close Other Tabs.
6. **Localization & Design Grammar**:
   - Add all new i18n keys to `ko`, `en`, `ja`, and `zh-Hans`.
   - Follow `DESIGN.md` ("The Quiet Study Desk"): quiet architectural neutrals, monochrome ink active states, no purple glassmorphism, no AI sparkle icons, no bounce easing, full `prefers-reduced-motion` support.

### Non-Goals
- 3-pane, nested, or vertical (top/bottom) splits (strictly 2-pane left/right).
- Arc tab folders, tab pinning, or sidebar spaces.
- Modifying `minimal` UI policy (`minimal` continues to override `dock`/`arc` cleanly).

### Anti-Goals
- Reloading document iframes when creating, switching, swapping, or unsplitting views.
- Allowing a tab ID to exist in more than one split pair simultaneously (violates single-iframe / single-page-section DOM ownership).
- Breaking existing `classic` tests (`workspaceTabsStore.test.js`, `workspaceTabsMotion.test.js`, `layoutAnimations.test.js`, `workspace-split-view.spec.js`).
- Aborting native drags over document iframes in WebKit/Chromium (must arm `is-tab-pointer-down` on press and avoid synchronously hiding dragged Studio menu buttons in `dragstart`).

---

## 3. Constraints

- **DOM Ownership**: Each open document owns one `<iframe>` in `frames`; each workspace page owns one `<section id="page-...">` (Page + Page splits reuse the existing `secondaryPageHost`).
- **Existing Motion/CSS Test Contracts**:
  - `workspaceTabsMotion.test.js` asserts specific selectors and strings in `workspaceTabs.js` and `workspace-tabs.css` (e.g. `.workspace-tab-indicator-track`, `runTabRebuild` callback count = 3 for Classic, `.workspace-tab` transition).
  - `layoutAnimations.test.js` asserts `bindSlidingIndicator(arcOpenDocsList, { itemSelector: '.arc-doc-tab', ... indicatorClass: 'ui-sliding-arc-doc' })` and forbids `display: none` on `.ui-sliding-pill`/`.ui-sliding-underline` outside `.dock-has-doc-tabs`.
- **UI Zoom Scaling**: Root `document.documentElement.style.zoom` scales the UI; fixed-position context menus must use the two-point coordinate calibration pattern from `chatItemMenu.js`.
- **Sidebar Clipping**: `.app-sidebar` has `overflow: hidden` in `shell.css`. Collapsed Arc split-pair hover labels must remain readable (native `title` + `aria-label`, and avoid clipped absolute tooltips inside `overflow: hidden`).

---

## 4. Approaches Considered

| Approach | Summary | Trade-offs | Decision |
|---|---|---|---|
| **1. Dual-Mode Store (`split` + `splitPairs`) + Unified Context Menu** | Add `splitPairs` + `activeSplitPairId` + `splitMode: 'groups' \| 'pairs'` to `workspaceTabsStore.js`. `dock`/`arc` share `pairs` mode; `classic` keeps `groups` mode with automatic active-split handoff on layout switch. Share one `workspaceTabMenu.js` across all 3 layouts. | Slight state-boundary complexity in store (fully covered by unit tests), zero regression to Classic UX and tests, clean Mode A persistence. | **Selected** |
| **2. Replace Classic with `splitPairs` everywhere** | Remove Classic's multi-tab left/right groups and force paired tabs on all layouts. | Simpler store, but breaks Classic's VS Code/Obsidian tab-group workflow and existing E2E tests. | Rejected |
| **3. UI-only split pair cache outside store** | Keep store unchanged and remember split pairs only in `workspaceLayoutChrome.js`. | Fragile across reload, document deletion, mode switches, and tab closing. | Rejected |

---

## 5. Architecture & Detailed Design

### 5.1 Store Model (`frontend/src/workspaceTabsStore.js`)

#### State & Persistence
Extend the persisted v1 snapshot with optional fields (100% backward-compatible with existing snapshots):
```json
{
  "version": 1,
  "activeTabId": "document:eegnet",
  "readings": { ... },
  "split": { ... },
  "splitPairs": [
    { "id": "pair:1", "leftId": "document:eegnet", "rightId": "page:library", "focused": "left", "ratio": 0.5 }
  ],
  "activeSplitPairId": "pair:1",
  "tabs": [ ... ]
}
```
- `splitMode`: `'groups' | 'pairs'` (optional `createTabsStore` parameter, defaults to `'groups'` so all existing unit tests behave identically without modification).
- Runtime setter: `store.setSplitMode(mode)` called by `workspaceTabs.js` at startup and whenever `easypaper:ui-layout-changed` or `minimal` changes:
  - `'classic'` or `minimal` → `'groups'`
  - `'dock'` or `'arc'` (non-minimal) → `'pairs'`

#### Invariants (`reconcileSplitPairs()`)
- Every pair has distinct `leftId !== rightId`, both present in `tabs`.
- A tab ID may appear in **at most one** pair (when sanitizing restored snapshots, earlier valid pairs win; duplicates are dropped).
- `ratio` is clamped via `sanitizeSplitRatio`; `focused` is `'left'` or `'right'`.
- Visibility: `store.visibleSplitPairs` returns pairs whose `leftId` and `rightId` are both in `store.visibleTabs`.
- If `activeSplitPairId` references a pair that no longer exists or is not visible, `activeSplitPairId` resets to `null`.
- **Strict Mode A solo/paired invariant**: In `'pairs'` mode, `activeTabId` can NEVER be displayed solo while also belonging to a pair in `splitPairs`. When `activeSplitPairId` is set, `activeTabId` must match `pair.focused === 'right' ? pair.rightId : pair.leftId`. When `activeSplitPairId === null`, no pair in `splitPairs` may contain `activeTabId`.

#### Unified View Read API
- `store.activeViewSplit`:
  - In `'groups'` mode: returns `store.split ? { mode: 'groups', leftId: split.leftActiveId, rightId: split.rightActiveId, focused: split.focused, ratio: split.ratio, pairId: null } : null`.
  - In `'pairs'` mode: returns `activePair ? { mode: 'pairs', leftId: activePair.leftId, rightId: activePair.rightId, focused: activePair.focused, ratio: activePair.ratio, pairId: activePair.id } : null`.
- `store.getPaneOf(id)`: uses `activeViewSplit` so both modes report `'left' | 'right' | null` for the currently mounted panes.
- `store.splitTabIds`: returns `[leftId, rightId]` if `activeViewSplit`, else `[activeTabId]`.
- `store.getPairOf(id)`: returns `{ pair, side: 'left' | 'right' } | null` across `visibleSplitPairs`.
- `store.splitPairs`: returns shallow-cloned array of `visibleSplitPairs`.
- `store.activeSplitPairId` / `store.activeSplitPair`: active pair lookup in `'pairs'` mode.

#### Behavior & Transitions in `'pairs'` Mode
1. **Layout Switching (`setSplitMode`)**:
   - `'groups'` → `'pairs'`:
     - If Classic `split` is active (`leftActiveId`, `rightActiveId`, `focused`, `ratio`), call `pairTabs(leftActiveId, rightActiveId, { focused, ratio, activate: true })` and set `split = null`.
     - If Classic `split` is `null`, keep `activeSplitPairId = null` and **dissolve any pair in `splitPairs` that contains `activeTabId`** *(builder-check call: enforces the strict solo/paired invariant so reloading `#library`, clicking the nav item, or right-clicking on a solo screen never disagrees with `splitPairs`, while preserving all other unrelated pairs)*.
   - `'pairs'` → `'groups'`: if `activeSplitPair` is active, materialize Classic `split = { leftIds: remainingIds, rightIds: [pair.rightId], leftActiveId: pair.leftId, rightActiveId: pair.rightId, focused: pair.focused, ratio: pair.ratio }` (where `remainingIds` excludes `pair.rightId` and includes `pair.leftId`), set `activeSplitPairId = null`, and keep `splitPairs` intact for switching back. If no pair is active, set `split = null`.
   - `'dock'` ↔ `'arc'`: both stay in `'pairs'` mode — zero conversion, full continuity.
2. **Ensuring Tabs Without Focus Jump (`ensureTab(kind, target, title)`)**:
   - Validates `allowed(kind, target)` and minimal policy.
   - If tab already exists in `tabs`, updates `title` (if provided) and returns it without changing `activeTabId` or `activeSplitPairId`.
   - Otherwise inserts tab into `tabs` (restoring reading state if document) without switching active view, removes any stale entry from `closedTabs`, and returns it.
3. **Creating & Updating Pairs (`pairTabs`, `replacePairSlot`, `splitTab`)**:
   - `pairTabs(leftId, rightId, { focused = 'right', ratio = SPLIT_RATIO_DEFAULT, activate = true })` — **pair two specific tabs together** (used for dropping onto any standalone tab or standalone Dock/Arc nav item, and for solo-canvas drops):
     - Rejects `leftId === rightId` or missing/invisible tabs.
     - If an existing pair already binds `{leftId, rightId}` in either order: updates `leftId`/`rightId`/`focused` (preserving existing `ratio` unless explicitly overridden) and activates it.
     - Otherwise dissolves any existing pair containing `leftId` or `rightId` (their former partners remain open as standalone tabs), creates `{ id, leftId, rightId, focused, ratio }`, and if `activate` sets `activeSplitPairId = id` and `activeTabId = focused === 'left' ? leftId : rightId`.
   - `replacePairSlot(pairId, side, sourceId, { activate = true })` — **target a specific left/right slot of an existing split pair `P`** (used for dropping onto `.workspace-split-half`, `.arc-split-half`, or onto the left/right side of an active split viewport):
     - Rejects missing pair, invalid `side`, or missing/invisible `sourceId`.
     - If `sourceId` is already in `P`: swaps `P.leftId <-> P.rightId` if `sourceId` is on the opposite side of `side`, sets `P.focused = side`, and activates `P`.
     - If `sourceId` is outside `P`: dissolves any prior pair containing `sourceId`, replaces `side === 'left' ? P.leftId : P.rightId` with `sourceId` (leaving the replaced tab open as standalone, preserving `P.ratio`), sets `P.focused = side`, and activates `P`.
   - `splitTab(id, side, { companionId, targetPairId } = {})` in `'pairs'` mode:
     - If `targetPairId` is provided: delegates directly to `replacePairSlot(targetPairId, side, id)`.
     - Else if `companionId` is provided (drop onto standalone tab or standalone Dock/Arc nav item): if `id === companionId`, no-op (`return null`); otherwise delegates directly to `pairTabs(side === 'left' ? id : companionId, side === 'left' ? companionId : id, { focused: side })` *(builder-check call: dropping `Notes` onto the `Library` nav button always pairs `Notes` with `Library`, never evicting `Library`)*.
     - Else (viewport drop or context menu Split Left / Split Right):
       - If `activeSplitPair` `P` is currently on screen: delegates to `replacePairSlot(P.id, side, id)`.
       - Else (solo view on `activeTabId`): resolves companion in priority order (`activeTabId` if `!== id`, else `previousActiveTabId` if `!== id` and visible, else adjacent visible tab) and delegates to `pairTabs(side === 'left' ? id : companion, side === 'left' ? companion : id, { focused: side })`.
4. **Activating & Opening Tabs (Mode A Core)**:
   - `activateTab(id)` in `'pairs'` mode:
     - If `id` is in a pair `P` on side `S`: sets `activeSplitPairId = P.id`, `P.focused = S`, `activeTabId = id`.
     - If `id` is standalone: sets `activeSplitPairId = null`, `activeTabId = id`. All existing `splitPairs` remain untouched!
   - `openTab(kind, target, title, { pane })` in `'pairs'` mode:
     - Ensures tab exists; if `id` belongs to a pair `P`, activates `P` on `id`'s side; otherwise sets `activeSplitPairId = null`, `activeTabId = id` (existing pairs remain untouched).
     - **Note on opening a document from Library in `dock`/`arc`**: unlike Classic (which opens in the opposite split pane when `active.kind === 'page'`), in `'pairs'` mode opening a new document opens it as a standalone tab so the user's bound `(EEGNet | Library)` pair is never silently overwritten.
5. **Unsplitting (`unsplitPair(pairId, { keepTabId })` & `closeSplit(keepSide)`)**:
   - Removes the pair from `splitPairs`. Neither tab is closed.
   - If the removed pair was `activeSplitPairId`: sets `activeSplitPairId = null` and sets `activeTabId = keepTabId || (keepSide === 'left' ? pair.leftId : keepSide === 'right' ? pair.rightId : activeTabId)`.
   - If the removed pair was inactive: leaves `activeTabId` and `activeSplitPairId` untouched!
6. **Focus, Swap, Ratio**:
   - `focusPane(side)`: updates `activePair.focused = side`, `activeTabId = side === 'left' ? activePair.leftId : activePair.rightId`.
   - `swapSplit(pairId?)`: defaults to `activeSplitPairId`; swaps `leftId <-> rightId` and flips `focused`.
   - `setSplitRatio(ratio, pairId?)`: defaults to `activeSplitPairId`; updates `pair.ratio = sanitizeSplitRatio(ratio)`, emits `'split-ratio'`.
7. **Closing Tabs (`closeTab`, `closeOtherTabs`)**:
   - `closeTab(id, { remember = true })` in `'pairs'` mode: if `id` is in pair `P` with partner `otherId`, removes `P` from `splitPairs` and removes `id` from `tabs`. If `P` was active, sets `activeSplitPairId = null` and activates `otherId`. If `P` was inactive, current active view does not change. In Dock/Arc, closing a `page:*` half from a bound split pair passes `{ remember: false }` so closing a permanent page from a split does not push it onto `closedTabs` ahead of closed PDFs.
   - `closeOtherTabs(keepTabId, { keepPair = true, keepStandalonePages = false } = {})` *(builder-check call)*:
     - Preserved set: `keepTabId`, plus its partner if `keepPair` and in a pair, plus `page:library` if `minimal`.
     - **Classic (`keepStandalonePages = false`)**: closes every closeable tab outside the preserved set (pushing closed tabs onto `closedTabs`), keeping `keepTabId` active (and collapsing Classic split if the other group becomes empty).
     - **Dock/Arc (`keepStandalonePages = true`)**: closes every `document:*` tab outside the preserved set (pushing closed documents onto `closedTabs`), and **dissolves** every non-preserved pair in `splitPairs` (without removing standalone `page:*` tabs or pushing pages onto `closedTabs`). Finally activates `keepTabId` (or its pair if paired) so focus always lands cleanly on the kept target.
8. **Ordering & Reordering in `'pairs'` Mode**:
   - A pair's display position in Dock capsule and Arc open-docs list is derived from the earlier index of `leftId` or `rightId` in `tabs`.
   - `reorderTabs(id, beforeId)` in `'pairs'` mode:
     - If `id` is currently in a pair and is dropped onto a reorder boundary (between tabs, not a split-merge target): unbinds `id` from its pair (preserving its former partner as standalone) and moves `id` before `beforeId`!
     - If `id` is standalone: moves `id` before `beforeId` (if `beforeId` belongs to a pair, inserts before the pair's anchor tab).

---

### 5.2 Floating Dock (`data-ui-layout="dock"`)

#### Capsule Visibility & Morphing
- `hasDockCapsuleItems = docTabs.length > 0 || visibleSplitPairs.length > 0`.
- Toggle `dock-has-doc-tabs` on `document.body` and `shell` using `hasDockCapsuleItems`.
- When a `page + page` split pair (e.g. `(Dashboard | Library)`) is created with no open documents, the Dock automatically morphs from its centered text pill into circular left-aligned buttons and displays the capsule containing `(Dashboard | Library)`. When dissolved/closed (with no docs open), it smoothly morphs back to the centered text pill.

#### Rendering Inside the Dock Pill Capsule
- In `dock` mode, Classic's `tabSplitDivider`, `rightGroup`, and `leftGroup.actions`/`rightGroup.actions` are **hidden** (`#workspace-tab-panel` still gets `.is-split` and `.workspace-split-resizer`).
- A dedicated dock capsule rendering path inside `leftGroup.list` (or layout-aware rendering in `workspaceTabs.js`) renders visual items in tab order:
  - **Standalone `document:*` tab**: existing `.workspace-tab` rounded pill.
  - **Standalone `page:*` tab**: hidden in Dock capsule (pages live in Dock nav buttons), same as today.
  - **Split pair (`document+document`, `document+page`, or `page+page`)**: `.workspace-split-pair[data-pair-id="..."]` pill container:
    ```text
    ┌──────────────────────────────────────────────────────────┐
    │ ( [📄 EEGNet: A Com... ×] │ [📖 라이브러리 ×] )          │
    └──────────────────────────────────────────────────────────┘
    ```
    - Outer container: `border-radius: 999px; height: 30px; padding: 2px; gap: 2px; display: inline-flex; align-items: center; background: var(--bg-elevated); border: 1px solid var(--border-strong);`.
    - Contains two `.workspace-split-half` items (`data-tab-id`, `data-pair-id`, `data-split-side="left"|"right"`), each with a `<button role="tab">` (icon 14px + truncated `.workspace-tab-title` + optional status icon) and `.workspace-tab-close` (`×`), separated by a 1px vertical `.workspace-split-pair-divider`.
    - **Active pair**:
      - Focused half (`.active`): solid monochrome ink pill (`background: var(--ink-btn-bg, var(--text-primary)); color: var(--ink-btn-fg, var(--bg-surface))`), matching Dock's active tab token.
      - Unfocused companion half (`.pane-active:not(.active)`): subtle elevated pill (`background: color-mix(in srgb, var(--bg-surface) 72%, transparent); color: var(--text-primary)`), clearly showing it is mounted on screen beside the focused half.
    - **Inactive pair**: muted container; both halves use secondary text and highlight softly on hover. Clicking either half activates the pair with that half focused.
    - Note on `workspaceTabsMotion.test.js`: keep Classic's 3 `runTabRebuild` callbacks intact and branch Dock's paired capsule rendering cleanly so Classic tests remain 100% satisfied.

#### Dock Nav Highlight When Split
- When `activeViewSplit` is active in Dock:
  - A Dock nav button whose page is the **focused** pane gets `.active`.
  - A Dock nav button whose page is the **unfocused visible companion** pane gets `.in-active-split` (subtle border highlight / small dot indicator) so the user sees it is currently displayed on screen.

#### Dock Drag-and-Drop
- **Draggable sources**:
  1. `.dock-nav-item[data-dock-page]` — draggable in **both** resting centered-pill state AND morphed circular-button state.
  2. `.dock-nav-item[data-dock-studio]` — draggable when `lastStudioPage` is set (`dataset.recentStudio` non-empty); drags `page:<lastStudioPage>`.
  3. `.dock-studio-item[data-dock-page]` — all 5 Studio popover menu items are draggable. Inside `dragstart`, defer visual hiding via `requestAnimationFrame(() => dockStudioMenu.classList.add('is-drag-hidden'))` (`opacity: 0; pointer-events: none;`) and close the menu on `dragend`, avoiding native drag cancellation in Chromium/WebKit.
  4. `.workspace-tab` and `.workspace-split-half` inside the capsule.
- **Drop targets**:
  1. **Viewport (`#workspace-tab-panel`)**: reveals existing `.workspace-split-drop-overlay` (left/right halves). Drop creates or updates the active split pair.
  2. **Capsule tab / split half**:
     - Dropping a Dock nav/Studio item onto a standalone `.workspace-tab` merges via `pairTabs` (`drop-split-left` / `drop-split-right` depending on cursor X vs tab midpoint).
     - Dropping a capsule `.workspace-tab` onto another standalone `.workspace-tab`: outer 25% left/right edges reorder (`drop-before` / `drop-after`), inner 50% merges via `pairTabs` (`drop-split-left` / `drop-split-right` split at midpoint).
     - Dropping ANY draggable item (Dock nav/Studio button, standalone `.workspace-tab`, or `.workspace-split-half`) onto a `.workspace-split-half` targets **that half's own slot** (`left` or `right`) via `replacePairSlot(pairId, halfSide, sourceId)` *(builder-check call: identical to Arc `.arc-split-half` targeting — swaps if partner, replaces that slot if third item)*.
     - Dragging a `.workspace-split-half` onto a reorder edge outside its pair unbinds it into a standalone tab at that position (for documents).

---

### 5.3 Arc Spatial Rail (`data-ui-layout="arc"`)

#### Open Docs / Split Section Visibility
- `.arc-open-docs` is shown when `docTabs.length > 0 || visibleSplitPairs.length > 0`.
- Renders visual items in tab order: standalone `.arc-doc-tab` rows AND bound `.arc-split-pair` rows.
- Preserve `bindSlidingIndicator(arcOpenDocsList, { itemSelector: '.arc-doc-tab', variant: 'pill', indicatorClass: 'ui-sliding-arc-doc', duration: 0.22 })` so standalone document tab switching keeps its sliding indicator and passes `layoutAnimations.test.js`. When a split pair is active, no `.arc-doc-tab` has `.active`, so the sliding indicator hides cleanly while the split pair highlights its focused half.

#### Bound Split Pair Visuals (Expanded & Collapsed)
- **Expanded Sidebar (`236px` wide)** — adapts Arc's Image #2 layout to EasyPaper's quiet tokens:
  ```text
  ┌──────────────────────────────────────┐
  │ [📄 EEGNet ×]   [📖 라이브러리 ×]    │
  └──────────────────────────────────────┘
  ```
  - `.arc-split-pair`: `display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 2px; height: 32px; padding: 2px; border-radius: 8px; border: 1px solid var(--border); background: var(--bg-elevated);`
  - `.arc-split-half`: `display: flex; align-items: center; gap: 5px; min-width: 0; height: 100%; padding: 0 4px 0 7px; border-radius: 6px; border: 1px solid transparent; cursor: pointer;`
  - Focused half inside active pair (`.arc-split-pair.is-active-pair .arc-split-half.active`): `background: var(--bg-surface); border-color: var(--border-strong); color: var(--text-primary); font-weight: 600;`.
  - Unfocused companion half inside active pair (`.arc-split-pair.is-active-pair .arc-split-half.pane-active`): `background: color-mix(in srgb, var(--bg-surface) 38%, transparent); color: var(--text-secondary);`.
  - Close button `.arc-doc-close` on each half (`16px × 16px`), revealed on half hover / active focus, stops propagation and closes only that half (dissolving the pair so the partner stays open).
- **Collapsed Sidebar (`58px` wide, `.app-sidebar.collapsed`)**:
  ```text
  ┌─────────┐
  │ [📄|📖] │   (44px × 34px dual-icon split capsule)
  └─────────┘
  ```
  - Adjust collapsed Arc sidebar horizontal padding to `6px` (`46px` inner width) so `.arc-split-pair` sits centered at `44px × 34px` with two `19px × 28px` halves (`12px` icon each, `2px` gap, `2px` padding).
  - Hide `.arc-doc-title`, `.arc-doc-close`, and status text in collapsed mode; preserve clear focused vs companion contrast on each half; set descriptive `title` (`"EEGNet | Library"`) on the pair and individual `title` + `aria-label` on each half.
  - Clicking either icon half activates the pair focusing that half. Right-clicking either half opens the context menu for that tab (or Unsplit/Swap for the pair).

#### Arc Drag-and-Drop (Expanded & Collapsed)
- **Draggable sources** (active in `arc` layout, both expanded and collapsed):
  1. `.arc-doc-tab` (`document:*`)
  2. `.arc-split-half` (`document:*` or `page:*` inside a pair)
  3. `.sidebar-nav-item[data-page]` inside `#app-sidebar-nav` (`page:*`) — `draggable` toggled true in `arc` mode (and false outside `arc` so Classic sidebar behavior is unchanged).
- **Method 1 — Sidebar → Main Viewport (`#workspace-tab-panel`)**:
  - Works identically in expanded and collapsed states.
  - Dragging over `#workspace-tab-panel` shows the left/right `.workspace-split-drop-overlay` and creates/updates a split pair on drop.
- **Method 2 — Sidebar Tab → Sidebar Tab (Expanded & Collapsed)**:
  - **Target is `.arc-doc-tab`**:
    - When source is another `.arc-doc-tab`:
      - Top reorder zone (`top 22%`, min `6px`): reorder above (`drop-before-y`).
      - Bottom reorder zone (`bottom 22%`, min `6px`): reorder below (`drop-after-y`).
      - Middle zone: **merge into split pair** (`drop-split-left` when `clientX < rect.left + rect.width / 2`, else `drop-split-right`).
    - When source is `.sidebar-nav-item[data-page]`: entire row/tile triggers **merge into split pair** (`drop-split-left` / `drop-split-right`).
    - When source is `.arc-split-half`: top/bottom edge unbinds & reorders (if document), middle merges with the target doc!
  - **Target is `.sidebar-nav-item[data-page]`** (expanded or collapsed):
    - Self-drop (`sourceId === targetId`) is ignored.
    - Entire row/tile triggers **merge into split pair** (`drop-split-left` / `drop-split-right` based on cursor X vs midpoint).
  - **Target is `.arc-split-half`** (expanded or collapsed):
    - Dropping onto left half places dragged item on the left side of that pair (swapping if partner, replacing old left if third item); dropping onto right half places on right side.
  - **Drop Visual Feedback**:
    - `drop-split-left` / `drop-split-right`: inset 2px accent edge bar + subtle directional tinted gradient (`color-mix(in srgb, var(--control-accent) 16%, transparent)`) on the target half — clear in both `216px` expanded rows and `38px`/`44px` collapsed icon tiles.
    - `drop-before-y` / `drop-after-y`: 2px horizontal accent bar at top/bottom edge of target row.

---

### 5.4 Unified Tab Context Menu (`frontend/src/workspaceTabMenu.js`)

A new focused module `workspaceTabMenu.js` modeled on `chatItemMenu.js`:
- Singleton floating menu (`role="menu"`, class `library-context-menu workspace-tab-context-menu`) appended to `document.body`.
- **Zoom-safe positioning**: uses the two-point `0px` / `100px` `getBoundingClientRect()` ratio calibration from `chatItemMenu.js`, anchored to pointer coordinates `(clientX, clientY)` (clamped within viewport margins; in collapsed sidebar, opens cleanly to the right of the cursor without clipping).
- **Accessibility**: `ArrowDown`, `ArrowUp`, `Home`, `End`, `Enter`/`Space`, `Escape`, `Tab`, focus return on dismiss, outside `pointerdown` / `scroll` / `resize` dismissal.

#### Right-Click Targets
- **Classic**: `.workspace-tab`
- **Dock**: `.workspace-tab`, `.workspace-split-half`, `.dock-nav-item[data-dock-page]`, `.dock-nav-item[data-dock-studio]` (when `recentStudio` is set), `.dock-studio-item[data-dock-page]`
- **Arc**: `.arc-doc-tab`, `.arc-split-half`, `.sidebar-nav-item[data-page]` (expanded & collapsed)

#### Menu Actions

| Section | Action ID | Visibility / Enabled Condition | Behavior |
|---|---|---|---|
| **Split** | `unsplit` | Shown when target is in an active Classic `split` OR any Dock/Arc `splitPair` | **Classic**: `exitSplit` keeping clicked tab. **Dock/Arc**: `unsplitPair(pair.id, { keepTabId: tabId })` — dissolves pair without closing either tab; keeps clicked tab active if pair was active. |
| **Split** | `swap` | Shown when target is in a Classic `split` OR any Dock/Arc `splitPair` | Swaps left ↔ right panes (for Classic active split or the specific Dock/Arc pair). |
| **Split** | `reset-ratio` | Shown when in a split AND `Math.abs(ratio - 0.5) > 0.01` | Resets split ratio to 50:50 (`SPLIT_RATIO_DEFAULT`). |
| **Split** | `move-other-pane` | Shown in Classic split when target's group has >1 visible tab | Moves tab to the opposite split group. |
| **Split** | `split-left` | Shown when target is NOT in a split | Opens/ensures target tab and splits it into the **left** pane (disabled if no companion tab exists). |
| **Split** | `split-right` | Shown when target is NOT in a split | Opens/ensures target tab and splits it into the **right** pane (disabled if no companion tab exists). |
| **Utility** | `refresh` | Shown for all open tabs and Dock/Arc page items | *(builder-check call)* Activates the target tab (or its split pair) first if not currently visible, matching `find` and `ask-ai`, then refreshes: **Document** triggers existing safe `prepareRefresh()` → reload iframe → restore reading position (disabled if loaded and currently busy); **Page** refreshes via `syncView({ push: false, refreshPageIds: new Set([tabId]) })`. |
| **Utility** | `find` | Shown for `document` tabs | Activates tab (if needed) and invokes `runtime.find()` (disabled until document runtime ready). |
| **Utility** | `ask-ai` | Shown for all tabs/pages | Activates/focuses target tab and opens the AI Assistant panel (`#ai-panel-toggle` if `aria-expanded !== 'true'`). |
| **Utility** | `copy-title` | Shown for `document` tabs | Copies document title to clipboard (`navigator.clipboard.writeText`) and shows success toast. |
| **Tabs** | `reopen` | Shown when `store.canReopen` is true | Reopens the most recently closed tab. |
| **Tabs** | `close` | Shown for Classic `.workspace-tab`, open document tabs (`.workspace-tab`, `.arc-doc-tab`), and split-pair halves (`.workspace-split-half`, `.arc-split-half`). **Hidden** on standalone permanent Dock/Arc nav shortcuts (`.dock-nav-item`, `.dock-studio-item`, `.sidebar-nav-item`) and on `page:library` in minimal mode *(builder-check call)*. | Closes this tab (if in a split pair, dissolves pair leaving partner open; for a `page:*` split half in Dock/Arc, closes with `{ remember: false }`). |
| **Tabs** | `close-others` | Shown when at least 1 other closeable tab/pair exists (in Classic: any other closeable tab; in Dock/Arc: any other open document tab or other split pair) | Calls `closeOtherTabs` keeping the clicked tab (and its split pair if paired) and activating it. |

Layout-specific menu styling in `workspace-layouts.css`:
- `dock`: `border-radius: 14px`, item `border-radius: 9px`, `--dock-pill-bg` + backdrop blur.
- `arc`: `border-radius: 8px`, item `border-radius: 6px`, `--bg-surface`.
- `classic`: `border-radius: 6px`, item `border-radius: 4px`, existing `--menu-bg`.

---

### 5.5 Shared Drag Coordination & Iframe Safety

- `workspaceTabs.js` owns one unified `dragSource` object (`{ id, kind, target, title, origin, fromPairId? } | null`) and exposes helper callbacks to `workspaceLayoutChrome.js`:
  - `armPointerDown()` — adds `outlet.classList.add('is-tab-pointer-down')` on `pointerdown`/`mousedown` so WebKit/Chromium never steals drag gestures into document iframes.
  - `beginExternalDrag(descriptor, event, sourceEl)` — sets `dragSource`, populates `dataTransfer` (`text/x-easypaper-tab`), activates `.workspace-split-drop-overlay` whenever `canSplitTarget(descriptor.id)` is true.
  - `endExternalDrag()` — clears `dragSource`, drop indicators, `is-tab-dragging`, `is-tab-pointer-down`, and hides overlay.
  - `getDragSource()` — lets `workspaceLayoutChrome.js` inspect the active drag during Arc sidebar tab-to-tab `dragover`/`drop`.
  - `splitWithTarget(sourceDescriptor, side, targetTabId?)` — ensures `sourceDescriptor` and `targetTabId` tabs exist if pages, then calls `store.splitTab(...)` and `syncView()`.
  - `openContextMenu(targetDescriptor, coords)` — computes menu state from `store` + `frames` + `layout` and delegates to `workspaceTabMenu.js`.
- `updateSplitDropContent(source)` supports descriptors for pages not yet in `store.tabs` (using `source.title`) and detects swap gestures when dragging one half of the active split pair onto the opposite half of the viewport.

---

### 5.6 Localization Keys (`navigation.json` across `ko`, `en`, `ja`, `zh-Hans`)

Add keys under `tabs.*`:
- `tabs.unsplit`: `"분할 보기 해제"` / `"Unsplit view"` / `"分割表示を解除"` / `"取消分屏"`
- `tabs.splitResetRatio`: `"분할 비율 초기화 (50:50)"` / `"Reset split size (50:50)"` / `"分割比率をリセット (50:50)"` / `"重置分屏比例 (50:50)"`
- `tabs.moveToOtherPane`: `"반대쪽 패널로 이동"` / `"Move to other pane"` / `"反対側のペインへ移動"` / `"移至另一侧窗格"`
- `tabs.refreshTab`: `"새로고침"` / `"Refresh"` / `"再読み込み"` / `"刷新"`
- `tabs.askAi`: `"AI 어시스턴트 열기"` / `"Open AI Assistant"` / `"AIアシスタントを開く"` / `"打开 AI 助手"`
- `tabs.copyTitle`: `"제목 복사"` / `"Copy title"` / `"タイトルをコピー"` / `"复制标题"`
- `tabs.titleCopied`: `"제목을 복사했습니다"` / `"Title copied"` / `"タイトルをコピーしました"` / `"已复制标题"`
- `tabs.reopenTab`: `"닫은 탭 다시 열기"` / `"Reopen closed tab"` / `"閉じたタブを再度開く"` / `"重新打开关闭的标签页"`
- `tabs.closeTab`: `"탭 닫기"` / `"Close tab"` / `"タブを閉じる"` / `"关闭标签页"`
- `tabs.closeOtherTabs`: `"다른 탭 모두 닫기"` / `"Close other tabs"` / `"他のタブをすべて閉じる"` / `"关闭其他标签页"`
- `tabs.splitPairLabel`: `"분할 탭: {{left}} | {{right}}"` / `"Split tab: {{left}} | {{right}}"` / `"分割タブ: {{left}} | {{right}}"` / `"分屏标签: {{left}} | {{right}}"`

---

### 5.7 File Map

| File | Role |
|---|---|
| `frontend/src/workspaceTabsStore.js` | Add `splitMode`, `splitPairs`, `activeSplitPairId`, `activeViewSplit`, `ensureTab`, `pairTabs`, `unsplitPair`, `closeOtherTabs`, layout-mode handoff, persistence & sanitization |
| `frontend/src/workspaceTabMenu.js` *(new)* | Unified zoom-calibrated, keyboard-accessible right-click context menu for Classic, Dock, and Arc |
| `frontend/src/workspaceTabs.js` | Sync `splitMode` with layout/minimal, use `activeViewSplit`, render Dock bound split pairs, unify drag & context menu coordination, wire all context menu actions (including safe document refresh, find, AI panel, copy title, unsplit, close others) |
| `frontend/src/workspaceLayoutChrome.js` | Morph Dock on `docTabs \|\| splitPairs`, make Dock buttons & Studio items draggable/right-clickable, render Arc bound split pairs (expanded & collapsed), implement Arc sidebar tab-to-tab + sidebar-to-canvas drag & right-click menus |
| `frontend/src/styles/workspace-tabs.css` | Shared `.workspace-split-pair` / `.workspace-split-half` / drop-merge styles (preserving all existing Classic selectors tested by `workspaceTabsMotion.test.js`) |
| `frontend/src/styles/workspace-layouts.css` | Dock bound pill pair styles, Arc expanded 2-column & collapsed dual-icon split pair styles, Arc sidebar tab-to-tab drop indicators, layout-matched context menu styles, reduced-motion rules |
| `frontend/src/locales/{ko,en,ja,zh-Hans}/navigation.json` | Localized strings for new context menu and split pair accessibility labels |
| `frontend/tests/workspaceTabsStore.test.js` | Unit tests for Mode A `splitPairs`, layout transitions, unsplit, close-other, persistence |
| `frontend/tests/workspaceTabMenu.test.js` *(new)* | Unit tests for context menu item builders, visibility/disabled rules, and actions |
| `frontend/tests/e2e/workspace-multi-layout-split.spec.js` *(new)* | Playwright E2E covering Floating Dock drag/bound-pill/Mode A/context menu, Arc expanded & collapsed (tab-to-tab + sidebar-to-canvas + context menu), Classic context menu Unsplit, and layout switching |

---

### 5.8 Left to the Builder
- Exact CSS spacing/hover color values tuned visually against light & dark themes (within `DESIGN.md` tokens).
- Extracting pure helper functions (e.g., hit-zone classifier for Arc/Dock drag targets and context menu item builder) for crisp unit testability.
- Verifying existing E2E (`workspace-split-view.spec.js`, `workspace-tabs.spec.js`) and all unit tests (`workspaceTabsStore.test.js`, `workspaceTabsMotion.test.js`, `layoutAnimations.test.js`, `workspaceTabMenu.test.js`) pass with zero regressions.
