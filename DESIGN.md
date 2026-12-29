---
name: EasyPaper
description: Quiet multi-layout research reading and AI translation workspace with Morphing Floating Dock (default), Classic Sheet, Arc Spatial Rail, and Minimal UI modes
colors:
  shell-stone: "#f1f1ee"
  paper-sheet: "#ffffff"
  elevated-stone: "#f6f6f3"
  hover-stone: "#eaeae4"
  ink-primary: "#17181a"
  ink-secondary: "#52565e"
  ink-muted: "#6e737d"
  charcoal-shell: "#0e0f11"
  charcoal-sheet: "#15171a"
  charcoal-elevated: "#1d2025"
  charcoal-hover: "#252930"
  dark-ink-primary: "#eceef0"
  dark-ink-secondary: "#9ea4ae"
  dark-ink-muted: "#848b96"
  archival-indigo: "#264b8a"
  archival-indigo-dark: "#6b96e6"
  semantic-success: "#15803d"
  semantic-success-dark: "#4cc38a"
  semantic-warning: "#b45309"
  semantic-warning-dark: "#e5a93c"
  semantic-error: "#dc2626"
  semantic-error-dark: "#e55353"
typography:
  display:
    fontFamily: "Pretendard Variable, Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Pretendard Variable, Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 600
    lineHeight: 1.35
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Pretendard Variable, Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Pretendard Variable, Pretendard, -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.84
    letterSpacing: "0em"
  editorial:
    fontFamily: "Source Serif 4 Variable, Noto Serif KR Variable, Georgia, serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.88
    letterSpacing: "0em"
  label:
    fontFamily: "JetBrains Mono Variable, JetBrains Mono, ui-monospace, monospace"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: "0em"
rounded:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "14px"
  bento: "16px"
  canvas: "18px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "36px"
components:
  button-primary-light:
    backgroundColor: "{colors.ink-primary}"
    textColor: "{colors.paper-sheet}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-primary-dark:
    backgroundColor: "{colors.dark-ink-primary}"
    textColor: "{colors.charcoal-shell}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  dock-pill-light:
    backgroundColor: "{colors.paper-sheet}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.pill}"
    padding: "4px"
  dock-pill-dark:
    backgroundColor: "{colors.charcoal-sheet}"
    textColor: "{colors.dark-ink-primary}"
    rounded: "{rounded.pill}"
    padding: "4px"
  work-sheet-light:
    backgroundColor: "{colors.paper-sheet}"
    textColor: "{colors.ink-primary}"
    rounded: "{rounded.xl}"
    padding: "24px"
  work-sheet-dark:
    backgroundColor: "{colors.charcoal-sheet}"
    textColor: "{colors.dark-ink-primary}"
    rounded: "{rounded.xl}"
    padding: "24px"
---

# Design System: EasyPaper

## Overview

**Creative North Star: "The Quiet Study Desk"**

EasyPaper is a long-session academic reading, aligned translation, and document-grounded AI workspace. Its visual system treats the reading surface as calm architectural paper rather than a promotional dashboard: low-chroma stone and matte charcoal outer shells frame crisp work sheets, keeping chrome quiet so dense technical prose, mathematical notation, figures, and bilingual sentence alignment carry the entire visual weight.

The workspace defaults to the **Morphing Floating Dock (`dock`)** layout and supports live switching across four topologies (`dock`, `classic`, `arc`, `minimal`) from **Settings → General**, sharing one token grammar, 32 custom theme presets, dual `precision` (sans) and `editorial` (serif) reading archetypes, and 4 localized scripts (`ko`, `en`, `ja`, `zh-Hans`). Purple-indigo glassmorphism, AI sparkle feature icons, cursor spotlights, synthetic paper grain, and bounce easing are explicitly refused, while EasyPaper's original document-and-sparkle brand emblem is preserved on brand marks.

**Key Characteristics:**
- Neutral architectural shells paired with crisp paper/charcoal work sheets and hairline dividers
- Single restrained archival indigo signal reserved strictly for active reading sync, progress, and focus states
- High-contrast monochrome ink primary buttons across light and dark modes
- Four switchable chrome topologies managed via Settings → General: Morphing Floating Dock (default), Classic Sheet, Arc Spatial Rail, and Minimal UI, each with a cohesive Settings modal layout
- Unified `1.65px` Lucide line icon discipline across product chrome and AI tools, paired with the original EasyPaper sparkle document brand logo

## Colors

EasyPaper uses an almost completely achromatic architectural surface ladder paired with one calm archival indigo accent.

### Primary
- **Archival Indigo** (`#264b8a` light / `#6b96e6` dark): Used exclusively for synchronized sentence highlights, reading progress fills, activity heatmap intensity steps, active translation tab underlines, and keyboard focus rings.

### Neutral
- **Shell Stone & Charcoal** (`#f1f1ee` light / `#0e0f11` dark; `#f5f5f7` / `#09090b` in Dock mode): Recessed outer workspace canvas and navigation rail.
- **Paper Sheet & Matte Charcoal** (`#ffffff` light / `#15171a` dark): Primary reading and working sheet background.
- **Elevated Stone & Slate** (`#f6f6f3` light / `#1d2025` dark): Bento cards, input fields, cover stages, and segmented control tracks.
- **Ink Ladder** (`#17181a` / `#52565e` / `#6e737d` light; `#eceef0` / `#9ea4ae` / `#848b96` dark): Primary prose, secondary metadata, and muted captions meeting ≥4.5:1 body contrast.
- **Hairline Borders** (`rgba(23, 24, 26, 0.08–0.14)` light / `rgba(236, 238, 240, 0.08–0.14)` dark): Structural division between regions, cards, and facing sheets.

### Named Rules
**The One-Signal Rule.** Archival Indigo stays under 10% of any screen and never floods primary CTA buttons on default EasyPaper themes; primary actions use solid monochrome ink (`#17181a` on light, `#eceef0` on dark) so active sentence highlights remain unmistakably legible.

**The Preset Integrity Rule.** All layout and component styles resolve through CSS custom properties (`--bg-base`, `--bg-surface`, `--control-accent`, `--ink-btn-bg`) so all 32 built-in and user-imported custom theme presets remain faithful.

## Typography

**Display & UI Font:** Pretendard Variable (fallback: Pretendard, system-ui, sans-serif; script-safe Hiragino/Noto/PingFang stacks via `:lang()`)
**Editorial Reading Font:** Source Serif 4 Variable + Noto Serif KR Variable (when `data-ui-style="editorial"` is selected)
**Tabular Metadata & Code Font:** JetBrains Mono Variable (fallback: JetBrains Mono, ui-monospace)

**Character:** Calm geometric clarity for Korean and Latin research UI paired with crisp tabular monospace numerals for page counts, reading percentages, zoom levels, and KPI figures.

### Hierarchy
- **Display** (`700`, `22px`, `line-height: 1.3`, `-0.025em`): Page titles and Spotlight Hero paper titles in Bento/Dock modes.
- **Headline** (`600`, `17px–21px`, `line-height: 1.35`, `-0.015em`): Login titles, modal headers, and card lead titles.
- **Title** (`600`, `13px–14px`, `line-height: 1.4`, `-0.01em`): Section headings, library paper titles, and viewer document titles.
- **Body / Reading** (`400`, `15px`, `line-height: 1.84`, `0em`): Bilingual translation body text with `:lang(ko) { word-break: keep-all; overflow-wrap: anywhere; }` and `line-break: strict` for Japanese/Chinese.
- **Label / Tabular** (`500`, `11px–12px`, `font-variant-numeric: tabular-nums`): KPI figures, page/zoom counters (`1 / 2`, `68%`), dates, and heatmap ticks in JetBrains Mono.

### Named Rules
**The Zero-CJK-Italic Rule.** Korean, Japanese, and Chinese empty states, placeholders, and helper captions never use `font-style: italic`; de-emphasis comes from muted ink and size alone.

## Layout

EasyPaper operates on a `4px` spacing grid across four live-switchable workspace topologies controlled from **Settings → General (`#setting-ui-layout`)** and synced into viewer iframes:

1. **Floating Dock (`dock`, Default)**: No left sidebar (`100%` full-bleed canvas with `18px`-rounded sheet). With `0` open document tabs, navigation rests as a centered frosted Text Pill Dock (`홈 · 라이브러리 · 노트 · 그래프 · 스튜디오`). Opening any paper triggers a staggered morph: text labels collapse, `1.65px` icons appear, and the cluster glides left into `34×34px` floating circular icon buttons while a **Pill Tab Capsule** springs open **immediately to the right of the floating buttons** (`13px` rhythm) for document tabs and split views.
2. **Classic (`classic`)**: Collapsible left rail (`224px` expanded / `58px` collapsed; slide-over drawer at `<= 640px`) + `44px` top tab bar framing one `14px`-rounded floating work sheet. Dashboard uses hairline-divided asymmetric bands directly on the sheet.
3. **Arc Rail (`arc`)**: Top horizontal tab bar collapses (`0px` desktop), giving `+44px` vertical canvas height. A `240px` unified left rail houses the `⌘K` Quick Jump bar, a vertical `열린 문서` (Open Documents) list, grouped `읽기` / `스튜디오` navigation, and footer AI/Settings controls.
4. **Minimal UI (`minimal`)**: Focused library-and-document-only mode (`body.minimal-ui`), overriding layout chrome cleanly so only the library, open paper tabs, and essential topbar actions remain visible.

Both `dock` and `arc` upgrade internal content surfaces to a **Spotlight Bento Dashboard** (6-column KPI ribbon + hero card + tonal Bento grid), **Gallery Library** (underline tabs + borderless portrait cover stages with hover-revealed open actions), and **Seamless Spread Viewer**.

## Elevation & Depth

EasyPaper separates surfaces through **tonal stepping + single elevation**: flat structural cards and sheets use `1px` hairline borders with zero drop shadow (`box-shadow: none`), while genuinely floating overlays (menus, popovers, the viewer pill HUD, and morphed floating dock buttons) rely on soft layered shadows without heavy borders.

### Shadow Vocabulary
- **Floating Pill Shadow (Light)**: `0 6px 20px -6px rgba(16, 17, 20, 0.11), 0 1px 3px rgba(16, 17, 20, 0.06)` — Used on the Floating Dock capsule and viewer reading HUD.
- **Floating Pill Shadow (Dark)**: `0 8px 24px -6px rgba(0, 0, 0, 0.52), 0 1px 3px rgba(0, 0, 0, 0.34)` — Used on dark-mode floating overlays.
- **Floating Button Shadow**: `0 6px 18px -5px rgba(16, 17, 20, 0.15), 0 1px 3px rgba(16, 17, 20, 0.07)` — Used on the `34×34px` circular floating dock navigation buttons when morphed.

### Named Rules
**The Single-Elevation Rule.** Declare elevation once per surface: hairline border on grounded sheets/cards, or soft ambient shadow on floating overlays—never a thick border stacked over a wide soft shadow ("ghost card").

## Shapes

Nested concentric radii preserve visual harmony across container depths:
- **Micro chips & heatmap cells** (`3px–4px`, `--radius-xs`)
- **Inline controls, tags, thumbnails** (`6px`, `--radius-sm`)
- **Buttons, inputs, rail tiles, tabs** (`8px`, `--radius-md`)
- **Cards, modals, reading sheets** (`10px–14px`, `--radius-lg` / `--radius-xl`)
- **Bento cards & full-bleed Dock canvas** (`16px–18px`)
- **Floating Dock capsules, circular icon buttons, viewer reading HUD, primary Dock CTAs** (`999px`)

## Components

### Primary & Secondary Buttons
- **Shape:** Gently rounded (`8px`) in Classic/Arc; full capsule (`999px`) for Dock hero/upload actions.
- **Primary:** Monochrome ink (`#17181a` light / `#eceef0` dark) with inverted crisp foreground; gentle `scale(0.98)` tactile press.
- **Secondary / Ghost:** Hairline border (`1px solid var(--border-strong)`) or borderless hover fill (`var(--bg-hover)`).

### Morphing Floating Dock (Signature Component)
- **Resting State:** Centered frosted pill (`border-radius: 999px`, `backdrop-filter: blur(16px)`) with crisp text labels (`홈 · 라이브러리 · 노트 · 그래프 · 스튜디오`).
- **Morphed State (1+ open documents):** Outer capsule dissolves while items glide left (`480ms cubic-bezier(0.22, 1, 0.36, 1)`, `28ms` stagger) into `34×34px` floating circular icon buttons with hover lift and bottom tooltips; document tabs spring into a Pill Tab Capsule positioned **immediately to the right** of the 5 floating buttons (`460ms cubic-bezier(0.22, 1, 0.36, 1)`).

### Layout-Matched Settings Modal & Unified Layout Selector
- **Unified Control:** **Settings → General (`#setting-ui-layout`)** consolidates `Floating Dock (Default)`, `Classic (Sidebar)`, `Arc Rail`, and `Minimal UI` into a single dropdown with live preview descriptions—keeping workspace topbars and rails clutter-free.
- **Floating Dock Settings:** `22px` squircle modal (`backdrop-filter: blur(8px)`) replacing the left sidebar with a grouped horizontal pill-capsule category bar, Bento `14px` setting cards, and `999px` pill CTAs.
- **Arc Rail Settings:** Recessed outer `var(--bg-base)` frame with tinted active navigation pills framing a `14px`-rounded right work sheet.
- **Classic Settings:** Crisp `14px` sheet with vertical sidebar and hairline-divided rows.

### Library Cover Cards
- **Classic:** Elevated card with portrait cover stage (`142px`), dimmed dark-mode specimen pages (`brightness(0.84)`), hover-revealed favorite/selection controls, monospace date/page metadata, and `3px` progress track.
- **Dock & Arc:** Borderless gallery cards with tall `176px` portrait cover stages, subtle `-3px` hover lift, and hover-revealed capsule Open button.

### Floating Reading HUD
- **Style:** Low-profile `40px`-tall borderless pill (`999px`) centered over generous `96px–112px` bottom scroll clearance with JetBrains Mono page/zoom indicators (`1 / 2`, `68%`) and frosted translucency in Dock/Arc modes.

## Do's and Don'ts

### Do:
- **Do** use `cubic-bezier(0.22, 1, 0.36, 1)` on explicit CSS properties (`transform`, `opacity`, `background-color`, `border-color`, `left`) and respect `prefers-reduced-motion: reduce`.
- **Do** render tabular counts, percentages, page indices, and zoom readouts in `JetBrains Mono` with `font-variant-numeric: tabular-nums`.
- **Do** theme browser-native surfaces (`accent-color: var(--control-accent)`, `caret-color`, `scrollbar-color`, `::selection`).
- **Do** keep all inline and library icons on a consistent `1.65px` stroke weight.

### Don't:
- **Don't** introduce AI sparkle icons on AI chat/feature buttons (reserve the sparkle document mark strictly for the EasyPaper brand logo), purple-indigo neon glows, gradient text, SVG noise grain overlays, or cursor-following card spotlights.
- **Don't** use `transition: all` or overshoot bounce curves (`cubic-bezier(..., 1.56, ...)`).
- **Don't** nest bordered rounded sub-cards inside already-bordered cards without deliberate Bento surface separation.
- **Don't** hard-code theme colors that bypass CSS custom properties and break the 32 built-in/custom theme presets.
