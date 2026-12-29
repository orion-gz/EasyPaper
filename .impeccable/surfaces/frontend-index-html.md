---
version: 1
slug: "frontend-index-html"
primary_target: "frontend/index.html"
related_targets: []
---

# EasyPaper Workspace App (frontend/index.html)

Scope: Full EasyPaper web and desktop application UI across login, workspace shell, dashboard, library, PDF/translation reader, AI panel, research graph, notes, reading history, whiteboard, Paper2Code, writing assistant, and modals. Mode: Operate.

Audience: Individual researchers and students reading academic PDFs and general documents for long focused sessions in Korean, English, Japanese, and Chinese. Job: Organize papers, read source and sentence-aligned translation side by side, annotate, and query document-grounded AI without visual fatigue. Constraints: preserve all 32 custom theme presets, dual precision/editorial typography modes, 4 locales, desktop/web/mobile responsiveness, and all existing functionality and tests.

## Direction contract

THESIS: EasyPaper is a quiet Floating Sheet & Canvas workspace where a calm recessed outer shell frames a single crisp elevated reading or working sheet, refusing purple-indigo glassmorphism, AI sparkle icons, equal-box SaaS dashboards, and quadruple-stacked viewer headers.

OWN-WORLD: Architectural stone shell (#F1F1EE light / #0E0F11 dark) framing pure paper or matte charcoal work sheets (#FFFFFF / #151619) with hairline dividers at 8-14% ink and one deep archival indigo signal (#264B8A / #6B96E6) reserved strictly for active reading sync, progress, and focus; primary actions use high-contrast monochrome ink on sheet. Pretendard Variable for UI/CJK reading with JetBrains Mono for tabular metadata, 4px grid, nested 6/8/12/14px radii, and unified 1.65px Lucide line icons without sparkles.

STORY: The user lands on a calm asymmetric workspace sheet, resumes an active paper immediately from the hero shelf or scans a streamlined single-bar library of cover-led cards, opens facing PDF and translation sheets with zero box-in-box chrome, reads without a blocking bottom bar, and invokes document-grounded AI in a docked typographic inspector.

FIRST VIEWPORT: Recessed stone/charcoal outer shell with a slim collapsible left rail (56px collapsed / 224px expanded) and 44px tab strip enclosing one 14px-rounded elevated work sheet. On the dashboard, an asymmetric 60/40 top band leads with Continue Reading beside compact hairline metrics, followed by a wide 16-week activity panel beside a narrow editorial insights list; on the viewer, a flush 42px hairline document bar sits above twin PDF and translation sheets with a low-profile pill HUD over generous bottom clearance.

FORM: Floating Sheet & Canvas (Option B locked by user; grounded Operate architecture refined from candidate 7, seed:d427a7835424a9e5). Signature interaction: synchronized sentence-alignment highlight across facing PDF and translation sheets paired with a single floating work sheet rising cleanly from the recessed shell. Motion: unified cubic-bezier(0.22, 1, 0.36, 1) 140-200ms state transitions on explicit properties only; zero cursor spotlights, zero SVG noise, zero hover scaling on cards.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
