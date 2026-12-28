# Update onboarding (what's new tour)

## Intent

Existing users don't learn about features that ship after their first run. A short dialog introduces the new
features of the current release. This is version 5 of the tour:

- Version 1 (1.7.0): whiteboard, research graph, Paper2Code.
- Version 2 (1.7.0): global AI assistant panel.
- Version 3 (1.7.1): AI answers with interactive widgets (A2UI), AI explanations of figures, tables and equations
  (now a version 4 slide), and a list of smaller improvements.
- Version 4 (1.7.2): paper briefings with an at-a-glance picture, text search and questions across the
  library, the writing assistant, AI-ranked related work in the reader sidebar, citation copy and export (BibTeX,
  Overleaf `\cite{}`, Obsidian), two-way Zotero sync, and two lists of smaller improvements: reading and translation
  (equations in translations, scanned PDFs, Source-Only reading, a personal glossary, Japanese and Chinese interface),
  and AI and organizing (live CLI answers, clearer AI errors, richer AI visuals, new models, user tags and document
  notes, faster pages). The AI explanations slide moved here from version 3 with a new recording, because an equation
  is now explained with a click.
- Version 5 (1.7.3, not released yet): the `/` skill list with visuals in a chosen format, faster zoom, formulas that
  react as one piece, link strength in the research graph, and one list of smaller improvements to PDF parsing and AI
  answers. Features that land before the 1.7.3 release join this version instead of starting a new one.

Each feature gets one slide with a looping demo recorded from the real app. The smaller improvements share
slides with a short text list and no video. Changes that are hard to explain simply are left out of it.

## Decisions

- **Demo medium: screen recordings of the real UI.** The first version used hand-drawn code animations. They
  were replaced because they did not look like the app, and the owner wanted the demos to show the actual
  screens.
  - `frontend/scripts/record-update-onboarding.mjs` serves the built `dist` and records a scene per feature,
    locale and theme (light and dark). It uses Playwright `page.screencast` at 1120×700. The scenes are in
    `frontend/scripts/update-onboarding-scenes.mjs`.
  - Every API call is mocked with sample data, so recording needs no account and no server. Streaming endpoints
    (whiteboard AI build, Paper2Code generation) are replayed event by event, so the UI builds up as it does live.
  - The sample papers are arXiv PDFs. They are downloaded to a temp folder at record time and are not committed.
  - Output: `frontend/public/update-onboarding/<feature>-<ko|en>-<light|dark>.webm`, about 100 MB in total.
    The dialog picks the clip that matches the current UI language and theme. Vite copies these to
    `dist/update-onboarding/`. The backend's SPA route serves them with Range support (Starlette 0.47.2, pinned
    in `backend/requirements.txt`).
  - Rerun after a visible UI change: `npm run build && node scripts/record-update-onboarding.mjs [feature|theme ...]`.
  - Lottie and Rive were rejected: both need a new dependency plus assets made in a design tool.
  - Playwright's bundled ffmpeg only writes VP8 WebM, so there is no MP4 fallback. Old macOS WebKit without WebM
    support shows an empty frame. This is a known limitation.
- **Auto-show rule (option A).** Show once per `CURRENT_UPDATE_ONBOARDING_VERSION`.
  - Every slide has a `since` version. The automatic tour shows only slides newer than the version the user last
    saw, so someone who finished version 4 sees just the five new slides, and someone who upgrades from an older
    version (or never saw a tour) sees everything newer than what they saw.
  - A new user is treated as having seen the current version: the launch that shows the first-run onboarding stores
    `CURRENT_UPDATE_ONBOARDING_VERSION` when no tour version is stored yet. New users get the feature tour below
    instead, because "faster zoom" says nothing to someone who never saw the old zoom.
  - If the first-run onboarding appeared during this launch, nothing else opens by itself.
  - If the post-update "update complete" notice appears, open the tour after that notice closes. In every other
    case open the tour right after boot.
- **Re-open.** Settings → Info has an `업데이트 온보딩` button to the right of the existing `온보딩` button. It
  shows the current version's slides only, whatever the user has already seen: its recordings, then its lists of
  smaller improvements. Slides of earlier versions appear only in the automatic tour after an upgrade.
- **Feature tour for new users (2026-12-28).** The same dialog introduces the app after the first setup.
  - The last step of setup offers it next to "open first document". Someone who skips setup, or opens a document
    right away, gets it once on the next launch (`easypaper_feature_tour_pending`). Existing users never get it by
    itself; Settings → Info → `온보딩` replays setup and the tour.
  - Slides (`featureSlides`): sentence-aligned reader, AI chat, explanations, highlights and memos, library search.
    Research mode adds briefings, related work and the writing assistant. The last slide lists further features and
    its button opens the first document. General mode leaves the Research tools out, so no slide needs a note.
  - Recordings are shared with the update tour. `viewer` and `annotate` are used by this tour only.
  - Rejected: showing it before setup (it delays the first document, and nothing can be tried yet) and one list
    without recordings (it does not show the real screens).
  - When a release changes what the app is about, update these slides too, not only the update tour.
- **Size.** The dialog is up to 960px wide and shrinks with the viewport height, so the 16:10 video and the text
  fit without scrolling on 720px-tall screens.
- **Research-only note.** The whiteboard, research graph, Paper2Code, paper briefings, the writing assistant, related
  work and citation export live in Research mode. In General mode their slides show a note saying so. The AI
  assistant and its visuals, zoom, formulas, library search and Zotero sync work in both modes, so their slides have no
  note.

## Scope

- Seen state is kept in `localStorage` (`easypaper_update_onboarding_version`) and is not synced to the server.
  The server-side `onboarding_version` column covers only the first-run flow. Syncing would need a DB migration.
- To introduce the features of a future release, add slides with `since` set to the new version (newest first)
  and bump `CURRENT_UPDATE_ONBOARDING_VERSION`.
- Accessibility:
  - The demo has a pause/play control.
  - With `prefers-reduced-motion`, the video starts paused on its final frame and the play button stays
    available. The seek needs a server with Range support.
  - The video is muted and has a localized `aria-label`.

## Non-goals

- No "open this feature" deep links from the slides.
- No per-feature dismissal.
