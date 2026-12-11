# Update onboarding (what's new tour)

## Intent

Existing users don't learn about features that ship after their first run. A short dialog introduces the new
features of the current release. Right now those are the whiteboard, the research graph and Paper2Code. Each
feature gets one slide with a looping animated demo.

## Decisions

- **Animation medium: code animation.** Each demo is a DOM scene driven by elapsed time. Scenes reuse the Lab
  guide's scene engine (`mountLabScene` in `labGuideScenes.js`) and its `lab-demo-*` styles. The project does
  not use Lottie or Rive, so they were rejected: both need a new dependency plus `.json`/`.riv` assets made in a
  design tool. Video was rejected too, for its file size, recording effort and per-language captions. Code
  scenes follow the theme and UI language automatically and have no assets.
- **Auto-show rule (option A).** Show once per `CURRENT_UPDATE_ONBOARDING_VERSION`.
  - If the first-run onboarding appeared during this launch, skip the tour. The user sees it on the next launch.
  - If the post-update "update complete" notice appears, open the tour after that notice closes. In every other
    case open the tour right after boot.
- **Re-open.** Settings → Info has an `업데이트 온보딩` button to the right of the existing `온보딩` button.
- **Research-only note.** All three features live in Research mode. In General mode each slide shows a note
  saying so.

## Scope

- Seen state is kept in `localStorage` (`easypaper_update_onboarding_version`) and is not synced to the server.
  The server-side `onboarding_version` column covers only the first-run flow. Syncing would need a DB migration.
- To introduce the features of a future release, edit the slide list and bump `CURRENT_UPDATE_ONBOARDING_VERSION`.
- Accessibility:
  - The demo has a pause/play control.
  - With `prefers-reduced-motion`, the demo shows its final frame and does not animate.
  - The demo is exposed as `role="img"` with a localized label.

## Non-goals

- No "open this feature" deep links from the slides.
- No per-feature dismissal.
