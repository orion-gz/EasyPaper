<div align="center">

![EasyPaper](https://shieldcn.dev/header/surface.svg?title=EasyPaper&subtitle=Workspace+for+documents+with+AI&mode=dark)

[![badge](https://shieldcn.dev/badge/README-Korean.svg?theme=blue)](./README.md)

[![Stars](https://shieldcn.dev/github/stars/orion-gz/EasyPaper.svg)](https://github.com/orion-gz/EasyPaper/stargazers)
[![badge](https://shieldcn.dev/github/orion-gz/EasyPaper/release.svg)](https://github.com/orion-gz/EasyPaper/releases) [![badge](https://shieldcn.dev/badge/Website-Download-1a1a1d.svg?logo=githubpages&logoColor=fff)](https://orion-gz.github.io/EasyPaper/) [![badge](https://shieldcn.dev/github/orion-gz/EasyPaper/ci.svg)](https://github.com/orion-gz/EasyPaper/actions)
[![Last Commit](https://shieldcn.dev/github/last-commit/orion-gz/EasyPaper.svg)](https://github.com/orion-gz/EasyPaper/commits/main)

![Runs on MacOS](https://shieldcn.dev/badge/Runs%20on-MacOS-000000.svg?mode=light&logo=apple&logoColor=fff) ![Runs on Windows](https://shieldcn.dev/badge/Runs%20on-Windows-0078D4.svg?logo=windows&logoColor=fff) ![Runs on Linux](https://shieldcn.dev/badge/Runs%20on-Linux-FCC624.svg?logo=linux&logoColor=000)

</div>

EasyPaper is a web and desktop workspace for translating, reading, annotating, and discussing PDFs with AI. Use local Ollama, Gemini, Claude, OpenAI, or supported CLI providers including Antigravity, Claude Code, and Codex.

<p align="center">
  <img src="./image/main.png" alt="EasyPaper workspace" width="100%">
</p>

## Two reading modes

| Mode | For | What it emphasizes |
|---|---|---|
| Research mode | Papers, surveys, theses, preprints, and academic reports | Paper structure, methods, evidence, citations, pre-reading briefs, related work ranking, research graphs, comparisons, and writing assistance |
| General document mode | Technical documentation, books, articles, reports, manuals, policies, presentations, and other general documents | Document-aware translation, summaries, vocabulary, focused Q&A, full-text search, and document overviews |

Add documents by uploading a PDF or by pasting a PDF link or web article address into **Import from web**. General document mode lets you use features appropriate to the purpose and type of each document.

## Lab Mode

Use a shared EasyPaper server for accounts, documents, and AI services from the web or a connected desktop app. Administrators can manage member accounts and shared models and configure SSH connections to inference servers. You can also install the server by giving a CLI agent the prompt generated in Settings → Lab mode. [Lab Mode setup guide](./docs/lab-mode.md)

## Remote server connection and sync

Switch between local use and a remote EasyPaper server in the desktop app. Sync libraries in both directions and open locally cached remote documents offline. [Desktop remote server guide](./docs/desktop-remote-server.md)

## Features

### Read and translate

- Side-by-side source and AI translation with sentence-level alignment, or source-only reading for documents that need no translation
- Preview overlays and AI explanations for citations, figures, tables, and equations in research PDFs, with pinnable previews and PDF regions; click an equation to have it explained
- Your own glossary, for terms that should always be translated your way
- Highlights, annotations, Markdown memos, and annotated PDF export
- Background document analysis and text recognition (OCR) for scanned PDFs, collapsible outline, return to the previous reading position, and focus reading

### Ask AI

- An AI panel that opens on any screen with `Ctrl/Cmd+J`; select a citation in an answer to jump to the source sentence
- Interactive widgets inside answers, such as architecture diagrams, equation plots, comparison tables, and quizzes; type `/a2ui` in the composer to request them
- Workspace search and command palette (`Ctrl/Cmd+K`) that also look inside documents and their translations, and library-wide questions answered with links to the source pages
- An AI Chats page to browse, pin, lock, and delete past conversations

### Research and write (Research mode)

- Pre-reading briefs that show a paper's prior limitations, key idea, structure, and results in one picture
- [Related work ranking](./docs/features/reference-analysis.md) that picks the ten most related references and explains why each is cited
- Writing assistant that finds evidence for your sentences in your library, checks the citations in a draft, and drafts related work with every sentence linked to its source passages
- Research graph and whiteboard for seeing how papers relate, and Paper2Code for finding or implementing a paper's core code

### Library and integrations

- Import papers by DOI, arXiv ID, BibTeX, or CSL-JSON
- Copy BibTeX or `\cite{}`, export `.bib`, RIS, or CSL-JSON, and export Obsidian notes
- Two-way Zotero sync for collections, bibliographic data, tags, and notes
- Your own tags and document notes, reading history and analytics, paper recommendations, and document processing progress and retries in the task center
- ZIP backup and import for documents, translations, chats, annotations, and reading history

The interface is available in Korean, English, Japanese, and Simplified Chinese.

## Quick start

### Desktop app

You can download the installer for your platform from the [download page](https://orion-gz.github.io/EasyPaper/) or the [latest release](https://github.com/orion-gz/EasyPaper/releases/latest). The Tauri desktop app includes the backend sidecar, so no additional Python or Node.js installation is required.

| OS | Installer |
|---|---|
| Windows | `.msi` or `.exe` |
| macOS (Apple Silicon) | `_aarch64.dmg` |
| Linux | `.AppImage`, `.deb`, or `.rpm` |

At first launch, choose and configure an AI Provider in the onboarding flow. Unsigned desktop builds can trigger an operating-system security warning.

> [!IMPORTANT]
> **Note**
> macOS: Because the app is not fully signed, recent versions of macOS (Ventura and later) may show the misleading message “The application cannot be opened because it is damaged” instead of allowing you to bypass the warning with right-click → Open. The file is not actually damaged; this is caused by the quarantine attribute added during download. Remove it in Terminal with the command below, then try again.
> ```bash
> xattr -cr /Applications/EasyPaper.app
> ```
> Windows: On the “Windows protected your PC” screen, select More info → Run anyway to install normally.

### Run from source

Requirements: Python 3.8+, Node.js 20.19+ or 22.12+, and npm. Ollama is optional.
The scripts below make setup and startup straightforward.

```bash
git clone https://github.com/orion-gz/EasyPaper.git
cd EasyPaper
./scripts/sh/setup.sh
./scripts/sh/start.sh
```

On Windows, run `scripts\bat\setup.bat`, then `scripts\bat\start.bat`. Open `http://localhost:8000` after the server starts.

## Docker

```bash
git clone https://github.com/orion-gz/EasyPaper.git
cd EasyPaper
docker compose up -d --build
```

Open `http://localhost:8000`. Data is persisted in the `/data` volume. To stop the service, run `docker compose down`.

## Initial account

| Field | Value |
|---|---|
| Username | `admin` |
| Password | `admin` |

On a web (server) install, the first sign-in requires a new password before anything else. The desktop app only accepts connections from the same computer, so it works right away; you can still change the password in Settings.

## Testing

```bash
cd backend
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python -m pytest tests/ -v
```

```bash
cd frontend
npm install
npm run build
npm run test:e2e
```

## CLI-based AI Providers

EasyPaper detects installed and authenticated `agy`, `claude`, and `codex` CLIs at startup. Select any detected provider from the model picker; API providers and Ollama remain available as alternatives.

See [CHANGELOG.md](./CHANGELOG.md) for release notes.

## License

EasyPaper is licensed under the [GNU AGPL-3.0](./LICENSE).
