# Release Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A bilingual (ko/en) GitHub Pages landing page for the EasyPaper desktop app, with an OS-matched download
button, high-resolution real-UI feature demos, a provider strip and a getting-started guide, plus an AGPL-3.0 license.

**Architecture:** A static page in `website/` (HTML, CSS, vanilla JS, no build) deployed by an Actions Pages workflow.
The page reads the latest release from the GitHub API at runtime. Demo clips come from the existing Playwright
recorder, which gains a `--site` mode that captures 2x frames and encodes H.264 MP4 with an external ffmpeg.

**Tech Stack:** HTML/CSS/JS, Playwright 1.61 (`page.screencast` `onFrame`), ffmpeg with libx264 (via `imageio-ffmpeg`
on the dev machine), GitHub Actions (`actions/configure-pages`, `upload-pages-artifact`, `deploy-pages`).

**Spec:** `docs/superpowers/specs/2026-12-11-release-page-design.md`

## Global Constraints

- Page directory is `website/` (`/site` is gitignored). All local URLs in the page are relative (it is served under `/EasyPaper/`).
- Repository: `orion-gz/EasyPaper`. Release API: `https://api.github.com/repos/orion-gz/EasyPaper/releases/latest`. Fallback link: `https://github.com/orion-gz/EasyPaper/releases/latest`.
- Asset suffixes: macOS `_aarch64.dmg`; Windows `_x64-setup.exe` (alt `_x64_en-US.msi`); Linux `_amd64.deb` (alt `.x86_64.rpm`). Ignore `.sig`, `.tar.gz`, `latest.json`.
- The download button never points to a guessed file name.
- macOS builds are Apple Silicon only; the page says so. macOS fix command: `xattr -cr /Applications/EasyPaper.app`. Windows: "More info → Run anyway" ("추가 정보 → 실행").
- Locale storage key: `easypaper_site_locale`. Release cache: `sessionStorage` key `easypaper_site_release`. Every storage access is wrapped in try/catch.
- Clips: `website/media/<scene>-<locale>-<theme>.mp4` and `.jpg` poster. Scenes: `viewer`, `chat`, `annotate`, `graph`, `whiteboard`, `paper2code`. Locales `ko`, `en`. Themes `light`, `dark`. 2240×1400, H.264, yuv420p, CRF 20, 30 fps, faststart. Target about 2 MB per clip.
- Providers shown with icons: Claude Code, Codex, Antigravity, Ollama. API providers (Gemini, Claude API, OpenAI) are mentioned in text only.
- No testimonials, user counts, benchmarks, analytics or cookies. License wording: open source under AGPL-3.0.
- The in-app update onboarding output (`frontend/public/update-onboarding/*.webm`) must not change.

## Review Focus

1. GitHub API rate limit (HTTP 403) or offline: the button must still work and point to the releases page. (Task 3 test `falls back when the API fails`.)
2. A release without the visitor's asset (for example no `.dmg`): fallback link, not a dead link. (Task 3 test `falls back when the OS asset is missing`.)
3. Intel Mac (Safari reports `MacIntel`): still offered the Apple Silicon `.dmg`, with the Apple Silicon note visible. (Task 3 test `mac shows the Apple Silicon note`.)
4. Storage blocked (private mode throws on `localStorage`): the page still renders, downloads and switches language. (Task 3 test `works when storage throws`.)
5. Android user agents contain "Linux": they must not get a `.deb` as primary. (Task 3 test `mobile gets the platform list`.)

---

### Task 1: AGPL-3.0 license

**Files:**
- Create: `LICENSE`
- Modify: `README.md`, `README.en.md` (add a License section at the end)

- [ ] **Step 1: Add the license text.** Download the canonical text into `LICENSE`:
  `curl -fsSL https://www.gnu.org/licenses/agpl-3.0.txt -o LICENSE`. Check: `head -3 LICENSE` shows "GNU AFFERO GENERAL PUBLIC LICENSE / Version 3, 19 November 2007".
- [ ] **Step 2: README sections.** `README.md`: `## 라이선스` with "EasyPaper는 [GNU AGPL-3.0](./LICENSE) 라이선스로 배포됩니다." `README.en.md`: `## License` with "EasyPaper is licensed under the [GNU AGPL-3.0](./LICENSE)."
- [ ] **Step 3: Verify.** `gh api repos/orion-gz/EasyPaper/license` only works after merge, so locally check `grep -c "AFFERO" LICENSE` ≥ 1.
- [ ] **Step 4: Commit** `docs: license EasyPaper under AGPL-3.0`.

### Task 2: High-resolution site mode in the recorder

**Files:**
- Modify: `frontend/scripts/record-update-onboarding.mjs`
- Modify: `frontend/scripts/update-onboarding-scenes.mjs` (export `ONBOARDING_SCENES`)

**Interfaces:**
- Produces: `node scripts/record-update-onboarding.mjs --site [scene|ko|en|light|dark ...]` writes `website/media/<scene>-<locale>-<theme>.mp4` and `.jpg`. Without `--site`, output is identical to today (WebM in `public/update-onboarding/`, only `ONBOARDING_SCENES`).
- Produces: `export const ONBOARDING_SCENES = ['whiteboard', 'graph', 'paper2code']` in the scenes file. `scenes` keeps every scene.
- Env: `FFMPEG` (path to an ffmpeg with `libx264`), default `ffmpeg`.

- [ ] **Step 1: Encoder setup (dev machine).** `python3 -m venv <scratch>/ffenv && <scratch>/ffenv/bin/pip install imageio-ffmpeg`, then `export FFMPEG=$(<scratch>/ffenv/bin/python -c "import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())")`. Check: `$FFMPEG -hide_banner -encoders | grep libx264` prints a line.
- [ ] **Step 2: Add the locale filter and `ONBOARDING_SCENES`.** `pick()` also filters `ko`/`en`. Default mode iterates only `ONBOARDING_SCENES`; `--site` iterates `Object.keys(scenes)`.
- [ ] **Step 3: Site capture.** In site mode the context uses `deviceScaleFactor: 2`. Replace the `path` recording with `page.screencast.start({ onFrame, size: { width: 2240, height: 1400 }, quality: 90 })`, collecting `{ data, timestamp }`. Log the first two timestamps once to confirm the unit (seconds or milliseconds) and normalize to seconds.
- [ ] **Step 4: `async function encodeMp4(frames, file)`.** Write frames as numbered JPEGs to a temp dir, write an ffconcat list where each frame's `duration` is the gap to the next frame (last frame: 1/30 s, then repeat the last file once, as the concat demuxer requires), and run
  `$FFMPEG -y -f concat -safe 0 -i list.txt -vf fps=30,scale=2240:1400:flags=lanczos,format=yuv420p -c:v libx264 -preset slow -crf 20 -movflags +faststart -an <file>`. Copy the last JPEG to the `.jpg` poster. Remove the temp dir. Before recording anything, fail fast with `FFMPEG with libx264 not found; set FFMPEG=...` if the encoder check fails.
- [ ] **Step 5: Verify on an existing scene.** `cd frontend && npm run build && node scripts/record-update-onboarding.mjs --site graph ko light`. Check `$FFMPEG -i ../website/media/graph-ko-light.mp4 2>&1 | grep -E "h264.*2240x1400"` prints a line; file size under 4 MB; open the poster JPEG and confirm text is sharp. Also run `git status frontend/public/update-onboarding` and confirm nothing changed.
- [ ] **Step 6: Commit** `feat(recorder): record high-resolution H.264 clips for the release page`.

### Task 3: Page skeleton, download logic and language switch

**Files:**
- Create: `website/index.html`, `website/main.js`, `website/style.css` (minimal for now)
- Create: `frontend/tests/e2e/release-page.spec.js`, `frontend/tests/e2e/fixtures/release-latest.json`
- Modify: `.github/workflows/frontend-test.yml` (PR `paths` gains `"website/**"`)

**Interfaces:**
- Produces DOM contract (Task 4 builds on it): `#download-primary` (`<a>`, `hidden` when no OS), `#download-label`, `#download-version`, `#download-other` (`<details>`, `open` when no OS) containing `a[data-asset]` per mapped asset with its size, `#mac-silicon-note`, `[data-locale-switch] button[data-locale="ko"|"en"]` with `aria-pressed`, elements with `data-i18n="<key>"` (text) and `data-i18n-aria="<key>"` (aria-label).
- Produces in `website/main.js`: `detectOS(): 'mac'|'windows'|'linux'|null`, `mapAssets(release): { mac?, windows?, windowsAlt?, linux?, linuxAlt? }` (each `{ name, url, size }`), `setLocale(locale)`, `STRINGS = { ko: {...}, en: {...} }`, and a `localechange` event on `document` (detail: locale) that Task 4 uses for clip swapping.
- `detectOS` order: Android/iPhone/iPad, or Macintosh with `navigator.maxTouchPoints > 1` (iPadOS) → `null`; then Windows; then Mac; then Linux/X11; else `null`. Prefer `navigator.userAgentData.platform` when present.

- [ ] **Step 1: Fixture.** `release-latest.json`: `tag_name: "v1.6.9"` and the 12 v1.6.9 asset names with `browser_download_url` `https://github.com/orion-gz/EasyPaper/releases/download/v1.6.9/<name>` and plausible `size`.
- [ ] **Step 2: Write the failing tests.** The spec serves the site with `page.route('https://site.test/**')` reading files from `website/` (resolve from the spec's `import.meta.url`, content type by extension) and mocks the API URL. Tests (`test.use({ userAgent, locale })` per group):
  - `windows gets the setup exe`: `#download-primary` href ends with `_x64-setup.exe`; `#download-version` contains `1.6.9`; `#download-other a[data-asset]` includes `_x64_en-US.msi`.
  - `mac shows the Apple Silicon note`: href ends with `_aarch64.dmg`; `#mac-silicon-note` visible. Use the Safari UA with `Macintosh; Intel Mac OS X`.
  - `linux gets the deb`: href ends with `_amd64.deb`; other list includes `.x86_64.rpm`.
  - `mobile gets the platform list`: Android UA (contains `Linux`); `#download-primary` hidden; `#download-other` has attribute `open` and 5 `a[data-asset]`.
  - `falls back when the API fails`: API route returns 403; href equals `https://github.com/orion-gz/EasyPaper/releases/latest`.
  - `falls back when the OS asset is missing`: fixture without the `.dmg`, mac UA; href equals the fallback.
  - `caches the release per session`: reload; API route hit count stays 1.
  - `language follows the browser and the switch`: `locale: 'en-US'` → `html[lang=en]`; click `button[data-locale=ko]` → `html[lang=ko]`, `aria-pressed=true`; reload → still `ko`.
  - `works when storage throws`: init script redefines `localStorage` and `sessionStorage` getters to throw; primary href still resolves; switch still changes `lang`.
- [ ] **Step 3: Run to see them fail.** `cd frontend && npx playwright test tests/e2e/release-page.spec.js` → FAIL (files missing).
- [ ] **Step 4: Implement** `website/index.html` (nav with locale switch, hero with the download block) and `website/main.js` as a module per the Interfaces. The primary button starts with the fallback href and is updated when the API answers.
- [ ] **Step 5: Run to see them pass.** Same command → all PASS.
- [ ] **Step 6: Commit** `feat(website): release page download button and language switch`.

### Task 4: Content, design, provider icons and demo playback

**Files:**
- Modify: `website/index.html`, `website/style.css`, `website/main.js`
- Create: `website/icons/{claude,codex,antigravity,ollama}.svg`, `website/icon.svg` (copy of `frontend/public/icon.svg`), `website/favicon-32x32.png`, `website/apple-touch-icon.png` (copies from `frontend/public/`)
- Modify: `frontend/tests/e2e/release-page.spec.js`

**Interfaces:**
- Consumes: Task 3 DOM contract, `STRINGS`, `localechange`.
- Produces: `#hero-video` (scene `viewer`), feature explorer `[role=tablist]` with `[role=tab][data-scene]` for the six scenes in spec order and one `#feature-video`; `.video-play` button per video; `#providers li` × 4 with the product names; sections `#features`, `#more`, `#providers`, `#start`, `#faq`.
- `clipSrc(scene) → 'media/<scene>-<locale>-<theme>.mp4'`; theme from `matchMedia('(prefers-color-scheme: dark)')`, updated on its `change` and on `localechange`.

- [ ] **Step 1: Write the failing tests** (add to the spec; mock `media/*.mp4` with an empty 200 so loads do not 404):
  - `feature tabs swap the clip`: click tab `chat` → `#feature-video` `src` ends with `media/chat-ko-light.mp4` (`locale: 'ko-KR'`, `colorScheme: 'light'`), tab has `aria-selected=true`.
  - `clips follow theme and language`: `colorScheme: 'dark'` → `#hero-video` src ends with `viewer-ko-dark.mp4`; click `en` → `viewer-en-dark.mp4`.
  - `reduced motion does not autoplay`: `reducedMotion: 'reduce'` → `#hero-video` has no `autoplay` attribute and is paused; `.video-play` visible.
  - `providers list the four CLIs`: `#providers li` texts contain `Claude Code`, `Codex`, `Antigravity`, `Ollama`.
  - `local URLs are relative`: no `src`/`href` in `website/index.html` starts with `/` (read the file, regex).
  - `every i18n key exists in both locales`: each `data-i18n`/`data-i18n-aria` value is a key in `STRINGS.ko` and `STRINGS.en` (evaluate in page).
- [ ] **Step 2: Run to see them fail.**
- [ ] **Step 3: Design and content.** Invoke the `impeccable` skill (the project has `PRODUCT.md` and `.impeccable/`) for the visual direction, then build the sections from the spec in order: nav, hero, feature explorer, more features (each card links to its `docs/` guide on GitHub), providers, get started (3 steps; the install step shows the note for the detected OS: macOS `xattr`, Windows SmartScreen), FAQ (`<details>`), final CTA and footer (repository, releases, `CHANGELOG.md`, `LICENSE`). Copy comes only from `README.md`, `README.en.md` and `PRODUCT.md` facts. Pages must work at 360 px wide with no horizontal scroll.
- [ ] **Step 4: Provider icons.** Fetch mono SVGs from `@lobehub/icons-static-svg` (MIT) on unpkg (`claude`, `openai` for Codex, `antigravity`, `ollama`; fall back to Simple Icons, CC0). Save under `website/icons/`, set `fill="currentColor"`, and add the source and license as an HTML comment in each file. If no open mark exists for one, show its name only.
- [ ] **Step 5: Playback.** `<video muted loop playsinline preload="none" poster=…>`; an `IntersectionObserver` plays the visible video and pauses the rest; tab change sets `src`/`poster` and calls `load()`. With reduced motion, never autoplay; the `.video-play` button toggles play/pause with a localized `aria-label`.
- [ ] **Step 6: Run to see them pass,** then check at 1440 px and 360 px wide in light and dark with screenshots (Playwright, served from disk as in the spec) and fix layout problems.
- [ ] **Step 7: Commit** `feat(website): release page content, providers and feature demos`.

### Task 5: New demo scenes and the full clip set

**Files:**
- Modify: `frontend/scripts/update-onboarding-scenes.mjs` (add `viewer`, `chat`, `annotate`)
- Create: `website/media/*.mp4`, `website/media/*.jpg` (24 + 24)

**Interfaces:**
- Consumes: Task 2 `--site` mode; scene shape `{ data(locale), routes?(page, data), prepare(page, data), play(page, move, data) }`; `installStreams` replays any path put in `data.streams`.

- [ ] **Step 1: `viewer` scene.** Paper `doc_attention` (arXiv 1706.03762) with `translated_pages: [1, 2, 3]`, translation mode `pane` (`localStorage easypaper_translation_mode`). Mock `**/api/library/doc_attention/translation/*` with sentence-level Korean translations of pages 1–3 (format: see `tests/e2e/memo-alignment-ui.spec.js`). Both locales show the English source with the Korean translation; only the UI language differs (translating English into English would show nothing). Play: open the paper from the library, let page 1 render, hover sentences so both panes highlight, scroll to page 2.
- [ ] **Step 2: `chat` scene.** Same paper; open `#ai-panel-toggle`, type a question about scaled dot-product attention, answer streamed through `data.streams['/api/chat/stream']` (frame format: see `tests/e2e/ai-panel.spec.js` `answerFrames`), ending with a quoted passage from the paper.
- [ ] **Step 3: `annotate` scene.** Same paper; select a sentence in the reader, highlight it from the selection toolbar, add a memo, open the notes panel so the card shows (flows: see `tests/e2e/notes-annotations.spec.js`, `memo-alignment-ui.spec.js`). Mock any annotation save endpoints with 200.
- [ ] **Step 4: Record each new scene once** (`--site viewer ko light`, then `chat`, `annotate`) and inspect posters plus 3 frames per clip (seek a `<video>` in Playwright or extract with `$FFMPEG -ss <t> -frames:v 1`). Fix scripts until every frame reads well.
- [ ] **Step 5: Record the full set.** `node scripts/record-update-onboarding.mjs --site` → 24 MP4 + 24 JPEG. Check total size: `du -ch ../website/media/*.mp4 | tail -1` ≈ 50 MB or less; if a clip exceeds 4 MB raise CRF to 23 for that run and note it in the spec.
- [ ] **Step 6: Confirm the onboarding output is untouched:** `git status frontend/public/update-onboarding` clean.
- [ ] **Step 7: Commit** `feat(website): record high-resolution feature demos`.

### Task 6: Pages deployment

**Files:**
- Create: `.github/workflows/pages.yml`
- Modify: `README.md`, `README.en.md` (link to `https://orion-gz.github.io/EasyPaper/` next to the release badge)

- [ ] **Step 1: Workflow.** Triggers: `push` to `main` with `paths: ["website/**", ".github/workflows/pages.yml"]`, and `workflow_dispatch`. `permissions: { contents: read, pages: write, id-token: write }`, `concurrency: { group: pages, cancel-in-progress: false }`. One job `deploy` on `ubuntu-latest`, `environment: { name: github-pages, url: ${{ steps.deployment.outputs.page_url }} }`, steps: `actions/checkout@v4`, `actions/configure-pages@v5`, `actions/upload-pages-artifact@v3` with `path: website`, `actions/deploy-pages@v4` (`id: deployment`).
- [ ] **Step 2: Verify syntax.** `python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/pages.yml'))"` exits 0.
- [ ] **Step 3: README link** in both languages.
- [ ] **Step 4: Full check.** `cd frontend && npm run test:unit && npm run build && npx playwright test tests/e2e/release-page.spec.js tests/e2e/update-onboarding.spec.js` → all PASS.
- [ ] **Step 5: Commit** `ci(pages): deploy the release page to GitHub Pages`.
- [ ] **Step 6: After the owner merges to `main`:** `gh run list --workflow pages.yml -L 1` shows success; `curl -sI https://orion-gz.github.io/EasyPaper/` returns 200; load the page in Playwright with a Windows UA and confirm `#download-primary` points to a real `.exe` (HTTP 302 from `curl -sI`).
