# Global AI Panel — Step 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship rollout step 1 of the global AI panel. It adds the conversation model (backend) and the shell-level AI panel with its top-right button and `Cmd/Ctrl+J`, and wires up the `document` target. It also removes the viewer's in-iframe chat and the library `#chat-drawer`.

**Architecture:** A `conversations` table sits beside the existing `chats` rows. Old per-document chat history becomes a "legacy" conversation:
- its id is derived from its key;
- its message rows have `conversation_id` NULL and are never rewritten.

`/chat/stream` gains `conversation_id` / `new_conversation`, and each conversation gets its own CLI session key.

On the frontend, a new `src/aiPanel/` package renders one panel in the shell:
- a pure state module decides which conversation is shown;
- a document adapter talks to the focused document iframe through `__easypaperDocument`;
- inline "ask AI" entry points inside the iframe hand off to the shell with `window.parent.__easypaperAiPanel.open(...)`.

**Tech Stack:**
- Backend: FastAPI, SQLite (`services/db.py` `get_db`), pytest.
- Frontend: vanilla ES modules (Vite), `node --test` unit tests with the hand-rolled fake DOM used in `tests/paper2codeChat.test.js`, Playwright e2e with mocked `/api/**` routes (`tests/e2e/helpers.js`).

**Spec:** `docs/superpowers/specs/2026-12-09-global-ai-panel-design.md`. This plan implements its "Rollout" step 1. Steps 2–4 (graph/whiteboard/compare, Paper2Code, page targets) get their own plans after this lands, because they consume the interfaces defined here.

**Deviation from the spec (flagged for review):**
- **The change:** the spec asks for "one idempotent startup migration". This plan instead creates legacy conversation rows lazily and idempotently (`ensure_legacy_conversations`, `INSERT OR IGNORE` with deterministic ids) whenever conversations are listed or resolved.
- **Why:** the rows are byte-identical to what the migration would write. The lazy version also covers history that arrives later through sync or import. It also removes the startup-vs-test race that already caused a CI flake (`conftest.py` had to pre-set the CLI migration marker).

## Global Constraints

- **Entry points:**
  - The AI button is appended to `.workspace-topnav-actions` (the shell's 48px topbar) as the last item. It is never a floating bottom button.
  - `Cmd/Ctrl+J` toggles the panel from the shell and from inside document iframes.
- **Where code lives:** new panel code goes under `frontend/src/aiPanel/`. `frontend/src/main.js` only loses code and gains imports.
- **Conversation rules:**
  - A conversation is bound to one target. It is created on the first sent message, not when `[+]` is pressed.
  - Title = the first question with any quote payload stripped, whitespace collapsed, trimmed to 60 characters plus `…`.
  - Conversations can be deleted but not renamed.
- **Ids and keys:**
  - New conversation ids are `uuid.uuid4().hex`.
  - Legacy ids are `"legacy_" + sha256(session_key).hexdigest()[:24]`.
  - Existing `chats` rows are never updated to set `conversation_id`.
  - CLI session key for a new `document` conversation: `f"{doc_id}/conv/{conversation_id}"`. A legacy conversation keeps its old key (`doc_id`).
- **Phase 3 per-turn behaviour holds per conversation:** only unseen evidence bodies go to a live CLI session, `fresh_prompt` is sent for a lost session, and `restore_evidence` runs before `validate_evidence_citations`.
- **i18n:** every new UI string goes through `frontend/src/locales/{ko,en}/chat.json` (`npm run build` runs `validate:i18n`).
- **Layout:**
  - The panel pushes the tab content at viewport width ≥ 1024px and overlays it below that.
  - Width is resizable between 320px and 640px, default 400px, and remembered in `localStorage` key `easypaper_ai_panel_width` (inside try/catch).
- **Backend test command:** `cd backend && .venv/bin/python -m pytest -q`. The venv lives at `/home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python`.
  - Expected failures that are unrelated to this work: `test_lab_model_management::test_ssh_gpu_query...`, `test_ssh_connections` and `test_ssh_integration` (asyncssh).
  - Delete the junk `backend/easypaper.db` after a run.
- **Frontend checks:** `cd frontend && npm run test:unit`, `npm run build`, `npx playwright test <spec>`.
  - `spotlight-actions.spec.js` already expects 42 commands while main has 44. That failure predates this work. Update its count only by the commands this plan adds or removes, and say so in the commit.
- **Commits:** every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Tab switch while an answer streams:**
   - The finished answer lands in the conversation it started in.
   - The panel shows the new tab's conversation, unpolluted.
   - When the user returns, the finished answer is there.
   - Pinned by `test_stream_finishes_into_origin_conversation` (Task 7) and the e2e `answer streams into its own conversation after tab switch` (Task 9).
2. **Two conversations on one paper:** turn 1 of conversation B must receive full evidence bodies even if conversation A already saw the same evidence. The evidence ledger is keyed by CLI session key. Pinned by `test_new_conversation_has_its_own_evidence_ledger` (Task 3).
3. **Legacy history:**
   - It shows up as exactly one conversation, and only once, even after new conversations are created on the same paper.
   - New messages never leak into it.
   - Pinned by `test_legacy_history_stays_separate_from_new_conversations` (Task 1).
4. **Quote from a PDF selection while the panel shows another target's conversation (or is closed):**
   - The panel opens on that paper's conversation with the quote chip.
   - The quote never attaches to the other conversation.
   - Pinned by `test_quote_retargets_to_quoting_document` (Task 7).
5. **The paper behind an open conversation is deleted:**
   - The server answers 404 `conversation_not_found` to a send.
   - The panel shows the error inline and keeps the typed text.
   - Pinned by `test_stream_rejects_conversation_of_deleted_document` (Task 3) and the e2e in Task 9.

---

## File Structure

**Backend**
- Modify `backend/services/db.py`:
  - in `init_db`, create the `conversations` table and add a `conversation_id` column to `chats` and `paper2code_chats`;
  - give `db_save_chat_message` and `db_get_chat_history` a `conversation_id` parameter;
  - make `db_delete_document` drop the document's conversations.
- Create `backend/services/conversations.py`: legacy ids, lazy legacy rows, create / get / list / delete, title helper.
- Create `backend/routers/conversations.py`: `GET /conversations`, `GET /conversations/{id}/messages`, `DELETE /conversations/{id}`.
- Modify `backend/main.py`: register the router.
- Modify `backend/routers/chat.py`: `ChatRequest.conversation_id` / `new_conversation`; CLI key and message storage per conversation; `conversation` SSE event.
- Modify `backend/services/data_transfer.py` and `backend/services/library_sync.py`: export, import and sync the `conversations` table.
- Modify `backend/services/workspace_search.py`: question results carry `conversation_id` and `message_id`.
- Tests:
  - `backend/tests/test_conversations.py` (new)
  - additions to `test_user_data_transfer.py`
  - additions to `test_library_sync.py`

**Frontend**
- Create `frontend/src/aiPanel/chatFormat.js`: chat HTML formatting moved out of `main.js`.
- Create `frontend/src/aiPanel/panelState.js`: pure state for which target and conversation are shown, and where a stream writes.
- Create `frontend/src/aiPanel/aiPanel.js`: panel DOM, button, shortcut, resize, list, thread, composer, send flow.
- Create `frontend/src/aiPanel/documentAdapter.js`: the `document` target, backed by the focused iframe runtime.
- Create `frontend/src/styles/ai-panel.css`.
- Modify `frontend/src/api.js`: conversation client functions; `streamChatAPI` conversation fields.
- Modify `frontend/src/workspaceTabs.js`: adapter `focusChanged(tab)`; api `focusedTab()` / `focusedRuntime()`; Cmd/Ctrl+J forwarding.
- Modify `frontend/src/documentWorkspaceRuntime.js`:
  - add runtime methods `getAiContext()`, `openEvidence(...)`, `createMemoFromAnswer(...)`;
  - drop the `chat` side-panel tab.
- Modify `frontend/src/commandSearch.js`: `ask` / `new-chat` / `summarize` route to the panel; question results open the conversation.
- Modify `frontend/src/main.js`:
  - import the moved formatters;
  - `askAIAssistant` / `askAIAssistantImage` hand off to the panel;
  - remove viewer chat, chat drawer and their listeners;
  - redirect `openChat`, graph `openGraphPaperChatDrawer`, `#viewer?chat=1` / `question=`.
- Modify `frontend/index.html`: delete `#chat-sidebar`, `#chat-resizer`, `#chat-toggle-btn`, `#chat-drawer`, `#chat-drawer-overlay`.
- Modify `frontend/src/locales/{ko,en}/chat.json`.
- Tests:
  - `frontend/tests/chatFormat.test.js`, `frontend/tests/aiPanelState.test.js`, `frontend/tests/aiPanelApi.test.js` (new);
  - e2e `frontend/tests/e2e/ai-panel.spec.js` (new);
  - port `chat-quote`, `chat-question-nav`, `chat-input-expand`, `chat-grounding-parity`, `chat-stream-race`, `chat-ime-enter`, `chat-code-layout` specs to the panel.

---

### Task 1: Conversation storage

**Files:**
- Modify: `backend/services/db.py` (`init_db` near the `chats` column migrations ~line 273; `db_save_chat_message` ~1309; `db_get_chat_history` ~1393; `db_delete_document` ~1132)
- Create: `backend/services/conversations.py`
- Test: `backend/tests/test_conversations.py`

**Interfaces:**
- Produces:
  - `legacy_conversation_id(session_key: str) -> str`
  - `conversation_title(text: str) -> str`
  - `ensure_legacy_conversations(username: str) -> None`: document kind only in this step.
  - `create_conversation(username: str, kind: str, target: str, title: str) -> dict`
  - `get_conversation(conversation_id: str, username: str) -> dict | None`: calls `ensure_legacy_conversations` first.
  - `list_conversations(username: str, kind: str | None = None, target: str | None = None) -> list[dict]`: each row carries `last_message_at`; sorted by `last_message_at`, falling back to `created_at`, descending.
  - `delete_conversation(conversation_id: str, username: str) -> bool`
  - `conversation_messages(conversation: dict) -> list[dict]`: same shape as `db_get_chat_history(..., include_revision=True)`.
  - A conversation dict has the keys `id, username, kind, target, title, session_key, legacy, created_at`.
  - `db_save_chat_message(doc_id, role, content, conversation_id: str | None = None)`
  - `db_get_chat_history(doc_id, include_revision=False, conversation_id: str | None = None)`
- Schema:
  - `conversations(id TEXT PRIMARY KEY, username TEXT NOT NULL, kind TEXT NOT NULL, target TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', session_key TEXT NOT NULL, legacy INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`
  - index on `(username, kind, target)`
  - `ALTER TABLE chats ADD COLUMN conversation_id TEXT` (plus an index), and the same column on `paper2code_chats`
  - no foreign key, because graph and page targets are not documents

- [ ] **Step 1: Write the failing tests**

```python
def test_legacy_conversation_id_is_deterministic():
    from services.conversations import legacy_conversation_id
    assert legacy_conversation_id("doc-1") == legacy_conversation_id("doc-1")
    assert legacy_conversation_id("doc-1").startswith("legacy_") and len(legacy_conversation_id("doc-1")) == 31

def test_conversation_title_strips_quote_payload_and_trims():
    from services.conversations import conversation_title
    assert conversation_title('[인용된 본문 내용 (Page 2, chars 1-9)]:\n"abc"\n\n[질문]:\n  what   is this ') == "what is this"
    assert conversation_title("[인용된 이미지 (Page 3)|qimg_1]\n\n질문:\n표 설명") == "표 설명"
    assert conversation_title("x" * 80) == "x" * 60 + "…"

def test_legacy_history_stays_separate_from_new_conversations(isolated_dirs):
    db = isolated_dirs["db"]
    # doc "d1" owned by testuser with two legacy rows
    ...save document d1...
    db.db_save_chat_message("d1", "user", "old question")
    db.db_save_chat_message("d1", "assistant", "old answer")
    from services.conversations import create_conversation, list_conversations, conversation_messages, legacy_conversation_id
    new = create_conversation("testuser", "document", "d1", "fresh")
    db.db_save_chat_message("d1", "user", "new question", conversation_id=new["id"])
    rows = list_conversations("testuser", kind="document", target="d1")
    assert sorted(r["id"] for r in rows) == sorted([new["id"], legacy_conversation_id("d1")])
    legacy = next(r for r in rows if r["legacy"])
    assert legacy["title"] == "old question" and legacy["session_key"] == "d1"
    assert [m["content"] for m in conversation_messages(legacy)] == ["old question", "old answer"]
    assert [m["content"] for m in conversation_messages(new)] == ["new question"]
    assert new["session_key"] == f"d1/conv/{new['id']}"
    list_conversations("testuser")  # second ensure is a no-op
    assert len(list_conversations("testuser", kind="document", target="d1")) == 2

def test_duplicate_guard_is_scoped_to_conversation(isolated_dirs):
    # same content saved into legacy and into a new conversation: both rows exist
    ...
    assert db.db_save_chat_message("d1", "user", "same", conversation_id=new["id"]) is not None

def test_delete_conversation_removes_messages_and_resets_cli(isolated_dirs, monkeypatch):
    resets = []
    monkeypatch.setattr("services.library.reset_cli_session", resets.append)
    ...
    assert delete_conversation(new["id"], "testuser") is True
    assert conversation_messages(new) == [] and resets == [new["session_key"]]
    assert delete_conversation(new["id"], "otheruser") is False

def test_deleting_document_drops_its_conversations(isolated_dirs):
    ...
    db.db_delete_document("d1")
    assert list_conversations("testuser", target="d1") == []
```

Fill the `...` with the document-saving pattern from `tests/test_grounded_screen_context.py::_chat_document` (`db_save_document(doc_id, "testuser", ...)`).

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `cd backend && .venv/bin/python -m pytest tests/test_conversations.py -q`
Expected: FAIL (`ModuleNotFoundError: services.conversations`).

- [ ] **Step 3: Implement schema, db helpers and `services/conversations.py`**

- **Message filter:** use `c.conversation_id IS ?`, so `None` selects legacy rows. Existing callers keep seeing only the legacy history. The duplicate-last-message guard in `db_save_chat_message` uses the same `IS ?` scope.
- **`ensure_legacy_conversations`:** `INSERT OR IGNORE` one row per distinct `chats.doc_id` that belongs to a live document of the user, is not `cmp_%`, and has a NULL `conversation_id`:
  - `kind='document'`, `target=doc_id`, `session_key=doc_id`, `legacy=1`;
  - title = `conversation_title` of the first user message;
  - `created_at` = the first message's `created_at`.
- **`db_delete_document`:** also runs `DELETE FROM conversations WHERE kind IN ('document','paper2code') AND target = ?`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `cd backend && .venv/bin/python -m pytest tests/test_conversations.py -q`
Expected: PASS

- [ ] **Step 5: Commit** — `feat(chat): conversation storage with legacy per-document history`

---

### Task 2: Conversations API

**Files:**
- Create: `backend/routers/conversations.py`
- Modify: `backend/main.py` (add `app.include_router(conversations_router.router, prefix="/api", dependencies=[Depends(get_current_user)], tags=["Conversations"])` next to the chat router, line ~166)
- Test: `backend/tests/test_conversations.py`

**Interfaces:**
- Consumes: Task 1 functions.
- Produces:
  - `GET /api/conversations?kind=&target=` returns `{"conversations": [ {id, kind, target, title, legacy, created_at, last_message_at} ]}`. `session_key` and `username` are never exposed.
  - `GET /api/conversations/{id}/messages` returns `{"conversation": {...}, "messages": [...]}`, or 404 `conversation_not_found`.
  - `DELETE /api/conversations/{id}` returns `{"status": "deleted"}`, or 404.
  - A `document` target that is deleted (`is_deleted`) or not owned by the caller is filtered out of lists, and its messages read returns 404.

- [ ] **Step 1: Write the failing tests**

```python
def test_conversation_endpoints_list_read_delete(test_client, isolated_dirs):
    ...doc d1 with legacy rows + one new conversation...
    listed = test_client.get("/api/conversations", params={"kind": "document", "target": "d1"}).json()["conversations"]
    assert {c["legacy"] for c in listed} == {0, 1} and "session_key" not in listed[0]
    body = test_client.get(f"/api/conversations/{new_id}/messages").json()
    assert body["conversation"]["id"] == new_id and [m["content"] for m in body["messages"]] == ["new question"]
    assert test_client.delete(f"/api/conversations/{new_id}").json() == {"status": "deleted"}
    assert test_client.get(f"/api/conversations/{new_id}/messages").status_code == 404

def test_conversations_of_other_users_are_invisible(test_client, isolated_dirs):
    ...conversation created for "otheruser"...
    assert test_client.get(f"/api/conversations/{other_id}/messages").status_code == 404
    assert test_client.delete(f"/api/conversations/{other_id}").status_code == 404
```

- [ ] **Step 2: Run and confirm failure**

Run: `cd backend && .venv/bin/python -m pytest tests/test_conversations.py -q -k endpoints or invisible`
Expected: FAIL (404 on the route itself)

- [ ] **Step 3: Implement the router.** It is thin: map `None` to a 404 `HTTPException(detail={"code": "conversation_not_found"})`.

- [ ] **Step 4: Run and confirm it passes**

- [ ] **Step 5: Commit** — `feat(chat): conversations list/read/delete API`

---

### Task 3: `/chat/stream` per conversation

**Files:**
- Modify: `backend/routers/chat.py` (`ChatRequest` ~line 71; `chat_stream` 217–424)
- Test: `backend/tests/test_conversations.py`

**Interfaces:**
- Consumes: `get_conversation`, `create_conversation`, `conversation_title`, `db_save_chat_message(..., conversation_id=)`.
- Produces:
  - `ChatRequest.conversation_id: Optional[str] = Field(default=None, max_length=64)`.
  - `ChatRequest.new_conversation: bool = False`.
  - Resolution rules:
    - `conversation_id` given: the conversation must exist for the user with `kind == "document"` and `target == session_id`. Otherwise 404 `conversation_not_found`, or 400 `conversation_target_mismatch`.
    - `new_conversation`: create it before streaming and emit the `conversation` SSE event `{id, kind, target, title}` before `context`.
    - neither: the legacy behaviour (CLI key = `session_id`, rows with NULL `conversation_id`).
  - The CLI key goes to `stream_chat(session_id=...)` and `get_sent_evidence(...)`.
  - `retrieve_context`, `restore_evidence`, translation lookups and `save_chat_quote_image` keep using the document id.
  - Both saved messages carry the conversation id.
  - The deferred chapter-summary early return must not create a conversation. Create it only on the streaming path.
  - Waiting state: when the chat provider is `claude_code` and its global call lock (`_get_claude_code_call_lock()`, `services/llm_client.py` ~1694) is held, emit `queued` `{reason: "provider_busy"}` right after `context`. Expose the check as `claude_code_busy() -> bool` in `llm_client.py` and import it into `routers/chat.py`, so the router does not reach into a private.

- [ ] **Step 1: Write the failing tests** (reuse `_chat_document` / `_events` from `test_grounded_screen_context.py`. Import them, don't copy.)

```python
def test_new_conversation_streams_with_its_own_cli_key(test_client, grounded_doc, monkeypatch):
    seen = []
    async def fake_stream(system_prompt, messages, session_id=None, turn_evidence=(), **kw):
        seen.append(session_id); yield "Answer [E:" + turn_evidence[0]["evidence_id"] + "]."
    monkeypatch.setattr(chat_router, "stream_chat", fake_stream)
    events = _events(test_client.post("/api/chat/stream", json={
        "session_id": "grounded-doc", "new_conversation": True,
        "messages": [{"role": "user", "content": "What does Figure 1 show?"}]}))
    assert events[0][0] == "conversation"
    conv = events[0][1]
    assert conv["title"] == "What does Figure 1 show?" and seen == [f"grounded-doc/conv/{conv['id']}"]
    msgs = test_client.get(f"/api/conversations/{conv['id']}/messages").json()["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert test_client.get("/api/chat/grounded-doc/history").json()["history"] == []  # legacy untouched

def test_new_conversation_has_its_own_evidence_ledger(test_client, grounded_doc, monkeypatch):
    # conversation A answers turn 1 (ledger for key A records the evidence);
    # conversation B turn 1 must get the full body, not "supplied earlier".
    ...
    assert "supplied earlier in this conversation" not in turn_block_seen_by_b

def test_queued_event_when_claude_code_is_busy(test_client, grounded_doc, monkeypatch):
    monkeypatch.setattr("config.get_chat_provider", lambda: "claude_code")
    monkeypatch.setattr(chat_router, "claude_code_busy", lambda: True)
    ...fake stream_chat as above...
    names = [name for name, _ in _events(response)]
    assert names.index("queued") == names.index("context") + 1

def test_stream_rejects_conversation_of_other_target(test_client, grounded_doc, isolated_dirs):
    ...conversation on "other-doc"...
    r = test_client.post("/api/chat/stream", json={"session_id": "grounded-doc", "conversation_id": other_id, "messages": [...]})
    assert r.status_code == 400 and r.json()["detail"]["code"] == "conversation_target_mismatch"

def test_stream_rejects_conversation_of_deleted_document(test_client, grounded_doc, isolated_dirs):
    ...create conversation, then db_delete_document("grounded-doc") and restore the session entry...
    assert r.status_code == 404
```

For the ledger test, use a CLI-shaped provider by monkeypatching `config.get_chat_provider` to `"claude_code"`, and patch the CLI streamer the way `tests/test_per_turn_context.py` does. Assert on the prompt text the fake CLI receives.

- [ ] **Step 2: Run and confirm failure**

Run: `cd backend && .venv/bin/python -m pytest tests/test_conversations.py -q -k stream`
Expected: FAIL (`conversation` event missing)

- [ ] **Step 3: Implement.** Resolve the conversation right after `require_session_owner`. Keep two locals, `doc_id = data.session_id` and `cli_key = conversation["session_key"] if conversation else doc_id`, and swap them in only where the interface above says.

- [ ] **Step 4: Run the new tests and the existing chat suites**

Run: `cd backend && .venv/bin/python -m pytest tests/test_conversations.py tests/test_grounded_screen_context.py tests/test_per_turn_context.py tests/test_chat_compare.py tests/test_chat_graph.py -q`
Expected: PASS

- [ ] **Step 5: Commit** — `feat(chat): stream into a conversation with its own CLI session`

---

### Task 4: Export, import, sync and search

**Files:**
- Modify: `backend/services/data_transfer.py` (`USER_TABLES` line 23, `OPTIONAL_TABLES` line 38, import remap loop ~395–460)
- Modify: `backend/services/library_sync.py` (`OFFLINE_USER_TABLES` line 21)
- Modify: `backend/services/workspace_search.py` (line ~35)
- Test: `backend/tests/test_user_data_transfer.py`, `backend/tests/test_library_sync.py`, `backend/tests/test_conversations.py`

**Interfaces:**
- **Export:** `conversations` joins `USER_TABLES` and `OPTIONAL_TABLES`.
- **Import:**
  - skip rows with `legacy = 1`, because the lazy ensure recreates them from the imported messages;
  - other rows get a new uuid id;
  - `target` is remapped through the document map when `kind` is `document` or `paper2code`;
  - `session_key = f"{target}/conv/{id}"`;
  - `chats.conversation_id` is remapped through `maps['conversations']` (NULL stays NULL);
  - import `conversations` before `chats`.
- **Sync:** `conversations` joins `OFFLINE_USER_TABLES`.
- **Search:** question results add `conversation_id` (the legacy id when the row's `conversation_id` is NULL) and `message_id` (the `chats.id`). The `question` index stays for old clients.

- [ ] **Step 1: Write the failing tests**

```python
def test_roundtrip_keeps_conversations_and_their_messages(dataset):
    # dataset user has legacy rows on doc A and one new conversation with 2 messages
    ...export, import into a fresh user...
    convs = list_conversations(new_user, kind="document")
    assert sorted(c["title"] for c in convs) == sorted([legacy_title, "fresh"])
    fresh = next(c for c in convs if not c["legacy"])
    assert fresh["session_key"] == f"{fresh['target']}/conv/{fresh['id']}"
    assert [m["content"] for m in conversation_messages(fresh)] == ["q", "a"]

def test_three_way_merge_brings_desktop_conversation_to_server(dataset, tmp_path):
    ...create a conversation + messages locally after the base snapshot...
    assert merged conversations contain it and the server lists it

def test_question_search_result_carries_conversation(test_client, isolated_dirs):
    ...
    assert hit["conversation_id"] == new_id and hit["message_id"] == question_row_id
```

- [ ] **Step 2: Run and confirm failure.** Run the three named tests with `-k`. Expected: FAIL.

- [ ] **Step 3: Implement** the table lists, the import remap and the search columns.

- [ ] **Step 4: Run the full backend suite.** Run: `cd backend && .venv/bin/python -m pytest -q`. Expected: PASS except the known asyncssh failures. Then delete `backend/easypaper.db` if it was created.

- [ ] **Step 5: Commit** — `feat(chat): export, import and sync conversations`

---

### Task 5: Move chat formatting out of `main.js`

**Files:**
- Create: `frontend/src/aiPanel/chatFormat.js`
- Modify: `frontend/src/main.js`:
  - remove `replaceBoldOutsideCode` (~2437), `sanitizeMarkedHtml` (~12584), `attachEvidenceToBubble`, `renderVerificationBadge`, `formatChatHtml`, `formatUserChatHtml`, `parseQuotedTextChatPayload` (17101–17336);
  - import them from the new module;
  - remaining callers (compare chat, drawer until Task 10) keep working.
- Test: `frontend/tests/chatFormat.test.js`

**Interfaces:**
- Produces:
  - `formatChatHtml(text: string, { totalPages: number, verification?: object }) -> string`
  - `formatUserChatHtml(content: string, { imageSrc?: (quoteId: string) => string | null }) -> string`
  - `parseQuotedTextChatPayload(content: string) -> {quote, question, pageNum, charStart, charEnd} | null`
  - `attachEvidenceToBubble(bubble: Element, items: object[]) -> void`
  - `renderVerificationBadge(messageEl: Element, verification: object | null) -> void`
  - `sanitizeMarkedHtml(html: string) -> string`
  - `buildQuotedTextPayload({ quote, question, pageNum, charStart, charEnd }) -> string`: the exact string `sendChatMessage` builds today, `[인용된 본문 내용 (Page N, chars a-b)]:\n"…"\n\n[질문]:\n…`.
  - `buildQuotedImagePayload({ page, quoteId, question }) -> string`: `[인용된 이미지 (Page N)|id]\n\n질문:\n…`.
- The bodies move unchanged except that `state.totalPages` / `state.sessionId` become parameters. `formatUserChatHtml` gets the image URL from `imageSrc(quoteId)`, so the caller decides between local storage and `/api/library/{doc}/chat-image/{id}`.

- [ ] **Step 1: Write the failing tests**

```js
test('quoted text payload round-trips through the parser', () => {
  const payload = buildQuotedTextPayload({ quote: 'abc', question: 'why?', pageNum: 2, charStart: 1, charEnd: 4 })
  assert.equal(payload, '[인용된 본문 내용 (Page 2, chars 1-4)]:\n"abc"\n\n[질문]:\nwhy?')
  assert.deepEqual(parseQuotedTextChatPayload(payload), { quote: 'abc', question: 'why?', pageNum: 2, charStart: 1, charEnd: 4 })
})
test('page citations link only inside the document range', () => {
  const html = formatChatHtml('See [p.2] and [p.9].', { totalPages: 3 })
  assert.match(html, /data-page-citation="2"/)
  assert.doesNotMatch(html, /data-page-citation="9"/)
})
test('verification citation_links attach evidence ids', () => {
  const html = formatChatHtml('Claim [p.1].', { totalPages: 1, verification: { citation_links: { 6: 'ev_abc' } } })
  assert.match(html, /data-evidence-id="ev_abc"/)
})
test('user image quote uses the caller-provided source', () => {
  const html = formatUserChatHtml('[인용된 이미지 (Page 3)|q1]\n\n질문:\nwhat', { imageSrc: id => `/x/${id}` })
  assert.match(html, /src="\/x\/q1"/)
})
```

- [ ] **Step 2: Run and confirm failure.** `cd frontend && node --test tests/chatFormat.test.js`. Expected: FAIL (module missing).

- [ ] **Step 3: Move the code** and update the `main.js` call sites (14 `formatChatHtml(` calls) to pass `{ totalPages: state.totalPages }`.

- [ ] **Step 4: Verify.** Run `npm run test:unit && npm run build`, then `npx playwright test chat-quote chat-code-layout compare-chat`. Expected: PASS, because the existing viewer chat is unchanged.

- [ ] **Step 5: Commit** — `refactor(chat): move chat formatting into aiPanel/chatFormat`

---

### Task 6: API client

**Files:**
- Modify: `frontend/src/api.js` (`streamChatAPI` line 677; add exports next to `getChatHistoryAPI` ~805)
- Test: `frontend/tests/aiPanelApi.test.js` (mock `fetch` the way `tests/api-upload.test.js` does)

**Interfaces:**
- Produces:
  - `listConversationsAPI({ kind, target } = {}) -> Promise<object[]>`
  - `getConversationMessagesAPI(id) -> Promise<{conversation, messages}>`
  - `deleteConversationAPI(id) -> Promise<void>`
  - `streamChatAPI(..., context)`: `context.conversationId` becomes `conversation_id`, and `context.newConversation` becomes `new_conversation: true`.
  - A `conversation` SSE event reaches `onEvent('conversation', payload)` like the others.

- [ ] **Step 1: Failing tests** — the request body contains `conversation_id` / `new_conversation`; the list URL encodes `kind` and `target`; a 404 from the messages call rejects with `code === 'conversation_not_found'` (use the existing `apiError`).
- [ ] **Step 2: Run** `node --test tests/aiPanelApi.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat(chat): conversation API client`

---

### Task 7: Panel state

**Files:**
- Create: `frontend/src/aiPanel/panelState.js`
- Test: `frontend/tests/aiPanelState.test.js`

**Interfaces:**
- Produces `createPanelState({ storage })`, which returns:
  - `focus(target: {kind, id, label} | null)`: switches to the target and shows the conversation last opened for it, or `null` meaning a new, empty one. It clears any list pin.
  - `pick(conversation)`: shows a conversation from the list, even when its target is not the focused one, and sets `pinned = true`.
  - `startNew()`: same target, empty conversation.
  - `created(conversation)`: called when a `conversation` SSE event arrives. It binds the pending draft to the new id and remembers it as the target's last conversation.
  - `beginStream() -> streamToken` and `endStream(token)`: the token captures the conversation (or draft) it started in. `isShowing(token)` says whether the panel still shows it.
  - `quote(target, quote)`: retargets to `target` (`focus` semantics) and stores the quote for the composer.
  - `get() -> { target, conversationId, pinned, quote }`
- "Last opened per target" persists in `storage` under `easypaper_ai_panel_last` as `{ "<kind>:<id>": conversationId }`. Wrap reads and writes in try/catch.

- [ ] **Step 1: Failing tests**

```js
test('focus shows the last conversation of the target', () => { ... focus(A); pick(c1 of A); focus(B); focus(A); assert.equal(get().conversationId, 'c1') })
test('list pick stays until the next focus change', () => { ... pick(convOfB) while focused A → pinned; focus(A) → pinned false, target A })
test('test_stream_finishes_into_origin_conversation', () => {
  const s = createPanelState({ storage: memory() }); s.focus(A); s.created({ id: 'c1', ...A })
  const token = s.beginStream(); s.focus(B)
  assert.equal(s.isShowing(token), false); assert.equal(token.conversationId, 'c1')
  s.focus(A); assert.equal(s.isShowing(token), true)
})
test('test_quote_retargets_to_quoting_document', () => {
  s.focus(B); s.pick(convOfB); s.quote(A, { text: 'q', page: 2 })
  assert.equal(get().target.id, A.id); assert.equal(get().pinned, false); assert.deepEqual(get().quote, { text: 'q', page: 2 })
})
test('draft bound to new conversation id when created arrives', () => { s.focus(A); const t = s.beginStream(); s.created({ id: 'c9', ...A }); assert.equal(t.conversationId, 'c9') })
```

- [ ] **Step 2: Run** `node --test tests/aiPanelState.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** (plain object, no DOM).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat(chat): AI panel state rules`

---

### Task 8: Panel shell (button, shortcut, layout, list)

**Files:**
- Create: `frontend/src/aiPanel/aiPanel.js`, `frontend/src/styles/ai-panel.css`
- Modify:
  - `frontend/src/workspaceTabs.js`: call `adapter.focusChanged?.(tab)` wherever `focusedId` changes (`focusSplitPane` ~494, `syncView` ~886); add `focusedTab()` and `focusedRuntime()` to `api` (~1302); in the iframe `keydown` forwarder (~859) also call the panel shortcut handler.
  - `frontend/src/main.js` (`createWorkspaceTabs` adapter ~3620): `focusChanged: tab => aiPanel.focusTab(tab)`; append the button after `#minimal-shell-actions` is built.
  - `frontend/src/locales/{ko,en}/chat.json`: `panel.*` keys.
- Test: `frontend/tests/e2e/ai-panel.spec.js`

**Interfaces:**
- Consumes: `createPanelState` (Task 7), the API client (Task 6), `tabs.focusedTab()`.
- Produces:
  - `installAiPanel({ tabs, adapters, toast }) -> { open(opts), close(), toggle(), focusTab(tab), handleShortcut(event) }`, also exposed as `window.__easypaperAiPanel`.
  - `opts` is `{ target?, quote?, question?, conversationId?, messageId?, send? }`.
  - The adapter contract (one entry per `kind` in `adapters`):
    ```js
    {
      kind: 'document',
      targetOf(tab) -> {kind, id, label} | null,
      getContext(target) -> Promise<object>,
      stream({ target, conversationId, newConversation, messages, context, onToken, onDone, onError, onEvent }) -> abort,
      totalPages?(target) -> number,
      onCitation?(target, dataset),
      onMemo?(target, context, answer),
      starterPrompt?(context) -> string,
    }
    ```
  - Panel DOM ids: `#ai-panel`, `#ai-panel-toggle` (topbar button, `aria-expanded`), `#ai-panel-list-toggle`, `#ai-panel-new`, `#ai-panel-close`, `#ai-panel-list`, `#ai-panel-messages`, `#ai-panel-chips`, `#ai-panel-input`, `#ai-panel-send`.
  - The shortcut is `Cmd/Ctrl+J` with no Alt or Shift. It is ignored while `event.isComposing` is true or `defaultPrevented` is set.
  - Push layout: `body.ai-panel-open` sets `--ai-panel-width`, and the tab panel area gets `margin-right`. Below 1024px the panel is `position: fixed` over the content.
  - With no target (any page tab in this step), the panel shows the conversation list ("all") and the `panel.noTarget` hint.

- [ ] **Step 1: Write the failing e2e tests** (mock `/api/conversations*` and `/api/chat/stream` with `mockBaseRoutes`)

```js
test('topbar button and Cmd+J toggle the panel, also from inside a document', async ({ page }) => {
  // open doc-A tab; click #ai-panel-toggle → #ai-panel visible, aria-expanded=true
  // focus the iframe (click PDF area) and press ControlOrMeta+J → panel hidden
})
test('panel follows the focused split pane', async ({ page }) => {
  // split doc-A | doc-B; focus right → header shows doc-B label; focus left → doc-A
})
test('list shows this target by default and deletes a conversation', async ({ page }) => {
  // #ai-panel-list-toggle → rows for doc-A only; "all" filter shows doc-B row too; delete → DELETE called, row gone
})
```

- [ ] **Step 2: Run** `npm run build && npx playwright test ai-panel`. Expected: FAIL (`#ai-panel-toggle` missing).
- [ ] **Step 3: Implement** the shell module, CSS, workspace hooks and locale keys.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(chat): global AI panel shell with topbar button and Cmd+J`

---

### Task 9: Document target — thread, send flow and iframe bridge

**Files:**
- Create: `frontend/src/aiPanel/documentAdapter.js`
- Modify:
  - `frontend/src/aiPanel/aiPanel.js`: thread rendering and send flow.
  - `frontend/src/documentWorkspaceRuntime.js`: runtime methods.
  - `frontend/src/main.js`: the runtime methods are backed by the existing viewer code. Extract the citation click body at 17862–17876 into `openEvidenceInViewer(dataset)`; `createMemoFromQuotedAnswer` is at ~14205.
- Test: `frontend/tests/e2e/ai-panel.spec.js`

**Interfaces:**
- Consumes: the adapter contract (Task 8), `chatFormat.js` (Task 5), `streamChatAPI` (Task 6).
- Produces runtime methods on `__easypaperDocument`:
  - `getAiContext() -> { docId, title, currentPage, totalPages, contentKind, documentMode }`
  - `openEvidence(dataset: { pageCitation, evidenceQuote, evidenceOccurrence }) -> void`
  - `createMemoFromAnswer(context, answer) -> Promise<void>`
- The document adapter:
  - `targetOf(tab)` returns `{ kind: 'document', id: tab.target, label: tab.title }` for document tabs.
  - Its `stream` calls `streamChatAPI(docId, messages, ..., image, { conversationId, newConversation, currentPage, selectedText, screenContext: { mode: 'viewer', page_num, include_visual: null }, verifyEvidence }, onEvent)`.
- Thread features carried over from `sendChatMessage` / `appendActionButtons` / `initChatListeners` (each one is ported, not redesigned):
  - `queued` event: the typing bubble shows the `panel.waiting` label until the first answer delta;
  - starter chip from the reader scope;
  - text and image quote chips, with the image kept in `localStorage` under the existing `saveChatQuoteImage` key scheme;
  - typing indicator and stop;
  - copy, regenerate, "verify evidence", and "create memo" (only when the question carried a located quote);
  - suggested questions;
  - retry on error;
  - deferred chapter-summary retry (`done.retry_original` is already handled in `streamChatAPI`);
  - evidence cards and the verification badge;
  - stale-revision marking on loaded history;
  - question navigation (`chatQuestionNav.js`);
  - input expand;
  - IME-safe Enter;
  - text selection inside an answer offers "Ask AI" and quotes it.
- Inline entry points:
  - `askAIAssistant(text, loc)` becomes `window.parent.__easypaperAiPanel.open({ target: docTarget, quote: { text, ...loc } })`.
  - `askAIAssistantImage(b64, page)` becomes `open({ target, quote: { image: b64, page } })`.
- A send into a conversation whose server answer is 404 `conversation_not_found`:
  - renders the existing inline error bubble;
  - puts the question back in the input;
  - drops the conversation from the list.

- [ ] **Step 1: Write the failing e2e tests**

```js
test('first question creates a conversation, second reuses it', async ({ page }) => {
  // reply 1 SSE starts with event: conversation {id:'c1',title:'Q1'}
  // assert request 1 has new_conversation:true and no conversation_id; request 2 has conversation_id:'c1'
  // request bodies carry current_page and screen_context.mode === 'viewer'
})
test('citation click scrolls the document iframe', async ({ page }) => {
  // answer "[p.1]" with evidence event; click .chat-page-citation in #ai-panel → iframe runtime located passage (assert via evaluateReader)
})
test('PDF selection Ask AI quotes into the panel even when it shows another document', async ({ page }) => {
  // split doc-A|doc-B, panel on doc-B conversation; select text in doc-A → Ask AI
  // → panel header doc-A, quote chip text, request body selected_text set and session_id doc-A
})
test('answer streams into its own conversation after tab switch', async ({ page }) => {
  // slow SSE on doc-A; switch to doc-B mid-stream; back to doc-A → full answer present; doc-B thread has no assistant bubble
})
test('sending into a conversation whose paper was deleted shows the error and keeps the text', async ({ page }) => {
  // /api/chat/stream → 404 {detail:{code:'conversation_not_found'}}; input keeps value; error bubble visible
})
```

- [ ] **Step 2: Run** `npm run build && npx playwright test ai-panel`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement** the adapter, runtime methods and thread port.
- [ ] **Step 4: Run** `npx playwright test ai-panel`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(chat): document target in the AI panel`

---

### Task 10: Remove the old chat UIs and redirect their callers

**Files:**
- Modify `frontend/index.html`: delete `#chat-toggle-btn` (~475), `#chat-sidebar` / `#chat-resizer` (~670–720), `#chat-drawer` and `#chat-drawer-overlay` (~393–425).
- Modify `frontend/src/main.js`. Delete:
  - `toggleChatSidebar`, `openChatSidebar`, `sendChatMessage`, `initChatListeners`, `restoreReaderChatHistory`, `resetChatUI`, `updateReaderChatContext`, `buildChatWelcomeHtml`;
  - the chat-drawer functions (7833–8100);
  - the `--chat-sidebar-offset` observer.
- Repoint in `main.js`:
  - `openChat` (adapter ~3674) becomes `aiPanel.open({ target: { kind: 'document', id } })`;
  - `openGraphPaperChatDrawer` becomes the same `aiPanel.open(...)` call;
  - library row "AI chat" actions (~20563) open the panel.
- Modify `frontend/src/documentWorkspaceRuntime.js`:
  - drop the `chat` side-panel tab (keep `notes` / `annotations`; default panel becomes `notes`);
  - `navigate(hash)` handles `chat=1` / `question=` by calling `window.parent.__easypaperAiPanel.open({ target, conversationId, messageId })`.
- Modify `frontend/src/commandSearch.js`:
  - `ask` / `new-chat` / `summarize` become global panel commands. `ask [q]` opens the panel with the question sent; `new-chat` calls `startNew`; `summarize` sends the existing summarize prompt.
  - Question results navigate with `conversationId` and `messageId`.
- Modify `frontend/tests/e2e/spotlight-actions.spec.js`: adjust the count by the commands that changed scope only.
- Test: the ported e2e specs (below) plus a full unit-test run and build.

**Interfaces:**
- Consumes: `aiPanel.open(opts)` (Task 8), search result fields (Task 4).

- [ ] **Step 1: Port the e2e specs to the panel.** In `chat-quote`, `chat-question-nav`, `chat-input-expand`, `chat-grounding-parity`, `chat-stream-race`, `chat-ime-enter` and `chat-code-layout`:
  - switch selectors from the iframe's `#chat-input` / `#chat-send-btn` / `#chat-messages` to the shell's `#ai-panel-input` / `#ai-panel-send` / `#ai-panel-messages`;
  - mock `/api/conversations*`.
  - Keep every existing assertion about behaviour.
- [ ] **Step 2: Run them before removal.** `npm run build && npx playwright test chat-` must PASS against the panel while the old UI still exists. This shows the panel has parity before anything is deleted.
- [ ] **Step 3: Delete the old UIs and repoint callers as listed above.**
Callers that open a document target outside a tab pass a label from the document they already hold: `{ kind: 'document', id: doc.id, label: doc.metadata?.title || doc.filename }`.

- [ ] **Step 4: Verify.** `npm run test:unit && npm run build && npx playwright test`. Expected: PASS apart from the pre-existing spotlight count, which you adjust and mention in the commit. `grep -n "chat-sidebar\|chat-drawer\|openChatDrawer" frontend/src frontend/index.html` must return no live references.
- [ ] **Step 5: Commit** — `feat(chat): replace viewer chat and chat drawer with the AI panel`

---

### Task 11: Real-provider smoke and cleanup

**Files:** none (verification only)

- [ ] **Step 1: Run the backend suite and the frontend checks once more** (commands in Global Constraints). Expected: PASS (known exceptions only).
- [ ] **Step 2: Real CLI smoke** with the Claude Code provider (haiku):
  - open a paper and ask two questions in a new conversation;
  - start a second conversation on the same paper and ask about the same passage;
  - **expected:** conversation 2's first prompt carries full evidence bodies; conversation 1's second prompt carries only "supplied earlier" references; the legacy conversation still opens with its old messages.
  - Delete the `~/.claude/projects/*smoke*` transcripts afterwards.
- [ ] **Step 3: Commit** any fixes the smoke turned up, with a test that pins each one.
