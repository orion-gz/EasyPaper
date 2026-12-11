# Release page (GitHub Pages)

## Intent

EasyPaper's desktop app is only reachable through the GitHub Releases list, where visitors have to pick the right
file for their OS from a dozen assets and `.sig` files. A public landing page on GitHub Pages gives people one
place to see what the app does, get the right installer with one click, and learn how to start. The layout follows
orca.dev: hero with a download button, feature demos, supported providers, how to start, FAQ, footer.

## Goals

- One-click download of the installer that matches the visitor's OS, with the other platforms one click away.
- Each core feature is shown by a looping demo recorded from the real app, in high resolution (2x, sharp on
  retina screens).
- Features and a short "how to start" guide, including the OS security-warning workarounds from the README.
- Links to the repository and to the release list.
- Korean and English, switchable on the page.
- A provider strip with icons: Claude (Claude Code), Codex, Antigravity (`agy`), Ollama.

## Non-goals

- No docs site. The page links to the repository's existing guides (`docs/*.md`) instead of copying them.
- No web-app sign-up or hosted demo.
- No analytics, cookies, or tracking.
- No change to the in-app update onboarding. It keeps its own WebM clips.

## Anti-goals

- Demos that do not look like the app. The update onboarding already replaced hand-drawn animations with real
  recordings for this reason (see `2026-12-11-update-onboarding-design.md`).
- A download button that points to a missing file. The page must never show a dead link when a platform has no
  build or the GitHub API is unreachable.
- Invented claims: no testimonials, user counts, or benchmarks (`PRODUCT.md` forbids them).
- License claims beyond what the LICENSE file grants.

## Constraints found in the project

- Release assets (v1.6.9): `EasyPaper_<v>_aarch64.dmg`, `EasyPaper_<v>_x64-setup.exe`, `EasyPaper_<v>_x64_en-US.msi`,
  `EasyPaper_<v>_amd64.deb`, `EasyPaper-<v>-1.x86_64.rpm`, plus `.sig` files, `.app.tar.gz` and `latest.json`.
  File names contain the version, so links cannot be hard-coded.
- No Intel macOS build (the `macos-13` runner was dropped) and no AppImage (dropped in `tauri-release.yml`; the
  README still mentions it). The page says macOS is Apple Silicon only.
- Builds are not code-signed. macOS needs `xattr -cr /Applications/EasyPaper.app`; Windows needs
  "More info → Run anyway". The page repeats both notes.
- GitHub Pages was not enabled for `orion-gz/EasyPaper`. It was switched on with source "GitHub Actions" on
  2026-12-11 (owner's request).
- `/site` is in `.gitignore` (mkdocs). The page lives in `website/`.
- The repository had no LICENSE. The backend bundles PyMuPDF (AGPL-3.0) into the desktop build, so the owner chose
  AGPL-3.0 for the project. This branch adds `LICENSE` (the GNU AGPL v3 text) and the README license section. The
  two outside contributors (5 commits each) should be asked to agree; that is the owner's step.
- Playwright's bundled ffmpeg only has the VP8 encoder, and `page.screencast` with `path` encodes at a fixed
  1 Mbps. That is too low for 2x UI recordings, and Safari support for VP8 WebM is uneven. There is no ffmpeg on
  PATH on the dev machine.

## Approaches considered

Demo medium (chosen by the owner: **option 1**):

1. **Real-UI recordings (chosen).** Extend the existing recorder with scenes for the core reading features and
   re-record the three existing scenes. Looks exactly like the app; costs mocked scenes and video weight.
2. Code-native CSS/SVG animations. Light and crisp, but they do not look like the app, which was rejected before.
3. Existing three clips plus screenshots with CSS motion. Cheapest, but inconsistent.

Page technology (my call):

1. **Static HTML, CSS and vanilla JS in `website/`, deployed by a GitHub Actions Pages workflow (chosen).** No build
   step, no new dependency, and the page is small enough that a framework adds nothing.
2. A Vite multi-page entry in `frontend/`. It would reuse the toolchain, but it couples the marketing page to the
   app build and its i18n gate for no gain.
3. A static site generator (Astro, Jekyll). A new toolchain for one page.

## Design

### Files

- `website/index.html`, `website/style.css`, `website/main.js`: the page. One HTML file, with ko/en strings in
  `main.js`.
- `website/icons/`: provider logos as SVG files.
- `website/media/<scene>-<locale>-<theme>.mp4` and a matching `.jpg` poster per clip.
- `.github/workflows/pages.yml`: on push to `main` touching `website/**`, and on `workflow_dispatch`, uploads
  `website/` with `actions/upload-pages-artifact` and deploys with `actions/deploy-pages`.
- `frontend/scripts/record-update-onboarding.mjs` and `update-onboarding-scenes.mjs`: gain a site target (below).

### Page sections, top to bottom

1. **Nav**: logo and name, links to Features, Providers, Get started, FAQ, a GitHub link, a ko/en switch, and a
   Download button. No star count (one more API call for little value; my call).
2. **Hero**: headline, one-sentence subhead, the OS-matched download button with version and file type,
   "Other platforms" disclosure, "View on GitHub" button, and the main demo (the aligned translation viewer clip).
3. **Feature explorer**: a tab strip (orca's chip tabs). Each tab shows a heading, one or two lines of copy, and
   its clip. Tabs:
   1. Aligned translation: source and AI translation side by side, sentence by sentence.
   2. Document AI chat: questions answered from the document, with quotes.
   3. Annotations and notes: highlights, memos and the notes panel.
   4. Research graph.
   5. Whiteboard (AI-built research board).
   6. Paper2Code.
4. **More features**: a compact grid without video (two reading modes, Lab Mode, remote server sync and offline
   cache, PDF export with annotations, command palette, backup and restore), each linking to its guide in `docs/`.
5. **Providers**: icon strip for Claude Code, Codex, Antigravity and Ollama, with a line saying API providers
   (Gemini, Claude API, OpenAI) are also supported and that installed CLIs are detected at startup.
6. **Get started**: three steps: download and install (with the macOS `xattr` and Windows SmartScreen notes in the
   tab for the detected OS), pick a provider in the first-run onboarding, open a PDF. Also a short "run from source
   / Docker" line linking to the README.
7. **FAQ**: which providers work offline (Ollama), why the security warning, Intel Mac, where data is stored,
   Lab Mode, how to run it as a self-hosted web app.
8. **Final CTA and footer**: download button again, links to repository, releases, changelog and the AGPL-3.0
   license. The hero and footer say it is open source under AGPL-3.0.

### Download logic

- On load, `main.js` fetches `https://api.github.com/repos/orion-gz/EasyPaper/releases/latest` and maps assets by
  suffix: `aarch64.dmg` → macOS, `x64-setup.exe` → Windows (`_en-US.msi` as alternative), `amd64.deb` → Linux
  (`.x86_64.rpm` as alternative). `.sig`, `.tar.gz` and `latest.json` are ignored. The response is cached in
  `sessionStorage` to stay inside the anonymous rate limit (60 requests per hour per IP).
- OS detection: `navigator.userAgentData.platform` when present, otherwise `navigator.userAgent`. iOS, Android and
  unknown platforms get no primary button; they see the full platform list.
- Until the fetch returns, and whenever it fails or the matching asset is missing, the button points to
  `https://github.com/orion-gz/EasyPaper/releases/latest`. The button never points to a guessed file name.
- The "Other platforms" list shows every mapped asset with its size.

### Language

- Default from `localStorage` (`easypaper_site_locale`), then `navigator.language` (`ko*` → ko, otherwise en).
- The switch swaps strings in place via `data-i18n` keys, sets `<html lang>`, and swaps the clip sources to the
  matching locale.

### Theme

- The page follows `prefers-color-scheme` (light and dark), with no manual toggle. Clips switch to the matching
  theme, so the UI in the demo matches the page around it.

### Demo recording (high resolution)

- New scenes in `update-onboarding-scenes.mjs`, using the same mocked-API approach and arXiv sample papers:
  - `viewer`: open "Attention Is All You Need" with translated pages; the aligned view scrolls and a sentence
    highlights in both panes.
  - `chat`: open the AI panel on the paper, ask a question; the answer streams in with a quoted passage.
  - `annotate`: select text, highlight it, add a memo; the notes panel lists it.
- The recorder gets a `--site` flag. Without it, behavior is unchanged (1120×700 WebM for the onboarding, scenes
  whiteboard, graph, paper2code only). With it:
  - Records all six scenes for ko/en × light/dark.
  - Viewport 1120×700 at `deviceScaleFactor: 2`; `page.screencast.start({ onFrame, size: 2240×1400, quality: 90 })`
    collects JPEG frames with timestamps.
  - Frames are encoded to H.264 MP4 (`libx264`, `yuv420p`, `-crf 20`, `-preset slow`, `-movflags +faststart`,
    constant 30 fps from the frame timestamps). H.264 plays in Safari, iOS, Chrome and Firefox.
  - The last frame is saved as the poster JPEG.
  - The encoder is `$FFMPEG` or `ffmpeg` on PATH. The script exits with a clear message if it lacks `libx264`.
    On the dev machine, `pip install imageio-ffmpeg` in a scratch virtualenv provides one without a system install.
- Output goes to `website/media/`. Target: about 2 MB per clip, about 50 MB for all 24. The owner accepted keeping
  both themes at that size. If the total goes well over it, lower the CRF before dropping a theme.

### Playback

- `<video muted loop playsinline preload="none" poster=…>`. Only the visible clip loads and plays; an
  `IntersectionObserver` plays it on screen and pauses it off screen. Switching tabs loads the next clip.
- With `prefers-reduced-motion`, clips do not autoplay; the poster shows and a play button is available.
- Each video has a localized `aria-label`; the tab strip is a proper `tablist`.

### Provider icons

- Claude, OpenAI (for Codex), Google Antigravity and Ollama logos as SVG files from an openly licensed icon set
  (Simple Icons, CC0, or LobeHub icons, MIT). Shown as monochrome marks that follow the text color, with the
  product name under each. Nominative use only: no endorsement wording.

### Deployment

- Pages is enabled with source "GitHub Actions" (done on 2026-12-11).
- URL: `https://orion-gz.github.io/EasyPaper/`. The page uses relative paths so it works under that sub-path.
- The README links to the page next to the release badge.

## Left to the builder

- Visual design: type, color, spacing, and motion, through the project's impeccable setup (`PRODUCT.md`), using
  the app icon `frontend/public/icon.svg` as the brand mark.
- Exact copy in both languages, kept to what README/PRODUCT.md support.
- Exact scene scripts (timings, what is clicked) for the three new scenes.

## Verification

- `frontend/tests/e2e/release-page.spec.js`, run with the existing e2e suite. It serves `website/` files through
  `page.route` from disk (the suite's web server only serves `frontend/dist`). It checks that the download button
  resolves to the right asset for mocked Windows, macOS and Linux user agents and a mocked release response, that
  it falls back to the releases page when the API fails, and that the ko/en switch changes `<html lang>` and the
  clip source.
- Inspect a frame of each recorded clip at 2240×1400.
- After the first deploy, load the live URL and confirm the download links resolve.
