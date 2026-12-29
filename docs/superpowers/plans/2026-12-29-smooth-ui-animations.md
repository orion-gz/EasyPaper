# Smooth UI Animations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver noticeably smooth, 60fps GPU-compositor UI animations across EasyPaper's workspace tabs, left sidebar navigation, internal tabbed panels, tactile click/toggle interactions, and overlays/drawers/popovers without degrading PDF/graph/canvas performance.

**Architecture:** Extend `frontend/src/interactiveUi.js` with transform-proof `bindSlidingIndicator`, interruptible `animateDirectionalReveal`, zero-clone `flipChildrenMove`, `pulseIconPop`, and rAF-throttled `installProximitySpotlight`; centralize shared motion tokens, compositor-only keyframes, tactile press rules, and `prefers-reduced-motion` degradation in a new `frontend/src/styles/motion.css` imported after `components.css` (so it loads in both shell and document iframes); and wire targeted JS hooks in `workspaceTabs.js`, `main.js`, `documentWorkspaceRuntime.js`, `pages/notesPage.js`, and `aiPanel/aiPanel.js`.

**Tech Stack:** Vanilla ES Modules (Vite 8), CSS custom properties & `@keyframes`, Web Animations API (`Element.prototype.animate`), `gsap/Flip`, `motion`, `@formkit/auto-animate`, Node built-in test runner (`node --test`), Playwright.

**Spec:** [2026-12-29-smooth-ui-animations-design.md](../specs/2026-12-29-smooth-ui-animations-design.md)

## Global Constraints

- Work strictly inside the isolated Git worktree `/home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations` on branch `feature/smooth-ui-animations`.
- Add **zero** new npm dependencies.
- Animate strictly GPU-compositor properties (`transform`, `opacity`) plus lightweight hover color/border transitions; do **not** animate `margin-right` on `#workspace-tab-panel` or layout-driving dimensions on hot paths.
- Never leave lingering `transform` values after animations complete (`fill: 'none'` for WAAPI, `transform: none` at end of CSS keyframes).
- Never shift hover targets out from under the pointer (`.icon-btn:hover { transform: none; }`, `.page-pair:hover { transform: none; }`).
- Must work identically in Chromium (web / Windows WebView2) and WebKit (Tauri macOS WKWebView / Linux WebKitGTK); do **not** use `document.startViewTransition`.
- Preserve visual fidelity across Dark, `body.light-theme`, Custom Themes (`body[data-theme-id]` in `themes.css`), `data-ui-style="precision"`, `data-ui-style="editorial"`, split view, Minimal UI, and workspace UI zoom (`document.documentElement.style.zoom`).
- Support `@media (prefers-reduced-motion: reduce)` and `prefersReducedMotion()` everywhere: eliminate spatial movement and spring bounce while preserving crisp opacity/color feedback (100–120ms).
- Guard every Web API call (`element.animate`, `window.matchMedia`, `requestAnimationFrame`) so Node unit tests with mocked DOMs never throw.
- Leave collapsed `.sidebar-tooltip` untouched (out of scope due to existing `shell.css` overflow clipping and `document-modes.spec.js`).
- Before running tests/build in a fresh worktree without `frontend/node_modules`, ensure dependencies are installed or linked cleanly (`cd frontend && npm ci` or symlink if appropriate; do not commit `node_modules`).

## Review Focus

1. **Mid-close interruption & `suspend(true)` race on `.ai-panel`:** Rapidly clicking the AI toggle button twice within `180ms` (or calling `suspend(true)` while `.is-closing` is running) must cancel the close timer immediately so a stale timeout never hides a reopened panel, and `suspend(true)` must hide synchronously. *(Pinned in Task 6)*
2. **Sliding indicator distorted by `:active` `scale(0.97)` or mid-FLIP `translate3d` on active tabs:** `bindSlidingIndicator` must measure layout-space geometry (`offsetLeft`/`offsetTop`/`offsetWidth`/`offsetHeight` walked up to `container`) rather than transformed `getBoundingClientRect()`, so active press scale or FLIP shifts never freeze the pill at the wrong size or position. *(Pinned in Task 1)*
3. **Rapid repeated tab clicks (`A → B → C`) or double CSS+WAAPI reveal on `.workspace-page`:** Calling `animateDirectionalReveal` repeatedly on the same element must cancel the prior animation cleanly, and CSS `.workspace-page.active` reveal must be scoped to `body:not(.has-tab-workspace)` so it never double-plays alongside `workspaceTabs.js`'s WAAPI reveal. *(Pinned in Tasks 1, 2, 3)*
4. **Missing browser APIs in Node unit-test environments:** Calling `animateDirectionalReveal`, `flipChildrenMove`, `pulseIconPop`, `installProximitySpotlight`, or `aiPanel.setOpen(false)` when `Element.prototype.animate`, `window.matchMedia`, or `requestAnimationFrame` is missing must succeed cleanly without throwing. *(Pinned in Tasks 1, 6)*
5. **Custom theme (`body[data-theme-id]`) & Editorial archetype double-background artifact:** When `.ui-sliding-host` renders `.ui-sliding-tab` or `.ui-sliding-sidebar`, specificity must override `themes.css`'s static `.sidebar-nav-item.active` and `.workspace-tab.active` backgrounds so only the sliding indicator paints the theme surface (`--sidebar-selected` / `--topbar-selected`). *(Pinned in Tasks 2, 3, 4)*

---

## File Structure

- **Modify:** `frontend/src/interactiveUi.js` — Shared JS motion primitives (`bindSlidingIndicator`, `animateDirectionalReveal`, `flipChildrenMove`, `pulseIconPop`, `openFloatingElement`, rAF-throttled `installProximitySpotlight`).
- **Create:** `frontend/src/styles/motion.css` — Centralized motion tokens, compositor-only keyframes, unified tactile press contract, toggle-hidden internal tab reveals, popover/dropdown/dialog reveals, modal/toast curve polish, and `@media (prefers-reduced-motion: reduce)` rules.
- **Modify:** `frontend/src/styles/ui-archetypes.css` — Update base timing tokens to match `motion.css`, remove permanent `will-change: transform, width, height` on `.ui-sliding-indicator`, remove superseded tactile press block.
- **Modify:** `frontend/src/styles/components.css` — Remove `.icon-btn:active { transform: none; }` while keeping `.icon-btn:hover { transform: none; }`.
- **Modify:** `frontend/src/styles/reader-comfort.css` — Add `#reader-command-dialog[open]` and `::backdrop` entrance keyframes and `.reader-command-item` hover transition.
- **Modify:** `frontend/src/workspaceTabs.js` — Bind `variant: 'tab'` sliding indicators to `leftGroup.list` and `rightGroup.list`, wrap tab strip rebuilds with `flipChildrenMove`, remove duplicate drag-drop `item.animate`, and trigger per-pane directional WAAPI reveals on tab change.
- **Modify:** `frontend/src/styles/workspace-tabs.css` — Style `.ui-sliding-tab` (Precision, Editorial, Split-pane unfocused, Custom Theme), suppress duplicate static active backgrounds, and add viewer sidebar / search bar entrance animations.
- **Modify:** `frontend/src/main.js` — Import `./styles/motion.css` after `./styles/components.css`, bind vertical `variant: 'sidebar'` sliding indicator on `.app-sidebar-nav`, and trigger `pulseIconPop` on favorite star activation clicks.
- **Modify:** `frontend/src/styles/shell.css` — Style `.ui-sliding-sidebar` (default + `body[data-theme-id]`), suppress duplicate active nav backgrounds, refine `--sidebar-transition` to `260ms var(--ease-out-expo)`, and gate CSS `.workspace-page.active` reveal to `body:not(.has-tab-workspace)`.
- **Modify:** `frontend/src/documentWorkspaceRuntime.js` — Trigger `animateDirectionalReveal` on `#document-resource-list` when switching `notes` ↔ `annotations` in `setPanel()`.
- **Modify:** `frontend/src/pages/notesPage.js` — Preserve header and `.notes-tabs` DOM across subtab switches on the same paper, trigger `animateDirectionalReveal` on `.notes-tab-content`, and trigger `pulseIconPop` on favorite star activation.
- **Modify:** `frontend/src/aiPanel/aiPanel.js` & `frontend/src/styles/ai-panel.css` — Compositor-only slide-in/slide-out without animating `#workspace-tab-panel` `margin-right`, interruptible close state (`isPanelOpen()`, `.is-closing`, fallback timeout), and entrance animations for `.ai-panel-list` and `.ai-panel-commands`.
- **Create Tests:** `frontend/tests/interactiveUi.test.js`, `frontend/tests/motionStyles.test.js`, `frontend/tests/workspaceTabsMotion.test.js`, `frontend/tests/notesSubtabMotion.test.js`, `frontend/tests/aiPanelMotion.test.js`.

---

### Task 1: Upgrade `interactiveUi.js` motion primitives & performance cleanup

**Files:**
- Modify: `frontend/src/interactiveUi.js:1-282`
- Test: `frontend/tests/interactiveUi.test.js`

**Interfaces:**
- Consumes: existing exports/imports in `frontend/src/interactiveUi.js` (`gsap`, `Flip`, `animate`, `@floating-ui/dom`).
- Produces:
  - `measureBoundsInContainer(container, target) -> { x, y, w, h } | null` (exported for direct unit testing & used by `bindSlidingIndicator`)
  - `bindSlidingIndicator(container, { itemSelector, variant, activePredicate, duration, indicatorClass }) -> { sync(shouldAnimate?: boolean): void, destroy(): void } | null`
  - `animateDirectionalReveal(el, { direction = 0, axis = 'x', distance = 16, duration = 240 } = {}) -> Animation | null`
  - `flipChildrenMove(container, renderFn, { itemSelector = '[data-tab-id]', keyAttr = 'data-tab-id', enterNew = true, duration = 220 } = {}) -> ReturnType<typeof renderFn>`
  - `pulseIconPop(el) -> Animation | null`
  - `openFloatingElement(referenceEl, floatingEl, { placement, offsetPx }) -> Promise<void>` (tuned to `0.18s`, `scale(0.965) translateY(-5px) → none`)
  - `installProximitySpotlight(doc) -> void` (rAF-throttled `pointermove`)

- [ ] **Step 1: Verify worktree test runner setup**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && (test -d node_modules || npm ci) && npm run test:unit`
Expected: Existing unit tests pass with 0 failures.

- [ ] **Step 2: Write failing unit tests in `frontend/tests/interactiveUi.test.js`**

Write tests covering:
1. `measureBoundsInContainer` returns transform-proof `offsetLeft`/`offsetTop`/`offsetWidth`/`offsetHeight` accumulated to `container` even when `getBoundingClientRect()` returns a scaled/shifted rect (e.g., `:active` `scale(0.97)` or mid-FLIP `translateX`), and falls back cleanly to zoom-normalized `getBoundingClientRect()` when `offsetParent` chain does not reach `container`.
2. `animateDirectionalReveal` calls `el.animate` with directional keyframes (`translate3d(16px, 0, 0)` for `direction: 1`, `translate3d(-16px, 0, 0)` for `direction: -1`, `translate3d(0, 8px, 0)` for `direction: 0`) and `fill: 'none'`; cancels any previous in-flight animation on the same element when called twice rapidly; uses opacity-only (`[{ opacity: 0.35 }, { opacity: 1 }]`, `duration: 110`) under `prefers-reduced-motion: reduce`; and returns `null` without throwing when `el` or `el.animate` is missing.
3. `flipChildrenMove` captures pre-render horizontal positions by `keyAttr`, animates moved surviving children from `translate3d(dx, 0, 0)` to `translate3d(0, 0, 0)` with `fill: 'none'`, animates newly added children when `prevRects.size > 0` and `enterNew: true` (but not on initial mount when `prevRects.size === 0`), divides rect deltas by `document.documentElement.style.zoom`, and runs `renderFn()` without animating under `prefers-reduced-motion: reduce` or missing `animate`.
4. `pulseIconPop` runs 4-step spring scale keyframes (`scale(1)` → `scale(0.8)` → `scale(1.22)` → `scale(1)`, `duration: 300`, `fill: 'none'`), cancels prior pop animation on rapid clicks, and no-ops safely under reduced motion or missing `el.animate`.
5. `installProximitySpotlight` schedules at most one `requestAnimationFrame` callback per frame when multiple `pointermove` events fire synchronously, reading `getBoundingClientRect()` only once with the latest `clientX`/`clientY` coordinates, and skips under `prefers-reduced-motion: reduce` or `data-ui-style="editorial"`.

- [ ] **Step 3: Run tests to verify they fail**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/interactiveUi.test.js`
Expected: FAIL because `measureBoundsInContainer`, `animateDirectionalReveal`, `flipChildrenMove`, and `pulseIconPop` are not exported yet.

- [ ] **Step 4: Implement upgrades in `frontend/src/interactiveUi.js`**

- Export `measureBoundsInContainer(container, target)`:
  - Walk `let node = target; let x = 0; let y = 0;` summing `node.offsetLeft` / `node.offsetTop` while `node && node !== container` (guard max hops e.g. 20); if `node === container` and `target.offsetWidth > 0`, return `{ x, y, w: target.offsetWidth, h: target.offsetHeight }`.
  - Otherwise fall back to zoom-normalized `getBoundingClientRect()` (`scale = Number(document?.documentElement?.style?.zoom) || 1`, subtracting `container.clientLeft`/`clientTop` and adding `scrollLeft`/`scrollTop`).
- Update `bindSlidingIndicator(container, { itemSelector = 'button, [role="tab"]', variant = 'pill', activePredicate = ..., duration = 0.26, indicatorClass = '' } = {})`:
  - Apply `indicator.className = ['ui-sliding-indicator', `ui-sliding-${variant}`, indicatorClass].filter(Boolean).join(' ')`.
  - Compute `nextBounds = measureBoundsInContainer(container, target)`.
  - During `Flip.from(flipState, { duration, ease: 'expo.out', overwrite: true, onStart: () => { indicator.style.willChange = 'transform' }, onComplete: () => { indicator.style.willChange = '' }, onInterrupt: () => { indicator.style.willChange = '' } })`.
  - Keep `applyBounds` using `translate3d(...)` and `width`/`height` (`2px` height for `underline`).
- Export `animateDirectionalReveal(el, { direction = 0, axis = 'x', distance = 16, duration = 240 } = {})`:
  - Track active `Animation` in a module-scoped `WeakMap` (`revealAnimations`), calling `prev.cancel()` before starting a new animation.
  - Guard `!el || typeof el.animate !== 'function'` → `return null`.
  - Reduced motion: `el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 110, easing: 'ease-out', fill: 'none' })`.
  - Normal motion: compute offset (`direction === 0 ? 'translate3d(0, 8px, 0)' : axis === 'y' ? \`translate3d(0, ${direction * distance}px, 0)\` : \`translate3d(${direction * distance}px, 0, 0)\``) and animate to `translate3d(0, 0, 0)` with `opacity: 0 → 1`, `{ duration, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'none' }`.
- Export `flipChildrenMove(container, renderFn, { itemSelector = '[data-tab-id]', keyAttr = 'data-tab-id', enterNew = true, duration = 220 } = {})`:
  - Capture `prevLefts = new Map()` via `el.getBoundingClientRect().left` for visible elements matching `itemSelector` before calling `renderFn()`.
  - If `!container || prefersReducedMotion() || !prevLefts.size`, return `renderFn()` (after running `renderFn()`).
  - Read `scale = Number(globalThis.document?.documentElement?.style?.zoom) || 1`.
  - For each element matching `itemSelector` after `renderFn()`:
    - If `typeof el.animate !== 'function'`, skip.
    - If `prevLefts.has(key)`: compute `dx = (prevLefts.get(key) - el.getBoundingClientRect().left) / scale`; if `Math.abs(dx) > 1`, animate `[{ transform: \`translate3d(${dx}px, 0, 0)\` }, { transform: 'translate3d(0, 0, 0)' }]` over `duration` ms (`cubic-bezier(0.16, 1, 0.3, 1)`, `fill: 'none'`).
    - Else if `enterNew`: animate `[{ opacity: 0, transform: 'translate3d(0, 4px, 0) scale(0.94)' }, { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' }]` over `duration` ms (`cubic-bezier(0.16, 1, 0.3, 1)`, `fill: 'none'`).
- Export `pulseIconPop(el)`:
  - Track active animation in a `WeakMap`, cancel prior, guard `!el || prefersReducedMotion() || typeof el.animate !== 'function'`.
  - Animate `[{ transform: 'scale(1)' }, { transform: 'scale(0.8)' }, { transform: 'scale(1.22)' }, { transform: 'scale(1)' }]` with `{ duration: 300, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'none' }`.
- Tune `openFloatingElement` entrance animation to `{ opacity: [0, 1], transform: ['scale(0.965) translateY(-5px)', 'scale(1) translateY(0)'] }` over `duration: 0.18`.
- Update `installProximitySpotlight(doc)`: store `pendingEvent` and `rafId`; on `pointermove`, save latest event and schedule a single `requestAnimationFrame` callback (falling back to synchronous only if `requestAnimationFrame` is unavailable) that calls `getBoundingClientRect()` once and writes `--ui-mx`/`--ui-my`.

- [ ] **Step 5: Run tests to verify they pass**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/interactiveUi.test.js && npm run test:unit`
Expected: All `interactiveUi.test.js` and existing unit tests PASS.

- [ ] **Step 6: Commit**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations
git add frontend/src/interactiveUi.js frontend/tests/interactiveUi.test.js
git commit -m "feat(ui): add smooth motion primitives and optimize interactiveUi"
```

---

### Task 2: Centralized motion stylesheet (`motion.css`), tokens, tactile press contract & overlay/dialog reveals

**Files:**
- Create: `frontend/src/styles/motion.css`
- Modify: `frontend/src/styles/ui-archetypes.css:8-219`
- Modify: `frontend/src/styles/components.css:78-96`
- Modify: `frontend/src/styles/reader-comfort.css:7-85`
- Modify: `frontend/src/main.js:84-93`
- Test: `frontend/tests/motionStyles.test.js`

**Interfaces:**
- Consumes: CSS variables from `ui-archetypes.css`, `components.css`, `themes.css`.
- Produces:
  - Motion tokens in `:root`: `--ease-out-expo`, `--ease-out-smooth`, `--ease-out-spring`, `--ease-in-quick`, `--dur-press` (`80ms`), `--dur-fast` (`140ms`), `--dur-normal` (`220ms`), `--dur-smooth` (`260ms`), `--dur-layout` (`280ms`).
  - Global `@keyframes`: `ui-panel-reveal`, `ui-panel-reveal-subtle`, `ui-popover-in`, `ui-popover-in-up`, `ui-dialog-in`, `ui-backdrop-in`, `ui-slide-in-right`, `ui-slide-out-right`, `ui-slide-in-left`, `ui-pop-spring`, `ui-tab-enter`.

- [ ] **Step 1: Write failing CSS contract tests in `frontend/tests/motionStyles.test.js`**

Write Node tests reading `frontend/src/main.js`, `frontend/src/styles/motion.css`, `frontend/src/styles/ui-archetypes.css`, `frontend/src/styles/components.css`, and `frontend/src/styles/reader-comfort.css` to assert:
1. `main.js` imports `'./styles/motion.css'` immediately after `'./styles/components.css'`.
2. `motion.css` defines all 11 required `@keyframes` names and every keyframe animates only `opacity` / `transform` (no `width`, `height`, `margin`, `top`, `left` inside any `@keyframes` block) and ends with `transform: none` or `opacity: 0/1`.
3. `ui-archetypes.css` does **not** contain permanent `will-change: transform, width, height;` on `.ui-sliding-indicator`.
4. `components.css` does **not** suppress `.icon-btn:active` with `transform: none;`, while `.icon-btn:hover` retains `transform: none;`.
5. `motion.css` contains tactile press selectors covering `.btn`, `.ai-action-btn`, `.icon-btn`, `.sidebar-nav-item`, `.workspace-tab [role="tab"]`, `.lib-status-tab`, `.rh-tab-btn`, `.lib-detail-more-item`, AND contains internal reveal rules for `.tab-pane.active`, `.lib-detail-panel-section:not(.hidden)`, `.document-workspace-runtime #outline-content:not([hidden])`, `.document-thumbnails:not([hidden])`, `#related-references-panel:not([hidden])`, AND popover/menu reveal rules for `.lib-detail-more-menu:not(.hidden)`, `.provider-picker.open .provider-picker-panel`, `.library-context-menu:not(.hidden)`, `.document-search:not([hidden])`, `.rg-settings-popover:not(.hidden)`, `.p2c-paper-dropdown:not(.hidden)`, `.wb-board-dropdown:not(.hidden)`.
6. `motion.css` contains a `@media (prefers-reduced-motion: reduce)` block disabling spatial transforms and `:active` scale while keeping opacity fades.
7. `reader-comfort.css` animates `#reader-command-dialog[open]` (`ui-dialog-in`) and `#reader-command-dialog[open]::backdrop` (`ui-backdrop-in`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/motionStyles.test.js`
Expected: FAIL (`motion.css` does not exist yet and assertions fail).

- [ ] **Step 3: Create `frontend/src/styles/motion.css` and update `ui-archetypes.css`, `components.css`, `reader-comfort.css`, `main.js`**

- In `frontend/src/styles/ui-archetypes.css`:
  - Update `:root` motion tokens (`--ease-out-expo`, `--ease-out-smooth`, `--ease-out-spring`, `--ease-in-quick`, `--dur-press: 80ms`, `--dur-fast: 140ms`, `--dur-normal: 220ms`, `--dur-smooth: 260ms`, `--dur-layout: 280ms`).
  - Remove `will-change: transform, width, height;` from `.ui-sliding-indicator`.
  - Remove the narrow `:is(.btn, .file-btn, ...):active:not(:disabled)` block (superseded by the comprehensive contract in `motion.css`).
- In `frontend/src/styles/components.css`:
  - Remove `.icon-btn:active { transform: none; }` (keep `.icon-btn:hover { border-color: transparent; transform: none; }`).
- Create `frontend/src/styles/motion.css` with:
  1. All 11 compositor-only `@keyframes` (`ui-panel-reveal`, `ui-panel-reveal-subtle`, `ui-popover-in`, `ui-popover-in-up`, `ui-dialog-in`, `ui-backdrop-in`, `ui-slide-in-right`, `ui-slide-out-right`, `ui-slide-in-left`, `ui-pop-spring`, `ui-tab-enter`, plus `ui-fade-reduced` for reduced-motion opacity feedback).
  2. Unified tactile press transitions & `:active:not(:disabled)` scales:
     - Standard buttons/CTAs (`scale(0.96)`): `.btn`, `.ai-action-btn`, `.file-btn`, `.file-btn-outline`, `.doc-open-btn`, `.doc-restore-btn`, `.lib-detail-open-btn`, `.chat-send-btn`, `.toast-action-btn`, `.notes-open-viewer-btn`.
     - Compact icon & toolbar buttons (`scale(0.90)`): `.icon-btn`, `.sidebar-toggle-btn`, `.workspace-history-nav button`, `.workspace-split-pane-btn`, `.ai-panel-toggle`, `.ai-panel-icon-btn`, `.lib-detail-icon-btn`, `.lib-detail-close-btn`, `.floating-nav-btn`, `.workspace-tab-close`, `.reader-command-close`, `.chat-input-expand-btn`, `.doc-card-fav-btn`, `.notes-fav-btn`.
     - Navigation, tabs & filter chips (`scale(0.97)`): `.sidebar-nav-item`, `.workspace-tab [role="tab"]`, `.lib-status-tab`, `.view-toggle-btn`, `.lib-detail-tab`, `.tab-btn`, `.notes-filter-tab-btn`, `.notes-tab-btn`, `.rh-chip`, `.rh-tab-btn`, `.ai-panel-list-scope button`, `.ai-panel-skill-toggle`, `.document-panel-tabs button`, `.document-outline-tabs button`, `.trans-tab-btn`.
     - Menu & list rows (`scale(0.985)`): `.lib-detail-more-item`, `.ai-panel-list-open`, `.ai-panel-command`, `.document-resource`.
     - Smooth return transition: `transform var(--dur-normal) var(--ease-out-spring)` (and `transition-duration: var(--dur-press)` while `:active`).
  3. Disclosure chevron & switch smooth transitions (`details > summary svg`, `details[open] > summary svg`, `.provider-picker-btn svg`, `.toggle-switch` / checkbox transitions).
  4. Toggle-hidden internal tab content reveals (`ui-panel-reveal-subtle var(--dur-normal) var(--ease-out-expo)`): `.tab-pane.active`, `.lib-detail-panel-section:not(.hidden)`, `.document-workspace-runtime #outline-content:not([hidden])`, `.document-workspace-runtime .document-thumbnails:not([hidden])`, `.document-workspace-runtime #related-references-panel:not([hidden])`.
  5. Floating menus, dropdowns, search bars & popovers (`ui-popover-in 190ms var(--ease-out-expo)` / `ui-popover-in-up 190ms var(--ease-out-expo)`):
     - Downward: `.lib-detail-more-menu:not(.hidden)`, `.provider-picker.open .provider-picker-panel`, `.library-context-menu:not(.hidden)`, `.document-search:not([hidden])`, `.rg-settings-popover:not(.hidden)`, `.rg-search-dropdown:not(.hidden)`, `.p2c-paper-dropdown:not(.hidden)`, `.wb-board-dropdown:not(.hidden)`, `.wb-views-popover:not(.hidden)`.
     - Upward: `.custom-select-picker.open-upward.open .provider-picker-panel`, `.chat-input-footer .provider-picker.open .provider-picker-panel`, `#reader-return:not([hidden])`, `#reader-resume-notice:not([hidden])`.
  6. Modal & toast curve polish: `.modal-overlay` (`transition: opacity 180ms ease`), `.modal-content` / `.primer-content` (`transform: scale(0.965) translateY(8px)`, `transition: transform 240ms var(--ease-out-expo)`), `.toast` (`transition: transform 240ms var(--ease-out-expo), opacity 180ms ease`, hidden transform `translateX(-50%) translateY(16px) scale(0.96)`, `.toast.show` `translateX(-50%) translateY(0) scale(1)`).
  7. `@media (prefers-reduced-motion: reduce)` block replacing all spatial animations with `ui-fade-reduced 110ms ease-out`, resetting `:active` transforms to `none`, and keeping opacity transitions snappy (`110ms ease`).
- In `frontend/src/styles/reader-comfort.css`:
  - Add `animation: ui-dialog-in var(--dur-normal, 220ms) var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1));` on `#reader-command-dialog[open]` and `animation: ui-backdrop-in 180ms ease-out;` on `#reader-command-dialog[open]::backdrop`, plus `transition: background-color var(--dur-fast, 140ms) ease, color var(--dur-fast, 140ms) ease;` on `.reader-command-item`.
- In `frontend/src/main.js`:
  - Add `import './styles/motion.css'` immediately after `import './styles/components.css'`.

- [ ] **Step 4: Run tests and Vite build**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/motionStyles.test.js && npm run build`
Expected: `motionStyles.test.js` PASS and `vite build` succeeds cleanly.

- [ ] **Step 5: Commit**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations
git add frontend/src/styles/motion.css frontend/src/styles/ui-archetypes.css frontend/src/styles/components.css frontend/src/styles/reader-comfort.css frontend/src/main.js frontend/tests/motionStyles.test.js
git commit -m "feat(ui): add centralized motion layer, tokens, and tactile press feedback"
```

---

### Task 3: Workspace top tab bar sliding indicator, FLIP tab open/close/reorder & directional pane reveal

**Files:**
- Modify: `frontend/src/workspaceTabs.js:15-25,315-330,630-665,775-1025`
- Modify: `frontend/src/styles/workspace-tabs.css:20-55,345-415`
- Test: `frontend/tests/workspaceTabsMotion.test.js`

**Interfaces:**
- Consumes from Task 1: `bindSlidingIndicator`, `animateDirectionalReveal`, `flipChildrenMove` from `./interactiveUi.js`.
- Consumes from Task 2: `ui-slide-in-left`, `ui-slide-in-right`, `--ease-out-expo`, `--dur-smooth` from `motion.css`.
- Produces:
  - Exported pure helper `resolveTabSwitchDirection(prevOrder, nextOrder, prevTabId, nextTabId) -> -1 | 0 | 1` in `frontend/src/workspaceTabs.js` (testable directly in Node).
  - Sliding tab indicators on `leftGroup.list` & `rightGroup.list`, FLIP tab open/close/reorder in `render()`, and directional pane reveal in `syncView()`.

- [ ] **Step 1: Write failing tests in `frontend/tests/workspaceTabsMotion.test.js`**

Write tests verifying:
1. `resolveTabSwitchDirection(prevOrder, nextOrder, prevTabId, nextTabId)`:
   - Returns `+1` when moving to a tab at a higher index (`prevIdx < nextIdx`).
   - Returns `-1` when moving to a tab at a lower index (`prevIdx > nextIdx`).
   - Returns `0` when `prevTabId === nextTabId`, when `!prevTabId` (initial mount), or when `prevTabId` was closed and no longer in `nextOrder` (Wait: if `prevTabId` was in `prevOrder` at index `2` and closed, revealing index `1` left of it, `nextIdx` in `prevOrder` is `1 < 2` → `-1`! Checking `prevOrder.indexOf(prevTabId)` vs `prevOrder.indexOf(nextTabId)` when both existed in `prevOrder`, else `nextOrder.indexOf(nextTabId)` vs `prevIdx`, gives natural direction even on close; returns `0` when opening a brand-new tab or when `!prevTabId`!). Specify this exact behavior cleanly and assert all cases.
2. CSS contract check on `frontend/src/styles/workspace-tabs.css`:
   - Defines `.ui-sliding-tab` for both Precision and `body[data-ui-style="editorial"]` styles, unfocused split-group tint (`.workspace-tab-group:not(.focused)`), and `body[data-theme-id]` `--topbar-selected` support.
   - Suppresses static active background on `.workspace-tab-list.ui-sliding-host .workspace-tab.active` and `.pane-active` (including `body[data-theme-id]` selector specificity).
   - Applies `ui-slide-in-left` to `.document-workspace-runtime #outline-sidebar:not(.hidden)` and `ui-slide-in-right` to `.document-workspace-runtime #chat-sidebar:not(.hidden)`.
3. Source structure check on `frontend/src/workspaceTabs.js`:
   - Calls `bindSlidingIndicator` for `leftGroup.list` and `rightGroup.list` with `variant: 'tab'`.
   - Uses `flipChildrenMove` inside `render()` and removes the legacy duplicate drag-drop `item.animate` block.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/workspaceTabsMotion.test.js`
Expected: FAIL (`resolveTabSwitchDirection` not exported, CSS rules missing).

- [ ] **Step 3: Implement workspace tab motion in `frontend/src/workspaceTabs.js` and `frontend/src/styles/workspace-tabs.css`**

- In `frontend/src/workspaceTabs.js`:
  - Import `{ bindSlidingIndicator, animateDirectionalReveal, flipChildrenMove } from './interactiveUi.js'`.
  - Export `resolveTabSwitchDirection(prevOrder, nextOrder, prevTabId, nextTabId)`:
    - If `!prevTabId || !nextTabId || prevTabId === nextTabId`, return `0`.
    - Let `fromIdx = prevOrder.indexOf(prevTabId)` and `toIdxInPrev = prevOrder.indexOf(nextTabId)`.
    - If `fromIdx !== -1 && toIdxInPrev !== -1`, return `toIdxInPrev > fromIdx ? 1 : -1`.
    - Return `0` (newly opened tab fades/glides vertically via `direction: 0`).
  - Bind `bindSlidingIndicator` once on `leftGroup.list` and `rightGroup.list`:
    ```js
    const tabIndicatorOptions = {
      itemSelector: '.workspace-tab',
      variant: 'tab',
      activePredicate: el => el.classList.contains('active') || el.classList.contains('pane-active'),
    }
    const leftTabIndicator = bindSlidingIndicator(leftGroup.list, tabIndicatorOptions)
    const rightTabIndicator = bindSlidingIndicator(rightGroup.list, tabIndicatorOptions)
    ```
  - In `bindTabStripDrag`'s `drop` handler: remove the redundant ad-hoc `positions` / `item.animate` block because `store.reorderTabs` / `store.moveTabToGroup` triggers `render()` synchronously and `render()` handles FLIP cleanly across open, close, and drag-reorder.
  - In `render()`:
    - Wrap `leftGroup.list` and `rightGroup.list` rebuilds with `flipChildrenMove(..., { itemSelector: '.workspace-tab', keyAttr: 'data-tab-id', enterNew: true, duration: 220 })` (preserving scroll offsets right after rebuild), and call `leftTabIndicator?.sync(true)` / `rightTabIndicator?.sync(true)` synchronously right after the DOM rebuild (before paint, preventing any 1-frame missing-indicator flash after `replaceChildren()`).
    - Guard: on first `render()` after scope switch (`start()`), pass `enterNew: false` (or skip FLIP when list was empty, which `flipChildrenMove` already handles via `!prevLefts.size`).
  - In `syncView()`:
    - Track `lastPaneTabs = { single: null, left: null, right: null }` and `lastTabOrders = { single: [], left: [], right: [] }` (reset when switching `scope` in `start()`).
    - Compute current order per pane (`left`/`right` in split mode, `single` otherwise).
    - For each `pane` in `resolvedPanes`:
      - Let `paneKey = currentSplit ? pane.side : 'single'`, `prevId = lastPaneTabs[paneKey]`, `nextId = pane.tab.id`.
      - Only animate when `prevVisible.size > 0 && prevId && prevId !== nextId && !refreshPageIds?.has(nextId)`:
        - Compute `direction = resolveTabSwitchDirection(lastTabOrders[paneKey], currentOrder, prevId, nextId)`.
        - Target element: `pane.tab.kind === 'document' ? frames.get(nextId)?.slot : document.getElementById(\`page-${pane.tab.target}\`)`.
        - Call `animateDirectionalReveal(targetEl, { direction, axis: 'x', distance: 16, duration: 240 })`.
    - Update `lastPaneTabs` and `lastTabOrders` at the end of `syncView()`.
- In `frontend/src/styles/workspace-tabs.css`:
  - Style `.ui-sliding-tab`:
    - Default (Precision): `border-radius: var(--radius-md); background: var(--bg-surface); border: 1px solid var(--border-strong); box-shadow: var(--surface-hairline), var(--shadow-minimal);`
    - Custom theme: `body[data-theme-id] .ui-sliding-tab { background: var(--topbar-selected, var(--bg-surface)); }`
    - Split unfocused pane: `.workspace-tab-groups.is-split .workspace-tab-group:not(.focused) .ui-sliding-tab { background: color-mix(in srgb, var(--bg-surface) 74%, transparent); border-color: var(--border); box-shadow: none; }`
    - Editorial style: `body[data-ui-style="editorial"] .ui-sliding-tab { border-radius: var(--radius-md) var(--radius-md) 0 0; border-bottom-color: transparent; box-shadow: none; }` with `::before` 2px top accent bar (`left: 10px; right: 10px; top: 0; height: 2px; border-radius: 0 0 2px 2px; background: var(--control-accent);`).
  - Suppress duplicate static active/pane-active backgrounds inside `.ui-sliding-host` (including `body[data-theme-id] .workspace-tab-list.ui-sliding-host .workspace-tab.active` and `.workspace-tab.pane-active` and Editorial `::before` on `.workspace-tab.active`).
  - Add entrance animations for document runtime sidebars:
    - `.document-workspace-runtime #outline-sidebar:not(.hidden) { animation: ui-slide-in-left var(--dur-smooth, 260ms) var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1)); }`
    - `.document-workspace-runtime #chat-sidebar:not(.hidden) { animation: ui-slide-in-right var(--dur-smooth, 260ms) var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1)); }`
    - (And disable both inside `@media (prefers-reduced-motion: reduce)` with opacity-only fallback.)

- [ ] **Step 4: Run tests and build**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/workspaceTabsMotion.test.js && npm run test:unit && npm run build`
Expected: PASS and clean build.

- [ ] **Step 5: Commit**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations
git add frontend/src/workspaceTabs.js frontend/src/styles/workspace-tabs.css frontend/tests/workspaceTabsMotion.test.js
git commit -m "feat(ui): add sliding indicator, FLIP tab strip, and directional tab transitions"
```

---

### Task 4: Left sidebar vertical sliding indicator & favorite star spring pop

**Files:**
- Modify: `frontend/src/main.js:70-75,8477-8495,11317-11330,11575-11585`
- Modify: `frontend/src/styles/shell.css:8-145,195-215`
- Test: `frontend/tests/motionStyles.test.js` (extend with sidebar & theme contract tests)

**Interfaces:**
- Consumes from Task 1: `bindSlidingIndicator`, `pulseIconPop` from `./interactiveUi.js`.
- Consumes from Task 2: `--ease-out-expo`, `--dur-normal`, `ui-panel-reveal` from `motion.css`.

- [ ] **Step 1: Add failing assertions to `frontend/tests/motionStyles.test.js`**

Add tests checking:
1. `shell.css` defines `.ui-sliding-sidebar`, handles `body[data-theme-id] .ui-sliding-sidebar` (`var(--sidebar-selected)`), suppresses static active background on `.app-sidebar-nav.ui-sliding-host .sidebar-nav-item.active` (including `body[data-theme-id]` specificity), sets `--sidebar-transition: width 260ms var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1))`, and scopes CSS `.workspace-page.active` reveal to `body:not(.has-tab-workspace)`.
2. `shell.css` leaves `.sidebar-tooltip` untouched (still `position: absolute; left: calc(100% + 10px);`).
3. `main.js` binds `bindSlidingIndicator(sidebarNav, { itemSelector: '.sidebar-nav-item', variant: 'sidebar' })` and calls `pulseIconPop` on favorite star toggle-on (`if (nowFav) pulseIconPop(...)`).

- [ ] **Step 2: Run test to verify new assertions fail**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/motionStyles.test.js`
Expected: FAIL on the new sidebar / favorite-pop assertions.

- [ ] **Step 3: Implement sidebar sliding indicator & favorite star pop in `frontend/src/main.js` and `frontend/src/styles/shell.css`**

- In `frontend/src/main.js`:
  - Add `pulseIconPop` to the import from `./interactiveUi.js`.
  - Right after attaching click listeners on `sidebarNav` (~line 8490), call:
    `bindSlidingIndicator(sidebarNav, { itemSelector: '.sidebar-nav-item', variant: 'sidebar' })`
  - Inside card `.doc-card-fav-btn` click handler (~line 11321): when `nowFav` is true, call `pulseIconPop(favBtn.querySelector('svg') || favBtn)`.
  - Inside `#lib-detail-fav-btn` click handler (~line 11577): when `nowFav` is true, call `pulseIconPop($('lib-detail-fav-btn')?.querySelector('svg') || $('lib-detail-fav-btn'))`.
- In `frontend/src/styles/shell.css`:
  - Update `--sidebar-transition: width 260ms var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1));`.
  - Add `.ui-sliding-sidebar` styling:
    - `border-radius: var(--radius-md); background: var(--bg-elevated); border: 1px solid var(--border-strong); box-shadow: var(--surface-hairline);`
    - `body[data-theme-id] .ui-sliding-sidebar { background: var(--sidebar-selected, var(--bg-elevated)); }`
    - Suppress duplicate static active background:
      `.app-sidebar-nav.ui-sliding-host .sidebar-nav-item.active, body[data-theme-id] .app-sidebar-nav.ui-sliding-host .sidebar-nav-item.active { background: transparent; border-color: transparent; box-shadow: none; }`
  - Add non-tab-workspace fallback page reveal:
    `body:not(.has-tab-workspace) .workspace-page.active { animation: ui-panel-reveal var(--dur-normal, 220ms) var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1)); }`
  - Leave `.sidebar-tooltip` untouched.

- [ ] **Step 4: Run tests and build**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/motionStyles.test.js && npm run test:unit && npm run build`
Expected: PASS and clean build.

- [ ] **Step 5: Commit**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations
git add frontend/src/main.js frontend/src/styles/shell.css frontend/tests/motionStyles.test.js
git commit -m "feat(ui): add vertical sidebar sliding pill and favorite star pop"
```

---

### Task 5: Shared-container internal tab reveals (`documentWorkspaceRuntime.js` & `pages/notesPage.js`)

**Files:**
- Modify: `frontend/src/documentWorkspaceRuntime.js:1-15,230-255`
- Modify: `frontend/src/pages/notesPage.js:18-30,619-676,725-765`
- Test: `frontend/tests/notesSubtabMotion.test.js`

**Interfaces:**
- Consumes from Task 1: `animateDirectionalReveal`, `pulseIconPop` from `./interactiveUi.js` / `../interactiveUi.js`.
- Produces:
  - Exported pure helper `notesSubtabDirection(prevKey, nextKey) -> -1 | 0 | 1` in `frontend/src/pages/notesPage.js`.
  - Preserved `.notes-tabs` DOM across subtab clicks on the same paper so the existing `bindSlidingIndicator` slides smoothly while `.notes-tab-content` performs a directional reveal.

- [ ] **Step 1: Write failing tests in `frontend/tests/notesSubtabMotion.test.js`**

Write tests verifying:
1. `notesSubtabDirection(prevKey, nextKey)` returns `+1` when switching to a later subtab in `SUBTABS` (e.g., `summary` → `all` or `all` → `memo`), `-1` when switching left (`memo` → `all`), and `0` when identical or unknown.
2. Source contract check on `frontend/src/pages/notesPage.js`: clicking `.notes-tab-btn` updates active button state and `.notes-tab-content` in place when the same paper's `.notes-tabs` is already mounted (without replacing `detailEl.innerHTML`), calls `animateDirectionalReveal`, and calls `pulseIconPop` when toggling favorite ON.
3. Source contract check on `frontend/src/documentWorkspaceRuntime.js`: `setPanel(next)` checks `next !== panel` and invokes `animateDirectionalReveal(list, ...)` with direction `+1` (`annotations`) / `-1` (`notes`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/notesSubtabMotion.test.js`
Expected: FAIL (`notesSubtabDirection` not exported, source checks fail).

- [ ] **Step 3: Implement `documentWorkspaceRuntime.js` and `pages/notesPage.js` updates**

- In `frontend/src/documentWorkspaceRuntime.js`:
  - Import `animateDirectionalReveal` alongside `enableAutoAnimate, bindSlidingIndicator` from `./interactiveUi.js`.
  - In `setPanel(next)`:
    - Capture `const changed = panel !== next` before `panel = next`.
    - After `showResources()`, if `changed`, call `animateDirectionalReveal(list, { direction: next === 'annotations' ? 1 : -1, axis: 'x', distance: 10, duration: 200 })`.
- In `frontend/src/pages/notesPage.js`:
  - Import `animateDirectionalReveal, pulseIconPop` alongside `bindSlidingIndicator, enableAutoAnimate` from `../interactiveUi.js`.
  - Export `notesSubtabDirection(prevKey, nextKey)` computing index order across `SUBTABS`.
  - Tag `detailEl.dataset.renderedDocId = entry.doc.id` inside `renderDetail(root)` (and delete it on empty state).
  - Add helper `updateDetailSubtab(root, prevSubtab)`:
    - Find `detailEl`, `entry`, `.notes-tabs`, `.notes-tab-content`. If `!entry || detailEl.dataset.renderedDocId !== entry.doc.id || !tabsEl || !contentEl`, fall back to `renderDetail(root)`.
    - Otherwise toggle `.active` on `.notes-tab-btn` matching `activeSubtab` (which triggers the already-bound `bindSlidingIndicator` MutationObserver so the underline glides smoothly!).
    - Replace `contentEl.innerHTML = renderTabContent(entry)`, run `applyKatexToElement(contentEl)`, `enableAutoAnimate(contentEl.querySelector('.notes-card-list'))`, `animateDirectionalReveal(contentEl, { direction: notesSubtabDirection(prevSubtab, activeSubtab), axis: 'x', distance: 12, duration: 210 })`, `showBriefVisual(root)`, `if (activeSubtab === 'summary') ensureSummaryLoaded(root, entry.doc.id)`, and `emitAiContext()`.
  - In `.notes-tab-btn` click handler (~line 749): save `const prev = activeSubtab; activeSubtab = key; updateDetailSubtab(root, prev)`.
  - In `.notes-fav-btn` click handler (~line 725): when `nowFav` is true, after syncing UI, pulse the active favorite button icon via `pulseIconPop` (targeting the visible `.notes-fav-btn[data-fav-doc-id="..."] svg`).

- [ ] **Step 4: Run tests and build**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/notesSubtabMotion.test.js && npm run test:unit && npm run build`
Expected: PASS and clean build.

- [ ] **Step 5: Commit**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations
git add frontend/src/documentWorkspaceRuntime.js frontend/src/pages/notesPage.js frontend/tests/notesSubtabMotion.test.js
git commit -m "feat(ui): add directional tab reveals in reader panel and notes subtabs"
```

---

### Task 6: Global AI panel compositor-only slide-in & interruptible close + full verification

**Files:**
- Modify: `frontend/src/aiPanel/aiPanel.js:20-35,205-255,420-435,1148-1245,1308-1318`
- Modify: `frontend/src/styles/ai-panel.css:1-85,175-205`
- Test: `frontend/tests/aiPanelMotion.test.js`

**Interfaces:**
- Consumes from Task 1: `prefersReducedMotion` from `../interactiveUi.js`.
- Consumes from Task 2: `ui-slide-in-right`, `ui-slide-out-right`, `ui-panel-reveal-subtle`, `ui-popover-in-up`, `--ease-out-expo`, `--ease-in-quick`, `--dur-smooth` from `motion.css`.
- Produces:
  - Exported controller helper `createPanelVisibilityController({ root, inline, onOpenStateChange, reducedMotion, canAnimate, setTimer, clearTimer, closeFallbackMs }) -> { isOpen(): boolean, setOpen(next: boolean, opts?: { immediate?: boolean }): void, destroy(): void }` handling open, animated close, mid-close reopen cancellation, and immediate close (`suspend(true)` / reduced motion / Node env).

- [ ] **Step 1: Write failing tests in `frontend/tests/aiPanelMotion.test.js`**

Write tests verifying:
1. **Open:** `setOpen(true)` sets `root.hidden = false`, removes `.is-closing`, reports `isOpen() === true`, and calls `onOpenStateChange(true)`.
2. **Animated close (motion enabled):** `setOpen(false)` immediately calls `onOpenStateChange(false)` (removing `body.ai-panel-open` with zero blank gap), sets `isOpen() === false`, adds `.is-closing` while keeping `root.hidden === false`, and hides `root.hidden = true` + removes `.is-closing` when `animationend` fires OR when the `210ms` safety fallback timer fires.
3. **Mid-close reopen interruption (Review Focus #1):** Calling `setOpen(false)` followed immediately by `setOpen(true)` before the timer/animation finishes cancels the pending close timer, removes `.is-closing`, keeps `root.hidden === false` and `isOpen() === true`, and letting the old duration elapse never hides the panel.
4. **Immediate close (`suspend(true)`, `prefersReducedMotion() === true`, or non-browser env):** `setOpen(false, { immediate: true })` (or when `prefersReducedMotion()` returns `true`) synchronously sets `root.hidden = true`, removes `.is-closing`, cancels any timer, and schedules no fallback timer.
5. **CSS contract check on `frontend/src/styles/ai-panel.css`:**
   - Animates `.ai-panel:not([hidden]):not(.ai-panel--inline)` with `ui-slide-in-right` and `.ai-panel.is-closing:not(.ai-panel--inline)` with `ui-slide-out-right` + `pointer-events: none` + `box-shadow: var(--shadow-floating)`.
   - Does **not** animate `margin-right` on `#workspace-tab-panel`.
   - Animates `.ai-panel-list:not([hidden])` (`ui-panel-reveal-subtle`) and `.ai-panel-commands:not([hidden])` (`ui-popover-in-up`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/aiPanelMotion.test.js`
Expected: FAIL (`createPanelVisibilityController` not exported, CSS assertions fail).

- [ ] **Step 3: Implement `createPanelVisibilityController`, wire `aiPanel.js`, and update `ai-panel.css`**

- In `frontend/src/aiPanel/aiPanel.js`:
  - Import `{ prefersReducedMotion } from '../interactiveUi.js'`.
  - Export `createPanelVisibilityController({ root, inline = false, onOpenStateChange = () => {}, reducedMotion = prefersReducedMotion, canAnimate = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function', setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = id => clearTimeout(id), closeFallbackMs = 210 })`:
    - Tracks `let open = Boolean(inline)`, `let closeTimer = null`, `let onAnimEnd = null`.
    - `clearPendingClose()` clears `closeTimer`, removes `animationend` listener if attached, removes `.is-closing`.
    - `isOpen()` returns `open`.
    - `setOpen(next, { immediate = false } = {})`:
      - If `inline`, `next = true`.
      - If `next`: `clearPendingClose()`, `open = true`, `root.hidden = false`, `onOpenStateChange(true)`.
      - If `!next`:
        - `const wasVisible = !root.hidden`
        - `open = false`, `onOpenStateChange(false)`.
        - If `!wasVisible || immediate || reducedMotion() || !canAnimate()`: `clearPendingClose()`, `root.hidden = true`, return.
        - Otherwise: `clearPendingClose()`, `root.classList.add('is-closing')`, finalize on `animationend` (filtered to `event.target === root`) or `closeFallbackMs` timer → `clearPendingClose(); root.hidden = true`.
    - `destroy()` runs `clearPendingClose()`.
  - Wire `visibility = createPanelVisibilityController(...)` in `installAiPanel`:
    - `onOpenStateChange(isOpen)` runs `if (!inline) { if (isOpen) placeBelowTopbar(); document.body.classList.toggle('ai-panel-open', isOpen) }` and `toggleButton.setAttribute('aria-expanded', String(isOpen))`.
    - Replace raw `!root.hidden` checks in `renderThread`, `resize`, `focusTarget`, `showCurrent`, `suspend`, `toggle`, and store updates with `visibility.isOpen()`.
    - In `suspend(on)`: `if (on) { reopen = visibility.isOpen(); setOpen(false, { immediate: true }) } else if (reopen) setOpen(true)`.
    - In `toggle()`: `if (!suspended) setOpen(!visibility.isOpen())`.
- In `frontend/src/styles/ai-panel.css`:
  - Add `.ai-panel:not([hidden]):not(.ai-panel--inline)` entrance (`animation: ui-slide-in-right var(--dur-smooth, 260ms) var(--ease-out-expo, cubic-bezier(0.16, 1, 0.3, 1));`).
  - Add `.ai-panel.is-closing:not(.ai-panel--inline)` exit (`animation: ui-slide-out-right 180ms var(--ease-in-quick, cubic-bezier(0.4, 0, 1, 1)) forwards; pointer-events: none; box-shadow: var(--shadow-floating);`).
  - Keep `@media (min-width: 1024px) { body.ai-panel-open #workspace-tab-panel { margin-right: var(--ai-panel-width, 400px); } }` with **no** transition on `margin-right`.
  - Add entrance keyframes on `.ai-panel-list:not([hidden])` (`ui-panel-reveal-subtle`) and `.ai-panel-commands:not([hidden])` (`ui-popover-in-up`).
  - Add `@media (prefers-reduced-motion: reduce)` overrides for `.ai-panel`, `.ai-panel-list`, `.ai-panel-commands`.

- [ ] **Step 4: Run all unit tests & build**

Run: `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && node --test tests/aiPanelMotion.test.js && npm run test:unit && npm run build`
Expected: All unit tests PASS and Vite production build succeeds.

- [ ] **Step 5: Commit Task 6**

```bash
cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations
git add frontend/src/aiPanel/aiPanel.js frontend/src/styles/ai-panel.css frontend/tests/aiPanelMotion.test.js
git commit -m "feat(ui): add compositor-only AI panel slide transitions with interruptible close"
```

- [ ] **Step 6: Run Playwright E2E regression tests & live motion verification (`impeccable`)**

1. Run relevant Playwright E2E tests covering workspace tabs, split view, sidebar navigation, document modes, AI panel, command search, settings modal, and library detail panel:
   `cd /home/ubuntu/programming/projects/EasyPaper/worktrees/feature-smooth-ui-animations/frontend && npx playwright test tests/e2e/workspace-tabs.spec.js tests/e2e/document-modes.spec.js` (plus any AI panel / library / notes E2E specs present).
2. Run `impeccable motion-capture` (normal and `--reduced-motion`) against a live dev server on key transitions (workspace tab switch, sidebar nav switch, AI panel open & close, settings tab switch) and dispatch `impeccable-motion-reviewer` per `impeccable/reference/animate.md`; resolve any material fixes found and re-verify before reporting completion.
