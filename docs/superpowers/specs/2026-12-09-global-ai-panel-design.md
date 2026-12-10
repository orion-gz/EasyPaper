# Global AI panel (design)

## Intent

Today every AI chat in EasyPaper has its own button, in its own place, with its own
look: the viewer's `#chat-toggle-btn` + `#chat-sidebar`, the library's `#chat-drawer`,
the compare screen, the Research Graph's `#rg-ask-ai-btn` / `#rg-chat-paper-btn` +
graph chat panel, and the Paper2Code chat panel. The whiteboard has no chat at all.

The user wants one AI button that works on every tab, opens the same panel everywhere,
and sends the right context for whatever that tab is showing. Conversations are listed
and switched by hand, like the Claude / ChatGPT / Gemini web apps, instead of one
permanent conversation per paper.

"Every tab" includes pages that have no AI today. Each screen gets questions that fit
what it shows: on the library, the user looks at their list and asks for papers to
read next or prerequisite papers; on the dashboard and reading history, the AI helps
the user study and manage their reading (which papers they left half-read, what kind
of questions they have been asking). It applies in both workspace modes (research and
general documents).

## Goals

- One entry point: a fixed button at the right end of the shell topbar
  (`.workspace-topnav`, the 48px bar that already holds the tab strip above every tab,
  document iframes included) plus `Cmd/Ctrl+J`.
- One panel UI, rendered by the shell, used for every target kind.
- Conversations are first-class: many per target, listed, switchable, deletable.
- Each target kind sends its own correct context with every question.
- The whiteboard gets AI chat.
- Pages without AI today (dashboard, library, reading history, notes, AI Chats) get
  chat with context built from what the page shows.
- Works the same in research and general-documents mode.
- All existing chat history survives the move.
- The old per-page chat UIs are removed.

## Non-goals

- Free-floating conversations that hop between targets (ChatGPT-style "context is
  whatever tab you are on"). Rejected by the user as too complex to manage for now.
- Full-text passage retrieval across the whole library. Page chats work from
  metadata, summaries, reading data and notes, not from paper bodies.
- LLM-generated conversation titles, renaming, sharing.
- Non-chat AI actions: whiteboard "AI build" / "AI fill", document-type "AI classify",
  translation, summaries. Those keep their own buttons.

## Anti-goals (failure even if it "works")

- An answer built from the wrong target's evidence (e.g. the panel switched to paper B
  but the question went out with paper A's context, or the reverse).
- Any existing conversation lost or split during migration.
- A page growing its own chat UI again next to the panel.
- Cost regression: resending full context every turn. Phase 3 per-turn behaviour (send
  only unseen evidence bodies to a live CLI session, `fresh_prompt` for a lost one,
  `restore_evidence` before citation validation) must hold per conversation.

## Constraints found in the code

- Document tabs run in same-origin iframes (`frontend/src/workspaceTabs.js` `makeFrame`).
  The viewer chat (`#chat-sidebar`, `sendChatMessage` in `main.js`) lives inside each
  iframe. The shell reaches a document through
  `frame.contentWindow.__easypaperDocument` (`documentWorkspaceRuntime.js`), and
  keydown inside an iframe is forwarded to the shell's `commandSearch.handleShortcut`
  and `handleTabShortcut`.
- `main.js` is ~968K. New panel code goes in its own modules, not in `main.js`.
- Storage today:
  - document chat: `chats` table keyed by `doc_id`
  - compare chat: `chats` rows keyed by `cmp_<hash>`, doc set in `compare_sessions`
  - Paper2Code chat: `paper2code_chats` table, CLI key `{doc_id}/paper2code`
  - graph chat: **not persisted**; threads live in a frontend `Map` in
    `researchGraphController.js`; CLI key `graph_<hash>` of user + node + thread + docs,
    so changing the selected node starts a new CLI session.
- CLI provider state per session key lives in provider meta (`chat_context_sent`,
  `sent_evidence` ledger, `sent_chars` rotation, `sent_page_images`, `generation`).
- Claude Code calls are serialized by a global lock; a second request waits.
- Startup migrations run in the lifespan background task with an `app_meta` marker
  (`migrate_cli_sessions_v1` / `cli_sessions_regrouped_v1`). `tests/conftest.py`
  `test_client` pre-sets the marker so the migration cannot race tests; a new
  migration needs the same.
- Frontend build has an i18n gate: every new string goes through `locales/`.
- Workspace modes: general-documents mode has no graph, whiteboard or Paper2Code pages
  (`workspaceTabsStore.js`). Mode-specific wording already goes through
  `documentUiCopy`.
- Processing policy: `ensure_documents_processing_allowed` refuses the whole request if
  any document is `local_only` and the provider is not local.
- Paper recommendations with hallucination filtering already exist:
  `get_reading_recommendations` (`services/knowledge_graph.py`) and Primer use an LLM
  plus OpenAlex verification (`reference_linker.resolve_reference`,
  `primer._is_plausible_match`).

## Approaches

1. **Picked: new shell panel module + per-target adapters.** A new module outside
   `main.js` renders the panel (conversation list, messages, composer, context chips).
   Each target kind supplies a small adapter: what the target is, how to collect its
   context at send time, which endpoint to stream from, what an evidence click does.
   Old chat UIs are deleted as each adapter lands. One UI and one code path, at the
   cost of porting every viewer chat feature to the shell (largest option, regression
   risk in the viewer).
2. Grow `#chat-drawer` (already a shell-level document chat in `main.js`) into the
   panel. Same porting work as 1, but keeps growing `main.js`. Nothing gained over 1.
3. Hybrid: shared button and conversation list, but document tabs keep the iframe's
   own `#chat-sidebar` and other tabs use a shell panel. Smallest, keeps viewer
   features intact, but leaves two chat UIs that drift apart again, and split view can
   show two panels. Fails the user's core complaint.

## Decided by the user

- Button at the top right (not a bottom floating button). Bottom-right is already
  taken by the viewer's `#floating-scroll-nav`, the whiteboard's `.wb-hud-bottom-right`,
  the graph's `.rg-zoom-controls` / `.rg-canvas-stats`, toasts and the upload popup.
- Conversations are bound to one target (approach "A"): a conversation started on
  paper A always uses paper A's context, wherever it is opened.
- Conversation list, switched by hand.
- Approach 1.
- The whiteboard must have AI chat.
- Every screen gets chat with context that fits it (see "Page targets"); dashboard and
  reading history answers aim at helping the user study and manage their reading.
- General-documents mode gets the same button and panel.

Carried over from the earlier design discussion (unchanged since):

- Context chips above the input, default picked by the rule
  "what you selected → what is on screen → the whole target".
- Split view: the panel follows the focused pane (`store.split.focused`).
- A generation in progress finishes into the conversation it started in, even if the
  panel switches away.
- Selection-based inline buttons (e.g. "ask AI" on a text selection, image capture)
  stay where they are and hand off to the panel: `openAiPanel({ quote })`.
- Paper2Code: with no code selected, the visible editor lines go as `quoted_code`.
- Whiteboard chat reuses `/chat/graph/stream` (`graph_context` + `related_doc_ids`)
  with a board-level conversation.
- Graph chat: the conversation is fixed per graph; the selected node is per-turn
  context, not part of the session key.
- While Claude Code's global lock holds another call, the panel shows a waiting state.

## Design

### Panel

```
┌ topbar ─────────────────────────────── [mode] [✦ AI] ┐
├──────────────────────────────┬───────────────────────┤
│                              │ [≡] 논문 A · 손실 함수… [+][×] │
│   focused tab content        │───────────────────────│
│   (shrinks while panel open) │  messages             │
│                              │                       │
│                              │───────────────────────│
│                              │ [선택한 문단 ×][p.4 화면]  │
│                              │ ┌───────────────────┐ │
│                              │ │ 질문 입력…      [↑] │ │
│                              │ └───────────────────┘ │
└──────────────────────────────┴───────────────────────┘
```

- Right side, below the topbar, full height, resizable (width remembered per viewer in
  `localStorage`). On wide screens it pushes the tab content; on narrow screens it
  overlays it, like `.document-narrow #chat-sidebar` does today.
- Header: list toggle `[≡]`, target label + conversation title, new conversation `[+]`,
  close `[×]`.
- `[≡]` opens the conversation list inside the panel: filter "this target" (default) /
  "all", rows with title, target label, relative time, delete in a row menu.
- Composer: context chips (removable), textarea, send/stop. Waiting state when the CLI
  lock is busy.
- Same button and `Cmd/Ctrl+J` toggle it from any tab, including inside document
  iframes (hook into the forwarded keydown path). Also a command in `commandSearch`.

### Targets

| Kind | Target id | Where it comes from | Endpoint | Per-turn context |
|------|-----------|---------------------|----------|------------------|
| `document` | `doc_id` | document tab; library "talk about this" | `/chat/stream` | selection / quote, current page, rendered page image, visible pages (from the iframe runtime) |
| `compare` | sorted doc ids (2–4) | library "talk about these" | `/chat/compare/stream` | — (whole set) |
| `graph` | the user's research graph | graph page | `/chat/graph/stream` | selected node(s), visible subgraph summary |
| `whiteboard` | `board_id` | whiteboard page | `/chat/graph/stream` (board variant) | selected items, items in viewport, else whole board; papers on board as `related_doc_ids` |
| `paper2code` | `doc_id` | Paper2Code page | `/paper2code/{doc_id}/chat/stream` | selected code, else visible editor lines, current file |
| `library` | workspace mode | library page | `/chat/page/stream` (new) | selected papers, else the list as filtered (folder / search / filters), else the whole library |
| `dashboard` | workspace mode | dashboard page | `/chat/page/stream` | the widgets' data |
| `history` | workspace mode | reading history page | `/chat/page/stream` | the period on screen, else all history |
| `notes` | workspace mode | notes page | `/chat/page/stream` | selected note, else visible notes, else all notes |
| `chats` | workspace mode | AI Chats page | `/chat/page/stream` | conversations on screen |

Library with papers selected still offers "talk about these" (`document` for one,
`compare` for several) as a chip action, but the page's own target is `library`.

The viewer adapter talks to the iframe through `__easypaperDocument` (new
`getAiContext()`; existing navigation for evidence clicks). Inline buttons inside the
iframe call the shell's `openAiPanel` through `window.parent`.

### Graph and whiteboard: context in a fixed session

Today `/chat/graph/stream` puts everything node-specific (focus node, the up-to-6 papers
picked from it, relations, per-paper tags/concepts/memos/figures, `graph_context`) in
the system prompt, which a CLI session only receives on its first turn, and labels each
turn's evidence `[논문 N]` by that turn's paper order. With the session fixed per
conversation, that would make `[논문 1]` mean different papers across turns. So:

- The system prompt becomes fixed (role, rules, citation format). Node, board text and
  per-paper metadata move into the per-turn block, the same way evidence moved in
  Phase 3.
- Paper numbers are stable for the whole conversation: a per-conversation paper ledger
  (doc id → number) in provider meta, next to the evidence ledger. A paper keeps its
  `[논문 N]` forever; a live CLI session gets a paper's metadata block only the first
  time it appears, later turns just reference the number; `fresh_prompt` carries all
  of them.
- Graph with nothing selected: a graph overview only (counts, clusters, paper titles),
  no per-paper dump. The current "first 5 research papers" fallback goes away.
- Whiteboard with no papers on it: board text only. No fallback to unrelated papers.

### Page targets

The client sends the page kind, workspace mode and selection / filter / period state.
The server builds the context from the database, not the client: a library can hold
hundreds of papers, and ownership and processing-policy checks belong on the server.

| Page | Context the server builds | What it is for |
|------|---------------------------|----------------|
| Library | per paper: title, authors, year, categories / tags, folder, read status, short summary | next paper to read, prerequisite papers, grouping, gaps |
| Dashboard | the data its widgets show: recent reading, reading time, timeline, recommendations, plus reading progress per paper and recent questions | study and reading management: what was left half-read, what to pick up next, how reading went this week |
| Reading history | per paper in the period: dates, time, progress (last page / total), chat questions asked | what was read, what was left half-read, what the user's questions show (recurring topics, questions with weak evidence) |
| Notes | note text, kind (memo / highlight / underline), page, source paper | organize and connect notes, make review questions |
| AI Chats | titles, targets, first questions and dates of the conversations on screen | review past questions, find topics still unresolved |

- Research mode, library and dashboard: when an answer names papers that are not in
  the library, the server checks them against OpenAlex after the answer, the same way
  `get_reading_recommendations` does, and attaches links; unverified ones are marked
  as unverified.
- General-documents mode: same pages, "documents" wording, no OpenAlex step; library
  questions are about finding and organizing documents.
- `local_only` documents: when the provider is not local, they are left out of the
  page context (instead of refusing the whole request) and the panel says how many
  were left out.
- Page context has a character budget; when the list is longer, the server keeps the
  selected / visible items first and summarizes the rest as counts.
- Page conversations are per workspace mode: the research library and the general
  library have separate conversations.

### Provider settings

Each kind keeps the provider setting it uses today, so `local_only` enforcement in
`processing_policy.provider_for_operation` is unchanged:
`document`/`compare` → `chat`, `graph` → `graph`, `whiteboard` → `whiteboard` (the board
variant of the graph endpoint must pick this one), `paper2code` → its per-request
provider / model / effort picker. Page targets use `chat`. The composer shows the
picker for the current kind.

### Which conversation the panel shows

- When the focused tab (or focused split pane) changes, the panel switches to that
  tab's target and shows the conversation last opened for that target, or an empty new
  one if it has none.
- Picking a conversation from the list opens it even if its target is not the focused
  tab. The header then names its target with an "open" link, page-level chips are not
  offered (that target is not on screen), and questions go out with the whole-target
  context. The next tab-focus change switches the panel back to following the tab.
- A conversation is created on the first sent message, not when `[+]` is pressed.
  Title = first question, trimmed to about 60 characters.

### Backend conversation model

- New `conversations` table: id, username, kind, target (doc id / board id / sorted
  doc-id set / graph), title, session key, created/updated times. Messages
  (`chats`, `paper2code_chats`) gain a `conversation_id`.
- The stream endpoints (the four existing ones and the new `/chat/page/stream`) take
  `conversation_id`. The server checks ownership and
  that the request's target matches the conversation, saves both messages into it, and
  uses the conversation's session key for the CLI session, provider meta and evidence
  ledger. Graph and whiteboard messages become persisted.
- New CLI session keys: `{doc_id}/conv/<id>` for document and Paper2Code conversations
  (so per-document cleanup still finds them), `conv_<id>` for graph, whiteboard,
  compare and page targets (same shape as today's `graph_` / `cmp_` keys).
- List / create / delete / read-messages endpoints for conversations. Deleting a
  conversation resets its CLI session; deleting a document cascades its conversations.

### Migration

One idempotent startup migration with its own `app_meta` marker, pre-set in
`conftest.py` `test_client`:

- each `doc_id` with `chats` rows → one `document` conversation
- each `cmp_` id → one `compare` conversation (doc set from `compare_sessions`)
- each document with `paper2code_chats` rows → one `paper2code` conversation
- graph chat has nothing persisted, nothing to migrate

Migrated conversations keep their old session key (`doc_id`, `cmp_<hash>`,
`{doc_id}/paper2code`) so live CLI sessions, provider meta and evidence ledgers carry
over untouched.

The migration only creates `conversations` rows; it never rewrites message rows.
A message with `conversation_id` NULL belongs to the legacy conversation of its
`doc_id` / `cmp_` key. Legacy conversation ids are deterministic (derived from username
+ legacy key), so desktop and server, each running the migration, produce identical
rows.

### Sync and export

`chats`, `compare_sessions` and `paper2code_chats` are synced (`library_sync.py`
`OFFLINE_USER_TABLES`, three-way merge) and exported (`data_transfer.py` `TABLES`).

- `conversations` joins both, as an `OPTIONAL_TABLES` entry, following the Paper2Code
  tables' precedent: a new peer accepts an old archive; an old peer needs updating.
- Because migrated ids are deterministic and old message rows are never rewritten, the
  merge sees no conflicts on existing rows.
- New conversation ids are random (uuid hex) so two devices never collide. Graph and
  whiteboard conversations sync like the rest.

### Deletion

- `document` and `paper2code` conversations go with their document, as `chats` rows do
  today.
- `compare` conversations survive a paper's deletion, as compare history does today
  (`db_delete_document` keeps it). If any of its papers is gone, the conversation opens
  read-only with a short notice.
- `whiteboard` conversations go with their board. A paper removed from a board just
  drops out of the next turn's context.

### What gets removed

- Viewer: `#chat-toggle-btn`, `#chat-sidebar`, `#chat-resizer` and their code.
- Library: `#chat-drawer`, overlay, `openChatDrawer` and its row actions (become
  "open AI panel" for that paper).
- Compare: `#compare-screen` and the `#compare?` route (it is only a chat). Library
  multi-select "compare" opens the panel with a `compare` target.
- Graph: `#rg-ask-ai-btn`, `#rg-chat-paper-btn`, the graph chat panel and its thread
  `Map`.
- Paper2Code: the chat panel in `paper2codeChat.js`.
- The AI Chats page (`aiChatsPage.js`) becomes the full conversation list across kinds;
  a row opens the panel on that conversation.
- Old deep links (`#viewer?chat=1`, `#viewer?question=N`, `#compare?…`) open the panel
  on the matching conversation instead.

### Rollout in four shippable steps

1. Backend model, endpoints, migration; panel module; `document` target (viewer and
   library). Remove viewer chat and `#chat-drawer`.
2. `graph`, `whiteboard` (new), `compare`. Remove graph chat and compare screen.
3. `paper2code`. Remove the P2C chat panel. Switch the AI Chats page.
4. Page targets (`library`, `dashboard`, `history`, `notes`, `chats`) with
   `/chat/page/stream`, OpenAlex check, and general-documents mode wording.

Old UIs keep working on their old endpoints until their step replaces them.

### Updates decided on 2026-12-10

- Selection buttons stay: the PDF selection menu's and the Paper2Code editor's "AI에게
  질문" open the panel with a quote. The graph node detail's AI button stays and opens the
  panel on the graph target (the selected node's papers are the context). The graph HUD
  "AI에게 질문" pill goes.
- AI Chats page: the "대화" action shows the conversation in a chat view inside the page
  (list left, thread and composer right), not in the side panel. This replaces "a row
  opens the panel on that conversation" above.
- Every target (paper, graph, whiteboard, Paper2Code, compare): with no remembered
  conversation, the panel enters the target's most recent conversation; an empty new one
  only when the target has none. This replaces "or an empty new one if it has none".

## My calls (not discussed with the user)

- Push layout on wide screens, overlay on narrow.
- Conversation created on first message; title from the first question; delete but no
  rename.
- A conversation opened from the list for a target that isn't on screen still works,
  with whole-target context only.
- Keep the four existing stream endpoints and add `conversation_id`, instead of one new
  unified endpoint.
- Session key shapes and "migrated conversations keep their old key".
- Graph/whiteboard: fixed system prompt, per-turn node/board/paper blocks, stable paper
  numbers per conversation; no "first 5 papers" fallback.
- Provider settings stay per kind as today.
- Sync: `conversations` as an optional synced table, deterministic legacy ids, NULL
  `conversation_id` = legacy conversation, no rewrite of old message rows.
- Deletion follows today's per-kind behaviour; compare with a deleted paper is
  read-only.
- Page targets: one new endpoint; the server builds context from page state; per-page
  context as in the "Page targets" table; page conversations per workspace mode;
  `local_only` documents left out with a notice instead of refusing; page targets use
  the `chat` provider.
- Library with a selection: the page target stays `library`; "talk about these" opens
  `document` / `compare` as a chip action.

## Left to the builder

- Full inventory of viewer chat features to port: start from the `#chat-sidebar` DOM
  and `sendChatMessage` / `buildChatWelcomeHtml` in `main.js` (rendering, KaTeX, code
  blocks, evidence chips and verification, regenerate / verify, quotes and captures,
  page image, starter chips, question navigation, copy, input expand, stop), plus the
  Paper2Code provider/model/effort picker.
- Every reader of `chats` by `doc_id` (search, reading history, dashboard counts,
  `/chat/{session_id}/history`, `/chat/sessions`) moved to conversations.
- How graph/whiteboard rows fit the `chats.doc_id` foreign key (check how `cmp_` rows
  satisfy it today).
- Board-variant system prompt wording for `/chat/graph/stream` and how the board is
  serialized into `graph_context` (12k char limit).
- Page context budget size, summary wording per page, and the per-page system prompts.
- Whether page conversations need the CLI evidence ledger (they cite no passages) or
  just a fixed system prompt plus per-turn page context.
- Narrow-width breakpoint, panel min/max width, animations.
- Tests: backend pytest for conversations API, migration, session keys and per-turn
  evidence per conversation; chromium e2e for open/switch/split behaviour (note the
  spotlight command-count test); a real-CLI smoke per target kind.
