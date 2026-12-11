---
version: 1
slug: "website-index-html"
primary_target: "website/index.html"
related_targets: []
---

# Release page (website/index.html)

Scope: public download page for the EasyPaper desktop app on GitHub Pages. Mode: Persuade.

Audience: researchers and students who read PDFs (often papers in a second language). Job: understand what the app does, trust it from real UI, download the right installer, start. Proof: real-UI screen recordings of six features with sample arXiv papers; facts only from README/PRODUCT.md; no testimonials or numbers. Constraints: ko/en, light/dark from system, static files, relative URLs under /EasyPaper/.

Owner answers (2026-12-11): demo-first hero like orca.dev. First build inherited the app's slate and blue; the owner rejected it as reading AI-generated and asked for an unslop / frontend-design / impeccable pass. The app's blue now lives only inside the recordings.

## Direction contract

THESIS: The page reads like a well-made paper with the app pinned inside it: recordings are figures with numbered captions, and nothing in the chrome competes with them. It refuses the centred SaaS hero, blue buttons, pill tabs and equal icon cards.

OWN-WORLD: Printed paper and ink at a reading desk. Paper-white ground (#fbfbfa), ink text (#1a1a1d), graphite ramp at night (#141415). One mark colour: highlighter yellow, used only as a highlight behind text (text selection, the active feature). Buttons are ink on paper (paper on ink at night). Pretendard Variable for everything, 600 headings, hairline rules instead of cards, 10/12 px radii.

STORY: The visitor reads what EasyPaper does in one left-aligned headline, presses the download button that names their OS, watches the app translate and annotate a real paper, and finds the steps and fixes below.

FIRST VIEWPORT: Nav: wordmark left, section links, GitHub, ko/en, Download right, on solid paper with a hairline. Hero: headline left (7 of 12 columns), lead and actions right (5 columns) aligned to the headline's last line; download button, version line and Other platforms under the lead. Below, the viewer recording spans the container and is cut by the fold at 1440×900; its caption reads "Figure 1".

FORM: Redesign of the pinned composition ("구성참고 디자인 orca 웹 페이지"). seed: none — no concept roll ran (no image generation in this session, so the build was code-led). The owner rejected the previous look ("테마 스타일 자체가 너무 AI 스러운데 ... 제거해줘") without naming a new one; the paper, ink and highlighter world is the builder's choice, pending the owner's confirmation. Signature interaction: the active feature's label is highlighted with a highlighter stroke that sweeps across it as its clip plays. Motion: one fade-and-rise of the hero window on load; colour changes on hover; nothing else moves.

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
