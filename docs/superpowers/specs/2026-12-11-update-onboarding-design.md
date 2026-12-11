# Update onboarding (what's new tour)

## Intent

Existing users don't learn about features that ship after their first run. A short dialog introduces the new
features of the current release. Right now those are the whiteboard, the research graph, Paper2Code and the
global AI assistant panel. This is version 2 of the tour; version 1 had only the first three. Each feature gets
one slide with a looping demo recorded from the real app.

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
  - Output: `frontend/public/update-onboarding/<feature>-<ko|en>-<light|dark>.webm`, about 16 MB in total.
    The dialog picks the clip that matches the current UI language and theme. Vite copies these to
    `dist/update-onboarding/`. The backend's SPA route serves them with Range support (Starlette 0.47.2, pinned
    in `backend/requirements.txt`).
  - Rerun after a visible UI change: `npm run build && node scripts/record-update-onboarding.mjs [feature|theme ...]`.
  - Lottie and Rive were rejected: both need a new dependency plus assets made in a design tool.
  - Playwright's bundled ffmpeg only writes VP8 WebM, so there is no MP4 fallback. Old macOS WebKit without WebM
    support shows an empty frame. This is a known limitation.
- **Auto-show rule (option A).** Show once per `CURRENT_UPDATE_ONBOARDING_VERSION`.
  - If the first-run onboarding appeared during this launch, skip the tour. The user sees it on the next launch.
  - If the post-update "update complete" notice appears, open the tour after that notice closes. In every other
    case open the tour right after boot.
- **Re-open.** Settings → Info has an `업데이트 온보딩` button to the right of the existing `온보딩` button.
- **Size.** The dialog is up to 960px wide and shrinks with the viewport height, so the 16:10 video and the text
  fit without scrolling on 720px-tall screens.
- **Research-only note.** The whiteboard, research graph and Paper2Code live in Research mode. In General mode
  their slides show a note saying so. The AI assistant works in both modes, so its slide has no note.

## Scope

- Seen state is kept in `localStorage` (`easypaper_update_onboarding_version`) and is not synced to the server.
  The server-side `onboarding_version` column covers only the first-run flow. Syncing would need a DB migration.
- To introduce the features of a future release, edit the slide list and bump `CURRENT_UPDATE_ONBOARDING_VERSION`.
- Accessibility:
  - The demo has a pause/play control.
  - With `prefers-reduced-motion`, the video starts paused on its final frame and the play button stays
    available. The seek needs a server with Range support.
  - The video is muted and has a localized `aria-label`.

## Non-goals

- No "open this feature" deep links from the slides.
- No per-feature dismissal.
