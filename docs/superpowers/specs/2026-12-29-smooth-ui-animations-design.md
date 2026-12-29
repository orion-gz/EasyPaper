# Smooth UI Animations Design

- **Date:** 2026-12-29
- **Branch:** `feature/smooth-ui-animations`
- **Status:** Ready for owner approval (builder check completed)

---

## 1. Intent & Why

EasyPaper already has foundational motion primitives in `frontend/src/interactiveUi.js` (`bindSlidingIndicator`, `enableAutoAnimate`, `flipKeyedRebuild`, `openFloatingElement`, `pulseActionFeedback`), modal/toast transitions, and copy-to-check icon feedback (PR #1127). However, everyday navigation and clicking still feel abrupt in high-frequency areas:

- Switching top workspace tabs, sidebar pages, settings panes, and reader tool panels snaps instantaneously via `display: none` / `[hidden]` toggles.
- Opening and closing workspace tabs causes surviving tabs to jump instantaneously rather than gliding to fill/make space.
- Clicking most buttons, icon buttons, sidebar nav items, tabs, filter chips, favorite stars, and disclosure toggles gives little or no tactile response (`.icon-btn` explicitly disables `:active` transform).
- Secondary surfaces—global AI panel (`.ai-panel`), command search dialog (`#reader-command-dialog`), document search bar (`.document-search`), viewer sidebars (`#outline-sidebar`, `#chat-sidebar`), and floating dropdown/context menus—appear and disappear abruptly.

The user wants EasyPaper's tab transitions, click interactions, and panel/overlay actions to feel **noticeably smooth** ("눈에 띄게 부드러운 느낌") **without degrading performance** on heavy surfaces (PDF viewer iframes, Cytoscape research graph, Whiteboard canvas, large document libraries) or breaking Tauri WebKit / Playwright E2E reliability.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Fluid, directional tab & navigation continuity:**
   - Smooth sliding active indicator and FLIP tab-strip spacing on top workspace tabs (`leftGroup.list` / `rightGroup.list`) plus directional content reveal when switching tabs within a pane.
   - Smooth vertical sliding active pill on the left sidebar navigation (`.app-sidebar-nav`) paired with soft vertical reveal of `.workspace-page` views.
   - Cohesive content reveal across internal tabbed surfaces (Settings `.tab-pane`, Library detail drawer tabs, Reader right-panel notes/annotations/chat, Reader outline/thumbnails/references, Notes/Reading History panels) so tab content moves in harmony with existing sliding indicators.
2. **Noticeably responsive click & toggle feedback:**
   - Unified tactile press & spring-back feel across buttons, icon buttons, workspace tabs, sidebar items, AI action buttons, filter chips, toolbar controls, and dropdown triggers.
   - Expressive micro-feedback on stateful toggles: favorite star pop (`.doc-card-fav-btn`, `#lib-detail-fav-btn`), toggle switches/checkboxes, and smooth chevron rotations on expandable sections/dropdown triggers.
3. **Smooth overlays, drawers, panels & popovers:**
   - Fluid entrance (and lightweight non-blocking exit where appropriate) for the global AI panel (`.ai-panel`), workspace command palette (`#reader-command-dialog`), document search bar (`.document-search`), viewer sidebars (`#outline-sidebar`, `#chat-sidebar`), and menus/popovers (`.lib-detail-more-menu`, `.provider-picker-panel`, `.library-context-menu`, `.ai-panel-commands`, `.rg-settings-popover`, `.wb-board-dropdown`, `.p2c-paper-dropdown`).
4. **Zero-jank performance & baseline cleanup:**
   - GPU-compositor-only animations (`transform`, `opacity`), no layout-thrashing property animations (`width`, `height`, `top`, `left`, `margin`) on hot paths.
   - Clean up existing motion performance hazards: remove permanent `will-change: transform, width, height` on idle `.ui-sliding-indicator` elements, and rAF-throttle `installProximitySpotlight` `pointermove` rect reads.
   - Full `prefers-reduced-motion: reduce` support: remove spatial movement and spring bounce while retaining crisp, fast opacity state feedback (100–120ms).

### Non-Goals
- Do **not** add new npm animation dependencies (the existing stack—CSS transitions/keyframes, Web Animations API, `motion`, `gsap/Flip`, `@formkit/auto-animate`—is sufficient).
- Do **not** animate PDF canvas rendering, PDF text layer geometry, Cytoscape force layout physics, Whiteboard zoom/pan canvas internals, or document anchor `.page-pair` hover states.
- Do **not** add initial app-load choreography or blocking splash animations that delay time-to-interactive.
- Do **not** refactor modal or panel DOM lifecycles across unrelated features when CSS entrance keyframes + WAAPI achieve the visual effect cleanly.

### Anti-Goals (What Would Make This a Failure)
- Noticeable frame drops or lag during PDF scrolling, rapid tab switching, or large library filtering (100+ documents).
- Re-rendering or resetting scroll position inside document `iframe`s during tab transitions.
- Flickering hover targets where hovering an element shifts it away from the pointer.
- Lingering `transform` styles after an animation ends that create unintended containing blocks and break `position: fixed` descendants, sticky headers, or text selection coordinates.
- E2E test flakiness caused by duplicate DOM clones, blocked pointer events during transitions, or delayed visibility transitions exceeding assertion expectations.
- Visual regressions across Light/Dark themes, Custom Theme Studio presets (`body[data-theme-id]`), and both UI archetypes (`precision` and `editorial`), or broken alignment under UI zoom (`document.documentElement.style.zoom`).

---

## 3. Motion Thesis (Surface-Specific Craft)

- **Visitor mode:** **Operate + Read** (academic/document workspace & reader). Motion must feel noticeably silky and tactile, yet fast enough never to feel like latency on repeated daily use.
- **Focal moment:** **Workspace Tab & Sidebar Continuity** — moving between research papers, notes, library, and workspace pages feels like gliding across a single physical desk rather than hard-cutting screens: the active tab/nav pill glides smoothly with expo deceleration, tabs shift via FLIP when opened/closed, and the target view slides gently along the navigation direction.
- **Continuity:**
  - Workspace tab strip active pill + tab open/close FLIP + directional pane reveal.
  - Left sidebar vertical active pill + page reveal.
  - Internal tab bars (existing sliding pills/underlines) paired with matching content panel reveals.
  - Overlays/sidebars/popovers entering from their logical anchor edge (right drawer from right, command palette from top-center, popovers from trigger direction).
- **Feedback:**
  - Immediate tactile press (`scale` down in 70–80ms, spring-decelerated release in 200–220ms) on buttons, tabs, icon controls, chips, and nav items.
  - Expressive pop on stateful toggles (favorite star icon, check/copy feedback, chevron rotation).
- **Performance budget:**
  - All animations strictly composite `transform` and `opacity` (plus lightweight color/border transitions on hover).
  - Active animations clean up `transform` (`fill: 'none'` for WAAPI; end keyframe `transform: none` for CSS) so idle layers are released automatically.
  - Zero `getBoundingClientRect()` inside high-frequency scroll or unthrottled `pointermove` handlers.
  - No `backdrop-filter` blur animations.

---

## 4. Constraints

1. **Multi-engine runtime:** Must run smoothly in Chromium (web + Windows WebView2) and WebKit (Tauri macOS WKWebView, Linux WebKitGTK, Safari). Avoid Chromium-only APIs like `document.startViewTransition` or unprefixed experimental CSS features without fallback.
2. **Dual-document architecture (Shell + Document iframes):**
   - Each open document runs inside an `<iframe class="workspace-document-frame">` wrapped in `.workspace-frame-slot` (`workspaceTabs.js`), loading `entry.js` → `main.js`.
   - Any stylesheet imported by `main.js` loads in both the shell and every document iframe.
   - Workspace UI zoom (`document.documentElement.style.zoom` / `--workspace-ui-scale`) scales coordinates; FLIP / `bindSlidingIndicator` calculations MUST divide DOM rects by the active zoom scale (matching existing `interactiveUi.js` and `workspaceTabs.js`).
3. **Themes & UI Archetypes:**
   - Must respect dark theme, `body.light-theme`, custom themes (`body[data-theme-id]` in `frontend/src/themes/themes.css`), and both archetypes (`data-ui-style="precision"` and `data-ui-style="editorial"`).
   - Specifically: `themes.css` styles `body[data-theme-id] .sidebar-nav-item.active` (`--sidebar-selected`) and `body[data-theme-id] .workspace-tab.active` (`--topbar-selected`). Sliding indicators MUST inherit those theme variables and suppress duplicate static backgrounds cleanly.
4. **Split View & Minimal UI:**
   - Top workspace tabs support split view (`leftGroup.list` + `rightGroup.list`), where each group has a visible tab (`.active` in the focused group, `.pane-active:not(.active)` in the unfocused group), plus drag-and-drop reorder and drag-to-split overlays.
   - Minimal UI mode (`minimal-ui.css` / `viewer-minimal.css`) hides chrome and must remain unaffected.
5. **Existing Tests:**
   - Frontend unit tests (`npm run test:unit` via Node's test runner, often mocking minimal DOM objects) and build (`npm run build`) MUST pass.
   - Any JS calling `element.animate` or `requestAnimationFrame` or `matchMedia` must guard for missing DOM/Web APIs in Node unit tests.

---

## 5. Approaches Considered

| Approach | Summary | Tradeoffs | Decision |
|---|---|---|---|
| **A. GPU-Compositor Hybrid (CSS `transform`/`opacity` + `interactiveUi.js` extension)** | Combine a centralized CSS motion layer (tokens, keyframes, tactile press, panel/popover/dialog reveals) with lightweight JS extensions in `interactiveUi.js`, `workspaceTabs.js`, `aiPanel.js`, and `main.js` (FLIP tab strip, vertical sidebar indicator, directional WAAPI tab reveal, non-blocking AI panel close). | 60fps across Chromium & WebKit; zero iframe reload; preserves DOM/E2E determinism; low complexity. Tradeoff: generic `[hidden]` menus animate on entrance only, while primary drawers/panels (AI panel, modals, detail drawer) animate both enter and exit. | **Selected** (by user) |
| **B. View Transitions API (`document.startViewTransition`)** | Wrap tab and page switches in native crossfade snapshots. | Enables true overlap crossfades, but WebKit/WebKitGTK support varies, full-viewport snapshot capture + input locking risk jank on heavy PDF iframes/Cytoscape canvases and fast repeated clicks. | Rejected |
| **C. Full `motion` / GSAP Spring Orchestration (Enter + Exit + Stagger)** | Drive all tab close exits, list staggers, and drawer lifecycles via async JS spring timelines. | Richest physics, but requires rewriting DOM unmount lifecycles across `workspaceTabs.js` and `main.js`, introducing rapid-click race conditions, E2E timing flakiness, and perceived latency on large lists. | Rejected |

---

## 6. Architecture & Detailed Design (Approach A)

### 6.1 Centralized Motion Layer & Tokens (`frontend/src/styles/motion.css` + `ui-archetypes.css`)

Create `frontend/src/styles/motion.css`, imported in `frontend/src/main.js` immediately after `frontend/src/styles/components.css` (so it loads in both the workspace shell and all document runtime iframes, after shared component contracts).

#### Motion Tokens (defined in `:root`)
Keep existing tokens in `ui-archetypes.css` backward-compatible and extend with expressive-yet-crisp motion curves:
- `--ease-out-expo: cubic-bezier(0.16, 1, 0.3, 1)` (primary smooth deceleration — glides noticeably into rest)
- `--ease-out-smooth: cubic-bezier(0.22, 1, 0.36, 1)` (gentle panel/popover settle)
- `--ease-out-spring: cubic-bezier(0.34, 1.45, 0.64, 1)` (subtle tactile spring rebound for button release & star/check pops — strictly for tiny `scale` deltas, never for large layout panels)
- `--ease-in-quick: cubic-bezier(0.4, 0, 1, 1)` (fast exits)
- `--dur-press: 80ms` (pointer-down compression)
- `--dur-fast: 140ms` (hover color/border, fast exits)
- `--dur-normal: 220ms` (standard reveals, popovers, button rebound)
- `--dur-smooth: 260ms` (tab pills, directional switches, drawers/panels)
- `--dur-layout: 280ms` (major sidebar/panel slides)

*(Note: `--dur-fast` / `--dur-normal` / `--dur-layout` existing values are tuned slightly upward by 20–40ms so deceleration tails read as visibly smooth rather than snapping, while staying well within Impeccable's 150–300ms routine-state budget.)*

#### Reusable Compositor-Only Keyframes (in `motion.css`)
All keyframes animate ONLY `opacity` and `transform`, and end with `transform: none` so no permanent stacking/containing block lingers:
- `ui-panel-reveal`: `from { opacity: 0; transform: translate3d(0, 8px, 0); } to { opacity: 1; transform: none; }` (`240ms var(--ease-out-expo)`)
- `ui-panel-reveal-subtle`: `from { opacity: 0; transform: translate3d(0, 5px, 0); } to { opacity: 1; transform: none; }` (`210ms var(--ease-out-expo)`)
- `ui-popover-in`: `from { opacity: 0; transform: translate3d(0, -6px, 0) scale(0.965); } to { opacity: 1; transform: none; }` (`200ms var(--ease-out-expo)`)
- `ui-popover-in-up`: `from { opacity: 0; transform: translate3d(0, 6px, 0) scale(0.965); } to { opacity: 1; transform: none; }` (`200ms var(--ease-out-expo)`)
- `ui-dialog-in`: `from { opacity: 0; transform: translate3d(0, -10px, 0) scale(0.97); } to { opacity: 1; transform: none; }` (`240ms var(--ease-out-expo)`)
- `ui-backdrop-in`: `from { opacity: 0; } to { opacity: 1; }` (`180ms ease-out`)
- `ui-slide-in-right`: `from { opacity: 0; transform: translate3d(24px, 0, 0); } to { opacity: 1; transform: none; }` (`260ms var(--ease-out-expo)`)
- `ui-slide-out-right`: `from { opacity: 1; transform: none; } to { opacity: 0; transform: translate3d(100%, 0, 0); }` (`180ms var(--ease-in-quick)`)
- `ui-slide-in-left`: `from { opacity: 0; transform: translate3d(-20px, 0, 0); } to { opacity: 1; transform: none; }` (`240ms var(--ease-out-expo)`)
- `ui-pop-spring`: `0% { transform: scale(1); } 35% { transform: scale(0.8); } 70% { transform: scale(1.18); } 100% { transform: none; }` (`300ms var(--ease-out-expo)`)
- `ui-tab-enter`: `from { opacity: 0; transform: translate3d(0, 4px, 0) scale(0.94); } to { opacity: 1; transform: none; }` (`220ms var(--ease-out-expo)`)

### 6.2 Upgrading `interactiveUi.js` Primitives & Performance Cleanup

Modify `frontend/src/interactiveUi.js`:
1. **`bindSlidingIndicator` enhancements:**
   - Accept optional `duration` (default `0.26`s) and `indicatorClass` (e.g., `'ui-sliding-sidebar'` or `'ui-sliding-tab'`) so host-specific styles (sidebar pill, workspace tab pill/editorial tab) cleanly inherit theme tokens without CSS hacks.
   - Smoothly tune Flip tween to `{ duration: 0.26, ease: 'expo.out', overwrite: true }` so all ~12 existing sliding indicators + new sidebar/workspace-tab indicators feel noticeably silkier.
   - Remove permanent `will-change: transform, width, height;` from `.ui-sliding-indicator` in `ui-archetypes.css` (only apply `will-change: transform` during the active Flip tween via `onStart`/`onComplete` or let GSAP handle transform promotion cleanly).
   - Handle scroll changes on horizontally scrollable tab strips (`container.addEventListener('scroll', ..., { passive: true })` → `sync(false)` only if needed, wait: since `.ui-sliding-indicator` is `position: absolute` inside the scrolling container and `x` already includes `container.scrollLeft`, it naturally scrolls with content without needing scroll listeners!).
2. **New helper `animateDirectionalReveal(el, { direction = 0, axis = 'x', distance = 16, duration = 240 } = {})`:**
   - Guard for missing `el` or `typeof el.animate !== 'function'` (safe in Node unit tests).
   - Cancel any in-flight reveal animation stored in a `WeakMap` for `el` before starting a new one (prevents flicker on rapid repeated tab clicks).
   - When `prefersReducedMotion()` is true: animate opacity-only `[{ opacity: 0.35 }, { opacity: 1 }]` over `110ms` (`ease-out`), zero transform.
   - When motion is enabled:
     - If `direction === 0`: vertical subtle reveal (`translate3d(0, 8px, 0) → translate3d(0, 0, 0)` + `opacity: 0 → 1`).
     - If `direction !== 0` (`+1` moving right/down, `-1` moving left/up): directional glide (`translate3d(dir * distance px, 0, 0)` or `Y` + `opacity: 0 → 1`) over `duration` ms with `easing: 'cubic-bezier(0.16, 1, 0.3, 1)'` and `fill: 'none'`.
3. **New helper `flipChildrenMove(container, renderFn, { itemSelector, keyAttr = 'data-tab-id', enterNew = true, duration = 220 } = {})`:**
   - Captures unscaled horizontal rects (`left / scale`) of existing keyed children before `renderFn()` runs.
   - After `renderFn()`, animates surviving moved children from their previous horizontal offset to `0` using WAAPI (`translate3d(dx, 0, 0) → translate3d(0, 0, 0)`, `duration` ms, `cubic-bezier(0.16, 1, 0.3, 1)`), and optionally runs a smooth entrance WAAPI animation (`opacity: 0 → 1, scale(0.93) → 1`) on newly added keyed children (excluding initial mount when `prevRects.size === 0`).
   - Completely skipped under `prefersReducedMotion()` or missing `animate()`. Zero DOM clones.
4. **Performance fix in `installProximitySpotlight`:**
   - Throttle `pointermove` handling with `requestAnimationFrame` (at most one `getBoundingClientRect()` per frame for the latest pointer event) instead of computing layout synchronously on every raw pointer event.

### 6.3 Workspace Top Tab Bar & Directional Tab Content Switching

Modify `frontend/src/workspaceTabs.js` and `frontend/src/styles/workspace-tabs.css`:

1. **Workspace Tab Strip Sliding Indicator + FLIP Open/Close/Reorder:**
   - Bind `bindSlidingIndicator` on both `leftGroup.list` and `rightGroup.list` with:
     - `itemSelector: '.workspace-tab'`
     - `variant: 'tab'`
     - `activePredicate: el => el.classList.contains('active') || el.classList.contains('pane-active')`
   - Style `.ui-sliding-tab` in `workspace-tabs.css`:
     - **Precision style:** rounded tab card matching `.workspace-tab.active` (`background: var(--topbar-selected, var(--bg-surface))`, `border: 1px solid var(--border-strong)`, `border-radius: var(--radius-md)`, `box-shadow: var(--surface-hairline), var(--shadow-minimal)`). When inside an unfocused split pane (`.workspace-tab-group:not(.focused)` in `.is-split`), soften to `color-mix(in srgb, var(--bg-surface) 74%, transparent)` and `var(--border)` matching `.pane-active:not(.active)`.
     - **Editorial style (`body[data-ui-style="editorial"]`):** top-rounded folder tab shape (`border-radius: var(--radius-md) var(--radius-md) 0 0; border-bottom-color: transparent; box-shadow: none`) with top 2px accent bar via `::before`.
     - Suppress duplicate static backgrounds on `.workspace-tab.active` and `.workspace-tab.pane-active` when inside `.ui-sliding-host` (including `body[data-theme-id]` specificity override so custom themes never paint two overlapping boxes).
   - Wrap tab strip DOM rebuilds in `render()` with `flipChildrenMove` (when not dragging and when the list already had tabs), so opening a new tab slides it gently in while existing tabs glide cleanly, and closing a tab glides surviving tabs smoothly into place.
   - Note: Keep existing drag-drop reorder FLIP harmonious (avoid double-animating on drop by letting `render()`'s `flipChildrenMove` handle all non-drag rebuilds or guarding drag-drop).
   - Keep `.workspace-tab-close` smooth hover/scale transition and active press feedback.

2. **Directional Tab Panel Reveal (`#workspace-tab-panel`):**
   - Track the previously active tab ID and index per pane (`left` / `right` / single) inside `workspaceTabs.js`.
   - In `syncView()`, when a pane switches from `prevTabId` to a different `nextTabId` (and `prevVisible.size > 0`, i.e., not initial boot):
     - Determine direction: compare `prevIndex` and `nextIndex` in the relevant group's tab list (`+1` if moving right, `-1` if moving left; `0` if opening a brand-new tab or coming from a closed tab).
     - Identify the visible content element for that pane:
       - If `tab.kind === 'document'`: animate `record.slot` (`.workspace-frame-slot`) with `animateDirectionalReveal(record.slot, { direction, distance: 16, duration: 240 })`. Because `record.slot` wraps the iframe and uses compositor-only `transform` + `opacity` with `fill: 'none'`, the PDF iframe does **not** resize, re-layout, or re-render PDF canvases.
       - If `tab.kind === 'page'`: animate the active page section `#page-${tab.target}` with `animateDirectionalReveal(section, { direction, distance: 16, duration: 240 })`.
     - Never animate when staying on the same tab (`prevTabId === nextTabId`), resizing split panes, or during background reading-history refresh (`refreshPageIds`).

### 6.4 Left Sidebar Navigation & Page Switching

Modify `frontend/src/main.js` (or `workspaceTabs.js` where sidebar is mounted) and `frontend/src/styles/shell.css`:

1. **Vertical Sliding Active Pill on `.app-sidebar-nav`:**
   - Call `bindSlidingIndicator(sidebarNav, { itemSelector: '.sidebar-nav-item', variant: 'sidebar' })` once on initialization.
   - Style `.ui-sliding-sidebar` in `shell.css`:
     - Uses `background: var(--sidebar-selected, var(--bg-elevated))`, `border: 1px solid var(--border-strong)`, `border-radius: var(--radius-md)`, `box-shadow: var(--surface-hairline)`.
     - Under `body[data-theme-id]`, inherits `var(--sidebar-selected)` and suppresses static background on `.app-sidebar-nav.ui-sliding-host .sidebar-nav-item.active` so custom themes stay faithful with zero double-box artifact.
   - When `.app-sidebar` collapses or expands (`--sidebar-transition`), `ResizeObserver` inside `bindSlidingIndicator` automatically resyncs the pill bounds to icon-only or full-width geometry.
2. **Smooth Sidebar Collapse Timing:**
   - Update `--sidebar-transition` easing in `shell.css` to `width 260ms var(--ease-out-expo)`.
   - *(Builder-check call — out of scope)* Leave collapsed `.sidebar-tooltip` untouched: `.app-sidebar` (`overflow: hidden`) and `.app-sidebar-nav` (`overflow-y: auto; overflow-x: hidden`) clip overflowing absolute tooltips, and `tests/e2e/document-modes.spec.js` expects `.sidebar-tooltip` to remain inside its nav button. Fixing tooltip clipping is separate from this motion pass.
3. **Standalone Page Reveal (Non-Tab Fallback & Direct Page Switch):**
   - When `.workspace-page.active` becomes active without an explicit directional WAAPI override (e.g., direct sidebar click when tab workspace is inactive, or first-time page mount), apply lightweight CSS `animation: ui-panel-reveal var(--dur-normal) var(--ease-out-expo)` — note: when `workspaceTabs.js` triggers `animateDirectionalReveal` via WAAPI on `#page-${target}`, WAAPI overrides CSS animation cleanly without double-playing (or set a short class/skip CSS animation when `.has-tab-workspace` drives directional WAAPI). **Decision:** Use a clean rule: CSS `ui-panel-reveal` applies on `.workspace-page.active` only outside `.has-tab-workspace` (or let `workspaceTabs.js` own `.workspace-page` directional WAAPI inside `.has-tab-workspace` and fallback CSS otherwise) so there is NEVER a double animation!

### 6.5 Internal Tab Content Reveals (Pairing With Existing Sliding Indicators)

All ~12 internal tab bars already have `bindSlidingIndicator`, but their content panes either snap via `display: none` / `[hidden]` / `.hidden` or rebuild in place. Handle each surface accurately according to its real DOM lifecycle:

1. **CSS Reveal Keyframe (`ui-panel-reveal-subtle`, `210ms var(--ease-out-expo)`) for toggle-hidden panes (`motion.css`):**
   - Settings modal tab panes: `.tab-pane.active`
   - Library detail drawer tab sections: `.lib-detail-panel-section:not(.hidden)`
   - Document viewer left outline/thumbnails/references panels: `.document-workspace-runtime #outline-content:not([hidden])`, `.document-thumbnails:not([hidden])`, `#related-references-panel:not([hidden])`
   *(Because CSS `@keyframes` only fire when transitioning from `display: none` to visible, they never re-trigger during scrolling, typing, or child updates.)*

2. **Targeted JS/WAAPI Directional Reveals for shared-container tab surfaces (builder-check calls):**
   - **Document viewer right panel (`documentWorkspaceRuntime.js`):** `#chat-sidebar` in the document runtime hosts only `notes` and `annotations` tabs sharing one `#document-resource-list` container. Inside `setPanel(next)`, when switching to a different tab (`next !== panel`), trigger `animateDirectionalReveal(list, { direction: next === 'annotations' ? 1 : -1, distance: 10, duration: 200 })`. (Leave background resource refreshes without directional slide.)
   - **Notes page detail subtabs (`pages/notesPage.js`):** Currently `renderDetail(root)` replaces all of `detailEl.innerHTML` on subtab click, which destroys `.notes-tabs` and prevents its existing `bindSlidingIndicator` from sliding. Keep the header and `.notes-tabs` intact when switching subtabs on the same `selectedDocId` (updating only `.notes-tab-btn.active` and `.notes-tab-content`), then call `animateDirectionalReveal(tabContentEl, { direction, distance: 12, duration: 210 })` on `.notes-tab-content`.
   - **Reading History timeline tabs (`pages/readingHistoryPage.js`):** `#rh-timeline-list` already uses `enableAutoAnimate` to smoothly animate filtered timeline entries when `.rh-tab-btn` changes. Keep `enableAutoAnimate` as-is (do not layer a competing transform reveal on top of it) and apply tactile press feedback to `.rh-tab-btn` and `.rh-chip`.

### 6.6 Tactile Click, Press & Toggle Micro-Interactions

Centralize in `frontend/src/styles/motion.css` (and remove the conflicting `.icon-btn:active { transform: none; }` in `frontend/src/styles/components.css`):

1. **Unified Tactile Press Contract (Buttons, Tabs, Icon Controls, Chips):**
   - Add smooth transform return transition (`transition: transform var(--dur-normal) var(--ease-out-spring), background-color var(--dur-fast) ease, color var(--dur-fast) ease, border-color var(--dur-fast) ease, opacity var(--dur-fast) ease`) and crisp active compression (`transition-duration: var(--dur-press)` on `:active`):
     - **Standard buttons & CTAs** (`.btn`, `.ai-action-btn`, `.file-btn`, `.file-btn-outline`, `.doc-open-btn`, `.doc-restore-btn`, `.lib-detail-open-btn`, `.chat-send-btn`, `.toast-action-btn`): `:active:not(:disabled) { transform: scale(0.96); }`
     - **Compact icon & toolbar buttons** (`.icon-btn`, `.sidebar-toggle-btn`, `.workspace-history-nav button`, `.workspace-split-pane-btn`, `.ai-panel-toggle`, `.ai-panel-icon-btn`, `.lib-detail-icon-btn`, `.lib-detail-close-btn`, `.floating-nav-btn`, `.workspace-tab-close`, `.reader-command-close`, `.chat-input-expand-btn`): `:active:not(:disabled) { transform: scale(0.90); }` (smaller buttons need a slightly stronger scale ratio for the same 1–2px tactile displacement).
     - **Navigation, tabs & filter chips** (`.sidebar-nav-item`, `.workspace-tab [role="tab"]`, `.lib-status-tab`, `.view-toggle-btn`, `.lib-detail-tab`, `.tab-btn`, `.notes-filter-tab-btn`, `.notes-tab-btn`, `.rh-chip`, `.rh-tab-btn`, `.ai-panel-list-scope button`, `.ai-panel-skill-toggle`, `.document-panel-tabs button`, `.document-outline-tabs button`, `.trans-tab-btn`): `:active:not(:disabled) { transform: scale(0.97); }`
     - **Menu & list rows on press** (`.lib-detail-more-item`, `.ai-panel-list-open`, `.ai-panel-command`, `.document-resource`): subtle `:active { transform: scale(0.985); }` (no hover lift so cursor never slips off targets).
   - **Hover stability rule:** NEVER translate a hovered button or card out from under the cursor (`.icon-btn:hover { transform: none; }`, `.page-pair:hover { transform: none; }`). Hover feedback uses smooth color, border, subtle background mix, and shadow transitions (`140–180ms`).
2. **Stateful Toggle & Icon Pop Feedback:**
   - **Favorite star buttons** (`.doc-card-fav-btn.active svg`, `#lib-detail-fav-btn.active svg`): run `animation: ui-pop-spring 320ms var(--ease-out-expo)` when toggled to `.active` (guarded with a tiny JS pulse class or CSS animation triggered cleanly on click in `main.js` so initial page render does NOT pop every already-favorited star on load!).
     - **Important design rule:** Trigger star pop via a transient `.is-just-activated` class (or `pulseIconPop(el)` helper in `interactiveUi.js` using WAAPI `[{ transform: 'scale(1)' }, { transform: 'scale(0.8)' }, { transform: 'scale(1.22)' }, { transform: 'scale(1)' }]`) ONLY inside the click handler when toggling `nowFav === true` — never on initial list render!
   - **Disclosure & dropdown chevrons** (`summary svg`, `.provider-picker-btn .chevron` / chevron icons inside `.open` or `[aria-expanded="true"]` triggers): smooth `transition: transform 200ms var(--ease-out-expo)` rotation.
   - **Switch / checkbox controls** (settings toggle switches & library selection checkboxes): smooth `transition: transform 200ms var(--ease-out-spring), background-color 160ms ease, border-color 160ms ease`.

### 6.7 Panels, Sidebars, Dialogs & Popovers

1. **Global AI Panel (`.ai-panel` in `aiPanel.js` & `ai-panel.css`):**
   - **Strictly compositor-only (builder-check call — honors zero-jank budget):** Do **not** animate `margin-right` on `#workspace-tab-panel` (animating layout margin would trigger continuous per-frame `ResizeObserver` / `window.resize` reflows across active PDF iframes, Cytoscape graph, Whiteboard canvas, and Library grid).
   - **Open:** Commit `body.ai-panel-open` once synchronously (single layout commit, zero per-frame reflow) while `.ai-panel:not([hidden]):not(.ai-panel--inline)` glides smoothly into place with `ui-slide-in-right` (`translate3d(28px, 0, 0) → none`, `opacity: 0 → 1`, `260ms var(--ease-out-expo)`).
   - **Close:** Add lightweight non-blocking exit in `aiPanel.js`:
     - When closing the docked panel (and not `inline` and not `prefersReducedMotion()`), immediately toggle `body.ai-panel-open` off (single layout commit so `#workspace-tab-panel` expands immediately underneath with zero blank gap!) and `aria-expanded="false"`, while adding `.is-closing` to `.ai-panel` (`animation: ui-slide-out-right 180ms var(--ease-in-quick) forwards; pointer-events: none; box-shadow: var(--shadow-floating);`, translating cleanly out `translate3d(0, 0, 0) → translate3d(100%, 0, 0)` + `opacity: 1 → 0`).
     - After `animationend` (with a 210ms safety fallback timeout so mocked/headless environments never hang), set `root.hidden = true` and remove `.is-closing`.
     - If `setOpen(true)` is called mid-close, cancel the pending close timer immediately, remove `.is-closing`, and re-trigger entrance cleanly!
     - Under `prefersReducedMotion()` or in Node unit tests without `window.matchMedia`, set `root.hidden = true` synchronously (preserving existing unit test behavior).
   - **AI Panel Conversation List (`.ai-panel-list:not([hidden])`) & Slash Command Popover (`.ai-panel-commands:not([hidden])`):**
     - Smooth entrance (`ui-panel-reveal-subtle` for list, `ui-popover-in-up` for slash commands above composer).
2. **Workspace Command Palette (`#reader-command-dialog` in `reader-comfort.css`):**
   - `#reader-command-dialog[open]`: `animation: ui-dialog-in 220ms var(--ease-out-expo)`.
   - `#reader-command-dialog[open]::backdrop`: `animation: ui-backdrop-in 180ms ease-out`.
   - Command result active highlight (`.reader-command-item`): smooth `background-color` transition (`120ms ease`).
3. **Document Viewer Sidebars & Search Bar (`workspace-tabs.css` & `motion.css`):**
   - `.document-workspace-runtime #outline-sidebar:not(.hidden)`: `animation: ui-slide-in-left 240ms var(--ease-out-expo)`.
   - `.document-workspace-runtime #chat-sidebar:not(.hidden)`: `animation: ui-slide-in-right 240ms var(--ease-out-expo)`.
   - `.document-search:not([hidden])`: `animation: ui-popover-in 200ms var(--ease-out-expo)`.
   - `#reader-return:not([hidden])`, `#reader-resume-notice:not([hidden])`: `animation: ui-popover-in-up 200ms var(--ease-out-expo)`.
4. **Menus, Dropdowns & Popovers (`motion.css`):**
   - Unified crisp pop-in (`animation: ui-popover-in 180ms var(--ease-out-expo)`) for:
     - `.lib-detail-more-menu:not(.hidden)`
     - `.provider-picker.open .provider-picker-panel` (and `ui-popover-in-up` for `.open-upward .provider-picker-panel` and `.chat-input-footer .provider-picker-panel`)
     - `.library-context-menu:not(.hidden)`
     - `.rg-settings-popover:not(.hidden)`, `.rg-search-dropdown:not(.hidden)`
     - `.p2c-paper-dropdown:not(.hidden)`
     - `.wb-board-dropdown:not(.hidden)`, `.wb-views-popover:not(.hidden)`
   - Existing `openFloatingElement` in `interactiveUi.js`: tune easing/duration to `0.18s [0.16, 1, 0.3, 1]` with `translateY(-5px) scale(0.965) → none` to match the CSS popovers seamlessly.
5. **Existing Modals & Toasts Polish (`style.css` / `motion.css`):**
   - Modals (`.modal-overlay` / `.modal-content`): refine existing `transform` curve to `scale(0.965) translateY(8px) → scale(1) translateY(0)` over `240ms var(--ease-out-expo)` (overlay fade `180ms`) so modal entrances match the rest of the upgraded smooth motion language.
   - Toasts (`.toast` / `.toast.show`): refine entrance to `240ms var(--ease-out-expo)` with subtle `scale(0.96) translateY(10px) → scale(1) translateY(0)` (keeping existing `translateX(-50%)` centering intact!).

### 6.8 Accessibility: `prefers-reduced-motion: reduce`

In `motion.css` (`@media (prefers-reduced-motion: reduce)`):
- Replace spatial keyframes (`ui-panel-reveal*`, `ui-popover-in*`, `ui-dialog-in`, `ui-slide-in-*`, `ui-slide-out-*`, `ui-tab-enter`) with gentle opacity-only transitions (`100ms ease-out`, zero `transform` movement).
- Disable tactile scale bounces (`:active` transform → `none`, `ui-pop-spring` → `none`) while preserving color/background/border state feedback so every action remains clearly confirmed.
- Keep `interactiveUi.js` `prefersReducedMotion()` checks aligned: `bindSlidingIndicator` snaps position without Flip tween, `flipChildrenMove` skips transform shift, `animateDirectionalReveal` uses opacity-only 110ms fade, `aiPanel` closes synchronously without slide delay.

---

## 7. What's Left to the Builder

- Exact selector audit across secondary pages (`notes.css`, `reading-history.css`, `dashboard.css`, `writing.css`, `ai-chats.css`) to catch any custom button/tab/dropdown classes that should opt into the shared motion classes or keyframes without breaking page-specific transforms.
- Auditing whether any specific E2E test asserts synchronous `root.hidden === true` immediately after clicking the AI panel close button, and ensuring `aiPanel.js` close animation timing + `aria-hidden` / `hidden` behavior passes every existing unit and Playwright test cleanly.
- Fine-tuning exact pixel travel distances (`±12–16px` vs `±6–8px`) and durations (`±20ms`) during live visual verification with `impeccable motion-capture` and the motion reviewer pass across both normal and `prefers-reduced-motion` runs.
- Adding focused unit tests for the new `interactiveUi.js` helpers (`animateDirectionalReveal`, `flipChildrenMove`, `pulseIconPop`, rAF-throttled spotlight) and `aiPanel` close interruption handling.

---

## 8. Verification Plan

1. **Unit Tests & Build:**
   - `cd frontend && npm run test:unit` (all existing + new motion helper tests pass, including mocked Node DOM environments without `Element.prototype.animate`).
   - `cd frontend && npm run build` (clean Vite build + i18n validation).
2. **Playwright E2E Regression Check:**
   - Run relevant Playwright specs covering workspace tabs, split view, sidebar navigation, AI panel open/close, command search, settings modal, and library detail panel.
3. **Live Motion & Reduced-Motion Visual Verification (`impeccable` workflow):**
   - Capture normal and `--reduced-motion` motion filmstrips on key interactions (workspace tab switching, sidebar navigation, AI panel open/close, settings tabs / button press / popover open) and verify smoothness, continuity, absence of double-box/clipping artifacts in Light/Dark & Precision/Editorial styles, and clean reduced-motion degradation.
