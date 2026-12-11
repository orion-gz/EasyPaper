---
version: 1
slug: "website-index-html"
primary_target: "website/index.html"
related_targets: []
---

# Release page (website/index.html)

Scope: public download page for the EasyPaper desktop app on GitHub Pages. Mode: Persuade.

Audience: researchers and students who read PDFs (often papers in a second language). Job: understand what the app does, trust it from real UI, download the right installer, start. Proof: real-UI screen recordings of six features; facts only from README/PRODUCT.md; no testimonials or numbers. Constraints: ko/en, light/dark from system, static files, relative URLs under /EasyPaper/.

Owner answers (2026-12-11): inherit the app's visual identity; demo-first hero like orca.dev.

## Direction contract

THESIS: The page is the app at work. A large real recording of the aligned translation viewer carries the first viewport; it refuses the category default of headline, stock illustration and a grid of icon cards.

OWN-WORLD: The app's own world: Pretendard Variable, slate neutrals (light ground #f8fafc, ink #0f172a; dark ground #06050a, ink #f3f4f6), one blue (#2563eb, #60a5fa on dark), the app's 10/14/18 px radii and hairline borders. Recordings sit in a plain window frame with an 18 px radius and a soft offset shadow. No glow, no gradient text.

STORY: The visitor sees a paper translated sentence by sentence, believes it because it is the real UI, presses the download button that already names their OS, and finds the first-run steps and security-warning fixes below.

FIRST VIEWPORT: Nav: icon and name left, section links centre, ko/en and Download right. Centred column: two-line headline (about 4rem desktop), one-sentence lead, primary download button naming the OS, version line, Other platforms disclosure, GitHub link. The viewer recording window (max 1120 px wide) starts inside the fold and is visibly cut by it at 1440×900.

FORM: Pinned composition. seed: none (pinned) "구성참고 디자인 orca 웹 페이지", "데모 중심". Signature interaction: the feature explorer's active tab fills with the clip's playback progress; switching tabs crossfades the clip. Motion grammar: one settle of the hero window on load, 240 ms ease-out crossfades, nothing else moves.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

## Unresolved

- DESIGN.md does not exist for the app. This surface inherits the app's tokens from frontend/src/style.css.
