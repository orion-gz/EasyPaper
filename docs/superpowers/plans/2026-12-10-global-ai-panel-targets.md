# Global AI Panel — Steps 2–3 (graph, whiteboard, compare, Paper2Code, AI Chats) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the global AI panel work on the research graph, whiteboards, paper comparison and Paper2Code with each screen's own context. Remove the old per-screen chats (graph inspector chat, compare screen, Paper2Code assistant pane). Turn the AI Chats page into a list of every conversation with an in-page chat view.

**Architecture:**
- **Backend:** the `conversations` model from step 1 gains four more kinds. `/chat/graph/stream` (graph and its new whiteboard variant), `/chat/compare/stream` and `/paper2code/{doc_id}/chat/stream` take `conversation_id` / `new_conversation`, persist both messages into the conversation, use the conversation's CLI session key, and answer as SSE in the same event shape as `/chat/stream`.
- **Frontend:** each kind gets an adapter next to `documentAdapter.js`. A page that owns a target (graph page, whiteboard page, Paper2Code page) exposes a small read-only context getter and tells the panel when its target or selection changes. The AI Chats page hosts a second, inline panel instance.

**Tech Stack:**
- Backend: FastAPI, SQLite (`services/db.py` `get_db`), pytest.
- Frontend: vanilla ES modules (Vite), `node --test` unit tests, Playwright e2e with mocked `/api/**` routes (`tests/e2e/helpers.js`, pattern in `tests/e2e/ai-panel.spec.js` `setupPanel`).

**Spec:** `docs/superpowers/specs/2026-12-09-global-ai-panel-design.md`, rollout steps 2 and 3. Step 4 (page targets: library, dashboard, history, notes, chats) gets its own plan.

**User decisions on 2026-12-10 (binding, newer than the spec):**
1. **Selection buttons stay:** the "AI에게 질문" buttons in the PDF selection menu and in the Paper2Code editor stay and open the panel with a quote. In the same spirit, the graph node detail's AI button (`#rg-chat-paper-btn`) stays and opens the panel on the graph target. The graph HUD pill `#rg-ask-ai-btn` goes.
2. **AI Chats page:** its "대화" action shows the conversation in a chat view inside the page (list on the left, thread and composer on the right). It does not open the side panel. The spec's "a row opens the panel on that conversation" is superseded.
3. **The three screens chat about their own context:**
   - Graph, whiteboard and Paper2Code must chat about what is on screen, with an input box and a working `[+]`.
   - In the graph, the papers related to the selected node are the context.
4. **Most recent conversation:** opening the panel on a paper, the graph, a whiteboard or a Paper2Code paper enters that target's most recent conversation. The user should not have to pick it from the list (Task 7).

**Deviations from the spec (flagged for review):**
- **Paper labels:** graph and whiteboard answers name papers as `[논문: <title>]` instead of stable `[논문 N]` numbers.
  - **Why:** the spec wanted numbers that never change within a conversation. A title label is stable by construction and needs no ledger that could be wiped when a CLI session resets.
  - **What still matches the spec:** a paper's metadata block still reaches a live CLI session only once. It rides the existing evidence ledger as a pseudo-evidence item `paper_<doc_id>`, so `fresh_prompt` re-sends all of them.
- **Compare with a deleted paper:** the panel opens it read-only with a notice. It does this from a `readonly` flag on the messages endpoint rather than a separate state.

## Global Constraints

- **Everything from the step 1 plan still holds:**
  - Conversation rules: one target per conversation; created on the first sent message; title rule; delete but no rename.
  - Ids: `uuid4().hex`; legacy ids `legacy_` + sha256(key)[:24]; never rewrite old message rows.
  - i18n through locale JSON (`npm run build` runs `validate:i18n`, which also fails on unused keys).
  - Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Targets:**
  - `graph`: target id `"graph"` (one per user).
  - `whiteboard`: the board id.
  - `compare`: the sorted, de-duplicated doc ids joined with `,`, between `MIN_COMPARE_DOCS = 2` and `MAX_COMPARE_DOCS = 5` (current code). The spec's "2–4" is superseded by the code's existing limit.
  - `paper2code`: the doc id.
- **CLI session keys:**
  - New conversations: `f"{doc_id}/conv/{id}"` for `paper2code`, `f"conv_{id}"` for `graph` / `whiteboard` / `compare`. `create_conversation` already does this.
  - Legacy conversations keep their old keys: `cmp_<hash>` for compare, `f"{doc_id}/paper2code"` for Paper2Code.
- **Where message rows live (`message_key`):**

  | Kind | Table | `doc_id` | `conversation_id` |
  |------|-------|----------|-------------------|
  | `document` | `chats` | the doc id | NULL for legacy, else the id |
  | `compare` | `chats` | `cmp_<hash>` of the doc set | NULL for legacy, else the id |
  | `graph`, `whiteboard` | `chats` | the conversation id | the id |
  | `paper2code` | `paper2code_chats` | the doc id | NULL for legacy, else the id |

- **Provider groups:**
  - `graph` uses `config_group="graph"` with policy operation `"graph_chat"`.
  - `whiteboard` uses `config_group="whiteboard"` with policy operation `"whiteboard"`.
  - `compare` uses `chat` / `"chat"`.
  - `paper2code` keeps its per-request provider/model/effort picker.
- **SSE contract for every target stream:**
  - The events are:
    - `conversation` `{id, kind, target, title}`, first and only when a new conversation was created;
    - optional `context`;
    - `answer` `{delta}`;
    - optional `evidence` / `verification`;
    - `done` `{answer_message_id}`;
    - on failure, `error` `{code, message}` then `done` `{failed: true}`.
  - Graph, whiteboard and compare emit `answer` per model token (real streaming). They have no citation validation.
- **Commands:**
  - `$PY` below is `/home/ubuntu/programming/projects/EasyPaper/backend/.venv/bin/python`.
  - Backend tests: `cd backend && $PY -m pytest -q -p no:cacheprovider --ignore=tests/test_ssh_connections.py --ignore=tests/test_ssh_integration.py`. The only known failure is `test_ssh_gpu_query_uses_fixed_command_and_not_jump_host`. Delete `backend/easypaper.db` after a run.
  - Frontend: `cd frontend && npm run test:unit`, `npm run build`, `npx playwright test <spec>` (it serves `dist`, so build first).

## Review Focus

1. **The graph selection changes while an answer streams:**
   - The answer finishes into the conversation it started in.
   - The next question carries the new node.
   - `[논문: …]` labels in earlier answers keep pointing at the same papers.
   - Pinned by `test_graph_turn_context_carries_node_papers_and_only_new_metadata` (Task 2) and the e2e `graph node selection updates the context chip without switching conversation` (Task 9).
2. **A whiteboard conversation is opened from the list while another tab is focused, or after its board was deleted:**
   - With the board present: the whole board is the context.
   - With the board deleted: the conversation is gone from lists, and a send gets 404 `conversation_not_found`.
   - Pinned by `test_deleting_a_board_drops_its_conversations` (Task 1) and `test_whiteboard_stream_rejects_a_board_of_another_user` (Task 2).
3. **Export/import and sync of graph/whiteboard/compare conversations:** messages whose `chats.doc_id` is a conversation id must survive a round trip, re-keyed to the new conversation id. Pinned by `test_export_import_keeps_graph_whiteboard_and_compare_conversations` and `test_sync_maps_conversation_message_keys` (Task 5).
4. **Paper2Code quote from the editor while the panel shows another target:**
   - The panel switches to that paper's Paper2Code target with the code quote chip.
   - The code goes as `quoted_code`, not pasted into the question text.
   - Pinned by `test_code_quote_goes_out_as_quoted_code` (Task 12 unit) and the Task 12 e2e.
5. **Legacy history:**
   - Old compare and Paper2Code chats show up as exactly one legacy conversation each.
   - New messages never leak into them.
   - Their CLI session keys are the old ones.
   - Pinned by `test_legacy_compare_and_paper2code_history_become_conversations` (Task 1).

---

## File Structure

**Backend**
- `backend/services/conversations.py`:
  - per-kind `message_key`, `compare_target`, `compare_key`;
  - legacy rows for compare and Paper2Code;
  - Paper2Code message reading;
  - labels and last message time for every kind;
  - `conversation_readonly`, `delete_conversations_for`, `require_conversation`, `messages_for_session_key`.
- `backend/services/db.py`: `db_list_paper2code_chats` / `db_save_paper2code_chat` take `conversation_id`; index on `paper2code_chats(conversation_id)`.
- `backend/services/whiteboards.py`: `delete_whiteboard` drops the board's conversations.
- `backend/services/llm_client.py`: `_build_catchup_prefix` reads through `messages_for_session_key`.
- `backend/routers/chat.py`:
  - graph and whiteboard stream per conversation (fixed system prompts, per-turn blocks, overview);
  - compare stream per conversation;
  - `chat_stream` uses `require_conversation`;
  - drop `/chat/compare/history` and `_build_graph_chat_session_id`.
- `backend/routers/paper2code.py`: chat stream per conversation; drop chat history GET/DELETE.
- `backend/routers/conversations.py`: `readonly` on the messages endpoint.
- `backend/services/data_transfer.py`, `backend/services/library_sync.py`: conversation-keyed chats and per-kind targets.
- Tests:
  - `backend/tests/test_conversations.py` (extend)
  - `test_chat_graph.py` (rewrite)
  - `test_chat_compare.py` (rewrite)
  - `test_paper2code_api.py` (chat parts)
  - `test_user_data_transfer.py`
  - `test_library_sync.py`

**Frontend**
- `frontend/src/api.js`:
  - add `streamEvents`, which `streamChatAPI` now delegates to;
  - rewrite `streamGraphChatAPI` / `streamCompareChatAPI`;
  - drop `getCompareChatHistoryAPI`, `getCompareChatSessionsAPI` and, if unused, `getChatSessionsAPI` / `getChatHistoryAPI`.
- `frontend/src/aiPanel/aiPanel.js`: per-adapter composer tools, `applyQuote` hook, `contextChanged()`, read-only conversations, the `inline` host option.
- Create:
  - `frontend/src/aiPanel/graphAdapter.js`
  - `frontend/src/aiPanel/whiteboardAdapter.js`
  - `frontend/src/aiPanel/compareAdapter.js`
  - `frontend/src/aiPanel/paper2codeAdapter.js` (takes over `buildCodeChatRequestPayload`)
- `frontend/src/whiteboard/whiteboardModel.js`: `serializeBoardForAi`.
- `frontend/src/researchGraphController.js`: remove the graph chat; add `getAiContext()`; notify on selection.
- `frontend/src/pages/whiteboardPage.js`: expose the current board, selection and visible items; notify on board, selection and viewport change.
- `frontend/src/pages/paper2codePage.js`: remove the assistant pane and toggle; expose `getAiContext()`; route the ask-AI buttons to the panel.
- Delete `frontend/src/paper2code/paper2codeChat.js` and its test, after moving the payload builder.
- `frontend/src/pages/aiChatsPage.js`: all-kinds conversation list plus the inline panel.
- `frontend/src/main.js` and `frontend/src/workspaceTabs.js`:
  - wire the adapters;
  - remove the compare screen and the `#compare?` / `openCompare` path;
  - drop the graph chat host params.
- `frontend/index.html`:
  - remove `#compare-screen` and the AI Chats subtabs;
  - change the `#chat-toggle-btn` icon.
- Locales `frontend/src/locales/{ko,en}/{chat,common,paper2code}.json`. CSS for the removed UIs.
- Tests:
  - `frontend/tests/aiPanelApi.test.js` (extend)
  - `frontend/tests/whiteboardModel.test.js` (extend)
  - `frontend/tests/aiPanelAdapters.test.js` (new)
  - e2e `frontend/tests/e2e/ai-panel-targets.spec.js` (new)
  - rewrite or delete `compare-chat.spec.js`, the graph chat parts of `research-graph-interaction.spec.js`, and the chat parts of `paper2codePage.test.js`.

---

### Task 1: Conversation storage for every kind

**Files:**
- Modify: `backend/services/conversations.py`, `backend/services/db.py` (`db_list_paper2code_chats` ~3860, `db_save_paper2code_chat` ~3870, `init_db` paper2code_chats index), `backend/services/whiteboards.py` (`delete_whiteboard`), `backend/services/llm_client.py` (`_build_catchup_prefix` ~2517), `backend/routers/conversations.py`
- Test: `backend/tests/test_conversations.py`

**Interfaces:**
- **Produces, constants and keys:**
  - `GRAPH_TARGET = "graph"`.
  - `compare_target(doc_ids: Iterable[str]) -> str`: sorted unique ids joined by `,`.
  - `compare_key(doc_ids: Iterable[str]) -> str`: `"cmp_" + sha256(":".join(sorted(set(doc_ids))))[:20]`. This moves `_build_compare_id` out of `routers/chat.py`, which now imports it.
  - `message_key(conversation: dict) -> tuple[str, str | None]`: per the Global Constraints table. It replaces `_message_filter`.
- **Produces, reading and listing:**
  - `conversation_messages(conversation)`: for `paper2code`, rows of `db_list_paper2code_chats(doc, conversation_id=...)` mapped to `{id, role, content, evidence, verification, stale: False}`, where `evidence = evidence_verification["items"]` and `verification = evidence_verification` minus `items`. Other kinds read `db_get_chat_history(*message_key, include_revision=True)`.
  - `ensure_legacy_conversations(username)` also writes:
    - `compare`: one row per `compare_sessions` row of the user that has `chats` rows with `doc_id = id AND conversation_id IS NULL`. Its target is `compare_target(doc_ids)` and its session_key is the `cmp_` id.
    - `paper2code`: one row per live document of the user that has `paper2code_chats` rows with NULL `conversation_id`. Its session_key is `f"{doc}/paper2code"`.
    - Each legacy id is `legacy_conversation_id(session_key)`.
  - Visibility:
    - `whiteboard` rows need an owned `research_whiteboards` row.
    - `compare` rows are visible to their owner always.
  - `list_conversations` rows carry `last_message_at` for every kind, read from the right table via `message_key`, and `target_label`:
    - document / paper2code: the doc title;
    - compare: live doc titles joined by ` · `;
    - whiteboard: the board title;
    - graph: `""` (the frontend localizes it).
  - `conversation_readonly(conversation) -> bool`: True only for `compare` when any target doc is not a live document of the owner.
  - `GET /api/conversations/{id}/messages` returns `conversation.readonly`.
- **Produces, writing and deleting:**
  - `delete_conversations_for(username: str, kind: str, target: str) -> int`: calls `delete_conversation` for each match.
    - `delete_conversation` deletes `paper2code_chats` rows for that kind.
    - For `graph` / `whiteboard` it deletes `chats` rows whose `doc_id` is the conversation id.
  - `require_conversation(conversation_id: str | None, username: str, kind: str, target: str, title: str, create: bool) -> dict | None`:
    - With an id: get it, else raise `HTTPException(404, {"code": "conversation_not_found", ...})`. Raise 400 `conversation_target_mismatch` when the kind or target differ.
    - Without an id: return `create_conversation(...)` when `create`, else None.
    - `chat_stream` switches to it with the same behaviour.
  - `messages_for_session_key(session_key: str) -> list[dict] | None`: the conversation whose `session_key` matches (any user), read with `conversation_messages`; None when no row matches. `_build_catchup_prefix` tries it first and falls back to today's code.
  - db helpers: `db_list_paper2code_chats(doc_id, conversation_id: str | None = None)` filters `conversation_id IS ?`; `db_save_paper2code_chat(..., conversation_id: str | None = None)`.
  - `delete_whiteboard(board_id, username)` calls `delete_conversations_for(username, "whiteboard", board_id)` after the board row goes.

- [ ] **Step 1: Write the failing tests** (reuse the document-saving pattern already in `test_conversations.py`)

```python
def test_legacy_compare_and_paper2code_history_become_conversations(isolated_dirs):
    # docs d1, d2 owned by testuser; compare session over [d2, d1] with two legacy chats rows;
    # d1 also has two legacy paper2code_chats rows
    rows = {r["kind"]: r for r in list_conversations("testuser")}
    assert rows["compare"]["target"] == "d1,d2" and rows["compare"]["session_key"] == compare_key(["d1", "d2"])
    assert rows["compare"]["target_label"] == "Doc 1 · Doc 2"
    assert rows["paper2code"]["session_key"] == "d1/paper2code" and rows["paper2code"]["legacy"] == 1
    assert [m["content"] for m in conversation_messages(rows["paper2code"])] == ["p2c q", "p2c a"]
    new = create_conversation("testuser", "paper2code", "d1", "fresh")
    db.db_save_paper2code_chat("d1", "user", "new q", conversation_id=new["id"])
    assert [m["content"] for m in conversation_messages(rows["paper2code"])] == ["p2c q", "p2c a"]
    assert [m["content"] for m in conversation_messages(new)] == ["new q"]

def test_graph_and_whiteboard_messages_are_keyed_by_conversation(isolated_dirs):
    board = whiteboards.create_whiteboard("testuser", "Board")   # use the existing service helper
    g = create_conversation("testuser", "graph", GRAPH_TARGET, "g")
    w = create_conversation("testuser", "whiteboard", board["id"], "w")
    assert message_key(g) == (g["id"], g["id"])
    db.db_save_chat_message(g["id"], "user", "graph q", conversation_id=g["id"])
    assert [m["content"] for m in conversation_messages(g)] == ["graph q"]
    labels = {r["kind"]: r["target_label"] for r in list_conversations("testuser")}
    assert labels["whiteboard"] == "Board" and labels["graph"] == ""

def test_deleting_a_board_drops_its_conversations(isolated_dirs, monkeypatch):
    resets = []
    monkeypatch.setattr("services.library.reset_cli_session", resets.append)
    ...board + whiteboard conversation with one chats row...
    whiteboards.delete_whiteboard(board["id"], "testuser")
    assert list_conversations("testuser", kind="whiteboard") == [] and resets == [w["session_key"]]
    assert db.db_get_chat_history(w["id"], conversation_id=w["id"]) == []

def test_compare_with_a_deleted_paper_is_readonly(test_client, isolated_dirs):
    ...compare conversation over d1,d2; db_delete_document("d2")...
    body = test_client.get(f"/api/conversations/{cid}/messages").json()
    assert body["conversation"]["readonly"] is True

def test_require_conversation_checks_kind_and_target(isolated_dirs):
    g = create_conversation("testuser", "graph", GRAPH_TARGET, "g")
    with pytest.raises(HTTPException) as err:
        require_conversation(g["id"], "testuser", "whiteboard", "b1", "q", create=True)
    assert err.value.status_code == 400
    assert require_conversation(None, "testuser", "graph", GRAPH_TARGET, "hello", create=True)["title"] == "hello"

def test_catchup_recap_reads_graph_conversation(isolated_dirs):
    g = create_conversation("testuser", "graph", GRAPH_TARGET, "g")
    db.db_save_chat_message(g["id"], "user", "earlier q", conversation_id=g["id"])
    db.db_save_chat_message(g["id"], "assistant", "earlier a", conversation_id=g["id"])
    db.db_save_chat_message(g["id"], "user", "now", conversation_id=g["id"])
    assert "earlier a" in llm_client._build_catchup_prefix(g["session_key"])
```

- [ ] **Step 2: Run and confirm they fail**

Run: `cd backend && $PY -m pytest tests/test_conversations.py -q`
Expected: FAIL (`ImportError: compare_key` / missing kinds)

- [ ] **Step 3: Implement** the Interfaces above. In `routers/chat.py`, replace `_build_compare_id` with an import of `compare_key` (keep the name `_build_compare_id = compare_key` only if a test still imports it; prefer updating the test).

- [ ] **Step 4: Run and confirm they pass, plus the step 1 suites**

Run: `cd backend && $PY -m pytest tests/test_conversations.py tests/test_paper2code_api.py tests/test_whiteboards.py -q`
Expected: PASS

- [ ] **Step 5: Commit** — `feat(chat): conversations for compare, graph, whiteboard and Paper2Code`

---

### Task 2: Graph and whiteboard streams per conversation

**Files:**
- Modify: `backend/routers/chat.py` (`GraphChatRequest` ~113, `chat_graph_stream` 453–805)
- Test: `backend/tests/test_chat_graph.py` (rewrite; keep the fixtures)

**Interfaces:**
- **Consumes:** `require_conversation`, `GRAPH_TARGET`, `db_save_chat_message(..., conversation_id=)`, `db_get_whiteboard(board_id, username)`.
- **Produces, request:**
  - `GraphChatRequest` keeps `node_id, node_type, node_label, primary_doc_id, related_doc_ids (≤12), graph_context (≤12000), messages`.
  - It drops `thread_id`.
  - It adds:
    - `kind: Literal["graph", "whiteboard"] = "graph"`
    - `board_id: Optional[str] = Field(default=None, max_length=128)`
    - `conversation_id: Optional[str] = Field(default=None, max_length=64)`
    - `new_conversation: bool = False`
- **Produces, target and checks:**
  - The target is `GRAPH_TARGET`, or `board_id` for a whiteboard.
  - A whiteboard needs an owned board, else 404 `{"code": "whiteboard_not_found"}`.
  - Then `require_conversation(..., create=True)` runs.
  - Documents: the primary, the related and the concept-derived ones, capped at `MAX_GRAPH_CHAT_DOCS = 6`.
    - There is no "first 5 research papers" fallback and no `graph_chat_no_papers` 400.
    - With no documents the turn still streams.
  - Ownership: `require_owned_documents`.
  - Policy: `ensure_documents_processing_allowed(docs, "graph_chat" | "whiteboard")`. Skip it when there are no documents.
- **Produces, prompt:**
  - Fixed system prompt per kind: module constants `GRAPH_SYSTEM_PROMPT` / `WHITEBOARD_SYSTEM_PROMPT`.
    - They state the role, that context arrives per question, and the citation format `**[논문: 제목]** p.N`.
    - They say not to write `[E:…]`, and to answer in the question's language with LaTeX for math.
    - They hold no per-request text.
  - `turn_header`, joined by blank lines:
    - the focus line: `현재 보고 있는 노드: <type>: <label>` / `전체 Research Graph` / `화이트보드: <board title>`;
    - the relations block, with papers named `[논문: title]`;
    - graph: `<ui-graph-focus>graph_context[:4000]</ui-graph-focus>`;
    - whiteboard: `<board>graph_context[:12000]</board>`;
    - graph with no documents: an overview of `_list_research_documents(user)` as count plus up to 80 lines `- <title> (<year>)`.
  - `turn_evidence`:
    - first, one pseudo-evidence item per document:

      ```python
      {"evidence_id": f"paper_{doc_id}", "page_num": 0, "section": f"[논문: {title}]",
       "quote": <the metadata block the current code builds: role, bibliography, tags,
                 concepts, summary, memos, figures>,
       "content_revision": 1}
      ```

    - then the retrieved chunks, with section `f"[논문: {title}] {section}"`.
- **Produces, streaming and storage:**
  - `stream_chat(GRAPH|WHITEBOARD prompt, history, session_id=conversation["session_key"], config_group="graph"|"whiteboard", turn_header=..., turn_evidence=...)`.
  - SSE per the Global Constraints.
  - The question is saved before streaming and the answer after it, with `db_save_chat_message(conversation["id"], role, content, conversation_id=conversation["id"])`.
  - `done` carries `answer_message_id`. There is no `sync_question_for_graph`.

- [ ] **Step 1: Write the failing tests** (keep `_seed_docs` style helpers from the current file; `_events` from `test_grounded_screen_context.py`)

```python
def test_graph_stream_creates_conversation_and_persists(test_client, isolated_dirs, monkeypatch):
    seen = {}
    async def fake(system_prompt, history_messages, session_id=None, config_group="chat", turn_header="", turn_evidence=(), **kw):
        seen.update(system=system_prompt, key=session_id, group=config_group, header=turn_header, ev=list(turn_evidence))
        yield "Graph "; yield "Answer"
    monkeypatch.setattr(chat_module, "stream_chat", fake)
    events = _events(test_client.post("/api/chat/graph/stream", json={
        "node_id": "paper:p1", "node_type": "paper", "node_label": "Paper One", "primary_doc_id": "p1",
        "related_doc_ids": ["p2"], "new_conversation": True,
        "messages": [{"role": "user", "content": "How do they relate?"}]}))
    names = [n for n, _ in events]
    assert names[0] == "conversation" and names.count("answer") == 2 and names[-1] == "done"
    conv = events[0][1]
    assert conv["kind"] == "graph" and seen["key"] == f"conv_{conv['id']}" and seen["group"] == "graph"
    assert "Paper One" not in seen["system"]                     # fixed system prompt
    assert "[논문: Paper One]" in seen["header"]
    assert [e["evidence_id"] for e in seen["ev"]][:2] == ["paper_p1", "paper_p2"]
    msgs = test_client.get(f"/api/conversations/{conv['id']}/messages").json()["messages"]
    assert [m["content"] for m in msgs] == ["How do they relate?", "Graph Answer"]

def test_graph_turn_context_carries_node_papers_and_only_new_metadata(test_client, isolated_dirs, monkeypatch):
    # CLI-shaped provider as in test_per_turn_context.py; turn 1 on p1, turn 2 on p1+p2 in the same conversation:
    # the prompt of turn 2 has the p2 metadata body and lists paper_p1 under "Also relevant, supplied earlier".
    ...
    assert "[E:paper_p2]" in turn2_prompt and "Also relevant, supplied earlier" in turn2_prompt
    assert "[E:paper_p1] Page" not in turn2_prompt

def test_graph_overview_without_selection_lists_titles_not_papers(test_client, isolated_dirs, monkeypatch):
    ...no node, two research docs...
    assert "Doc 1" in seen["header"] and seen["ev"] == []

def test_whiteboard_stream_uses_board_target_and_whiteboard_provider(test_client, isolated_dirs, monkeypatch):
    ...owned board "b1"; kind whiteboard, graph_context "sticky: idea", related_doc_ids ["p1"]...
    assert conv["kind"] == "whiteboard" and conv["target"] == board_id and seen["group"] == "whiteboard"
    assert "<board>" in seen["header"] and "sticky: idea" in seen["header"]

def test_whiteboard_stream_rejects_a_board_of_another_user(test_client, isolated_dirs):
    ...board owned by "otheruser"...
    assert r.status_code == 404 and r.json()["detail"]["code"] == "whiteboard_not_found"

def test_graph_stream_rejects_unowned_related_doc(test_client, isolated_dirs):   # keep current assertion (404)
    ...
```

- [ ] **Step 2: Run and confirm they fail**

Run: `cd backend && $PY -m pytest tests/test_chat_graph.py -q`
Expected: FAIL (no `conversation` event)

- [ ] **Step 3: Implement.**
  - Keep the edge, concept, memo and figure collection code. Move the per-paper metadata block into a helper `_graph_paper_meta(doc_id, doc, role_label, title, enrich, concepts, ...) -> str`, so the endpoint body only assembles.
  - Delete `_build_graph_chat_session_id`.

- [ ] **Step 4: Run and confirm they pass**

Run: `cd backend && $PY -m pytest tests/test_chat_graph.py tests/test_conversations.py tests/test_per_turn_context.py -q`
Expected: PASS

- [ ] **Step 5: Commit** — `feat(chat): graph and whiteboard chat per conversation with per-turn context`

---

### Task 3: Compare and Paper2Code streams per conversation

**Files:**
- Modify:
  - `backend/routers/chat.py` (`CompareChatRequest` ~108, `chat_compare_stream` ~811, drop `/chat/compare/history`)
  - `backend/routers/paper2code.py` (`CodeChatRequest` ~115, `stream_paper2code_chat` ~959, drop the GET/DELETE `chat/history` routes)
- Test: `backend/tests/test_chat_compare.py` (rewrite), `backend/tests/test_paper2code_api.py` (chat tests)

**Interfaces:**
- **Compare:**
  - `CompareChatRequest` gains `conversation_id`, `new_conversation`.
  - `require_conversation(id, user, "compare", compare_target(doc_ids), question, create=True)` runs after the document checks.
  - The CLI key is the conversation's `session_key`. Messages are saved under `compare_key(doc_ids)`, with `conversation_id` NULL for legacy and the id otherwise.
  - `db_upsert_compare_session` stays, and `sync_question_for_graph(question_id, compare_key, …)` stays.
  - It answers as SSE with `answer` per token.
- **Paper2Code:**
  - `CodeChatRequest` gains `conversation_id`, `new_conversation`.
  - `require_conversation(id, user, "paper2code", doc_id, question, create=True)`.
  - The prior messages and both saves use `conversation_id = None if legacy else id`.
  - `session_id=` and `get_sent_evidence(...)` use the conversation's `session_key`.
  - The `conversation` event goes before `context`.

- [ ] **Step 1: Write the failing tests**

```python
def test_compare_stream_creates_conversation_and_streams_tokens(test_client, isolated_dirs, monkeypatch):
    ...fake stream_chat yields "Hello", " World"; doc_ids ["b", "a"], new_conversation True...
    names = [n for n, _ in events]
    assert names[0] == "conversation" and events[0][1]["target"] == "a,b"
    assert "".join(p["delta"] for n, p in events if n == "answer") == "Hello World"
    assert seen_key == f"conv_{events[0][1]['id']}"
    msgs = test_client.get(f"/api/conversations/{events[0][1]['id']}/messages").json()["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant"]

def test_compare_legacy_conversation_keeps_cmp_key(test_client, isolated_dirs, monkeypatch):
    ...legacy compare rows; list -> legacy id; stream with conversation_id=legacy id...
    assert seen_key == compare_key(["a", "b"])

def test_paper2code_stream_per_conversation(test_client, ..., monkeypatch):
    # reuse the existing paper2code chat fixture in test_paper2code_api.py
    ...first send new_conversation=True; second send conversation_id=<id>...
    assert seen_keys == [f"{doc_id}/conv/{cid}", f"{doc_id}/conv/{cid}"]
    assert prior_messages_of_second_call == [{"role": "user", ...}, {"role": "assistant", ...}]
    assert db.db_list_paper2code_chats(doc_id) == []          # legacy scope untouched
```

Keep the current rejection tests (fewer than 2 / more than 5 docs, another user's doc). Delete the `/chat/compare/history` tests and the Paper2Code chat history GET/DELETE tests along with the routes.

- [ ] **Step 2: Run and confirm failure**

Run: `cd backend && $PY -m pytest tests/test_chat_compare.py tests/test_paper2code_api.py -q -k "compare or chat"`
Expected: FAIL

- [ ] **Step 3: Implement.** Put the token-to-SSE loop shared by graph and compare in one helper in `routers/chat.py`:

```python
async def _sse_answer(conversation, announce: bool, tokens, save_answer) -> AsyncIterator[str]
```

It yields `conversation` (if `announce`), then `answer` per token, then calls `save_answer(full) -> id | None`, then `done`. On an exception it yields `error` and `done{failed}`.

- [ ] **Step 4: Run and confirm pass, plus the whole chat suites**

Run: `cd backend && $PY -m pytest tests/test_chat_compare.py tests/test_paper2code_api.py tests/test_conversations.py tests/test_chat_graph.py -q`
Expected: PASS

- [ ] **Step 5: Commit** — `feat(chat): compare and Paper2Code chat per conversation`

---

### Task 4: Reparse and permanent-delete cleanup for the new keys

**Files:**
- Modify: `backend/services/reparse.py` (the conversation reset added in step 1), `backend/services/db.py` `db_delete_document`
- Test: `backend/tests/test_llm_cost_fixes.py` (`test_parser_change_restarts_cli_conversations`), `backend/tests/test_conversations.py`

**Interfaces:**
- The reparse reset already covers `{doc}/conv/%`, which includes Paper2Code conversations. It must also reset the legacy `{doc}/paper2code` key; check whether it does today, and add it if not.
- `db_delete_document` deletes `kind IN ('document','paper2code')` conversations already. It must also delete `paper2code_chats` rows that carry a `conversation_id` of the document. They cascade by `doc_id` today; confirm with the test.

- [ ] **Step 1: Write the failing tests**

```python
def test_parser_change_restarts_paper2code_conversations(...):   # extend the existing test
    assert f"{doc}/conv/{p2c_conv['id']}" in resets and f"{doc}/paper2code" in resets

def test_permanent_delete_removes_paper2code_conversation_messages(isolated_dirs):
    ...
    assert db.db_list_paper2code_chats("d1", conversation_id=c["id"]) == []
```

- [ ] **Step 2: Run** — Expected: FAIL only where cleanup is missing. If both pass on the first run, record in the ledger that the cleanup already covered these keys, and keep the tests.
- [ ] **Step 3: Implement** the missing cleanup.
- [ ] **Step 4: Run** `cd backend && $PY -m pytest tests/test_llm_cost_fixes.py tests/test_conversations.py -q`. Expected: PASS.
- [ ] **Step 5: Commit** — `fix(chat): reset and delete Paper2Code conversation sessions with their paper`

---

### Task 5: Export, import and sync for the new kinds

**Files:**
- Modify: `backend/services/data_transfer.py` (`_snapshot` ~65, import remap ~315–440), `backend/services/library_sync.py` (`CanonicalExport.prepare/identity/transform` ~165–240, `merge_snapshots` ~336)
- Test: `backend/tests/test_user_data_transfer.py`, `backend/tests/test_library_sync.py`

**Interfaces:**
- **Export:** `_snapshot` adds to the `chats` doc_id set the ids of the user's non-legacy `graph` / `whiteboard` conversations.
- **Import:**
  - `sessions.update(maps['conversations'])`, so `chats.doc_id` equal to a conversation id maps to the new conversation id.
  - Conversation `target` per kind:
    - `whiteboard`: `maps['research_whiteboards'][target]`. Skip the row and its messages if the board is missing.
    - `compare`: map each doc with `map_document_id`, then re-join with `compare_target`.
    - `graph`: unchanged.
    - `document` / `paper2code`: as today.
- **Sync:**
  - `CanonicalExport.prepare` records `self.conversation_keys = {id of graph/whiteboard conversations}`. `identity('documents', v)` uses kind `'conversations'` when `v` is in that set, the same way comparisons do.
  - `transform` maps the conversation `target`:
    - `whiteboard`: `identity('research_whiteboards', target)`;
    - `compare`: identity of each doc, sorted, joined with `,`.
  - `merge_snapshots` treats `chats.doc_id` in `{conversation ids}` as a valid parent.

- [ ] **Step 1: Write the failing tests**

```python
def test_export_import_keeps_graph_whiteboard_and_compare_conversations(...):
    # user with a board, a graph conversation, a whiteboard conversation and a compare conversation,
    # each with one question/answer pair; export then import for a fresh user (pattern of the existing round-trip test)
    rows = {r["kind"]: r for r in list_conversations(importer)}
    assert set(rows) >= {"graph", "whiteboard", "compare"}
    assert rows["whiteboard"]["target"] in {b["id"] for b in db.db_list_whiteboards(importer)}
    for kind in ("graph", "whiteboard", "compare"):
        assert [m["role"] for m in conversation_messages(rows[kind])] == ["user", "assistant"]

def test_sync_maps_conversation_message_keys(...):
    # canonical export of a graph conversation: the chats row's doc_id equals the conversation row's id after transform
    assert chats_row["doc_id"] == conversation_row["id"]
```

- [ ] **Step 2: Run and confirm failure**

Run: `cd backend && $PY -m pytest tests/test_user_data_transfer.py tests/test_library_sync.py -q -k "conversation"`
Expected: FAIL

- [ ] **Step 3: Implement**
- [ ] **Step 4: Run the full backend suite** (command in Global Constraints). Expected: only the known asyncssh failure.
- [ ] **Step 5: Commit** — `feat(sync): export, import and sync graph, whiteboard and compare conversations`

---

### Task 6: Shared SSE client

**Files:**
- Modify: `frontend/src/api.js` (`streamChatAPI` ~678, `streamCompareChatAPI` ~840, `streamGraphChatAPI` ~882, `getCompareChatHistoryAPI` ~929, `getCompareChatSessionsAPI` ~948)
- Test: `frontend/tests/aiPanelApi.test.js`

**Interfaces:**
- **Produces:**
  - `streamEvents(path: string, body: object, { onToken, onDone, onError, onEvent }) -> () => void` (abort).
    - It is the body of today's `streamChatAPI` with the SSE parser, the `retry_original` re-run and the plain-text fallback.
    - It posts JSON to `API_BASE + path`.
  - `streamChatAPI(...)`: same signature, now delegating.
  - `streamGraphChatAPI(body, handlers)`, `streamCompareChatAPI(body, handlers)`: thin wrappers over `streamEvents('/chat/graph/stream' | '/chat/compare/stream', body, handlers)`.
  - Remove `getCompareChatHistoryAPI` and `getCompareChatSessionsAPI`. Remove `getChatSessionsAPI` / `getChatHistoryAPI` in Task 13 when their last caller goes.

- [ ] **Step 1: Write the failing test** (fake `fetch` as the file already does)

```js
test('streamGraphChatAPI parses conversation, answer and done events', async () => {
  const events = []; let text = ''
  await new Promise(done => streamGraphChatAPI({ kind: 'graph', new_conversation: true, messages: [] }, {
    onToken: d => { text += d }, onEvent: (n, p) => events.push(n), onDone: done, onError: done }))
  assert.equal(lastFetch.url.endsWith('/chat/graph/stream'), true)
  assert.deepEqual(events, ['conversation', 'answer', 'answer', 'done'])
  assert.equal(text, 'Hi there')
})
```

- [ ] **Step 2: Run** `cd frontend && node --test tests/aiPanelApi.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** `npm run test:unit`. Expected: PASS.
- [ ] **Step 5: Commit** — `refactor(chat): one SSE client for every chat stream`

---

### Task 7: Enter the target's most recent conversation

**Files:**
- Modify: `frontend/src/aiPanel/panelState.js`, `frontend/src/aiPanel/aiPanel.js` (`showCurrent` ~280, `api.open` ~725), `frontend/src/main.js` (`openDocumentChat` ~8694 and the runtime `openAiPanel` ~19653 drop `recent`)
- Test: `frontend/tests/aiPanelState.test.js`, e2e `frontend/tests/e2e/ai-panel.spec.js`

**Interfaces:**
- **The rule** (user decision 2026-12-10, every kind):
  - When the panel shows a target with no remembered conversation, it enters that target's most recent conversation (`listConversationsAPI({ kind, target })[0]`, already sorted newest first).
  - Only when the target has none does it show an empty new conversation.
  - A remembered conversation still wins.
  - This replaces the spec's "or an empty new one if it has none" for targets that do have conversations.
- **`panelState.enter(conversationId)`:**
  - Sets `view = { target: view.target, conversationId }` (a new view object) and remembers it.
  - It keeps the quote. Unlike `pick`, it does not pin.
- **`aiPanel`, inside `showCurrent()`:**
  - Applies only when the panel is visible: a closed panel never fetches on tab focus.
  - Runs once per view object with `target` set and `conversationId` null, tracked in a `WeakSet`.
  - Fetches the list, then calls `state.enter(rows[0].id)` and re-shows, but only if all of these still hold:
    - the same view is current;
    - it has no conversation id;
    - its record has no messages and no pending stream;
    - `rows[0]` exists.
  - `[+]` (`startNew`) creates a new view object and marks it checked, so the fetch never overrides a deliberate new conversation.
  - When a remembered conversation 404s (`forgetConversation`), the resulting empty view is unchecked, so it falls back to the most recent one.
- **The `recent` option of `api.open` goes away;** the rule covers it. Callers drop `recent: true`. Task 11's `openCompareChat` calls `aiPanel.open({ target })`.

- [ ] **Step 1: Write the failing tests**

```js
test('enter shows a conversation on the same target and keeps the quote', () => {
  const state = createPanelState({ storage: null })
  state.quote(docA, { text: 'q' })
  state.enter('conv-1')
  assert.deepEqual([state.get().conversationId, state.get().quote?.text, state.get().pinned], ['conv-1', 'q', false])
  state.focus(docB); state.focus(docA)
  assert.equal(state.get().conversationId, 'conv-1')
})
```

e2e in `ai-panel.spec.js`:

```js
test('opening a paper enters its most recent conversation', async ({ page }) => {
  const older = { ...convA, id: 'conv-a-old', title: 'Older', last_message_at: '2026-11-01T00:00:00Z', messages: [] }
  const newer = { ...convA, messages: [{ id: 1, role: 'user', content: 'Question about A' }, { id: 2, role: 'assistant', content: 'Answer A' }] }
  await setupPanel(page, { conversations: [newer, older] })
  await openDoc(page, 'doc-A')
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('.ai-panel-conv-title')).toHaveText('Question about A')
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Answer A')
  await expect(panel(page).locator('#ai-panel-list')).toBeHidden()
})
test('[+] keeps an empty new conversation even though the paper has older ones', async ({ page }) => { ... })
test('a closed panel does not fetch conversations on tab focus', async ({ page }) => { ...state.listed stays empty while switching tabs... })
```

The graph, whiteboard and Paper2Code e2e tests in Tasks 9, 10 and 12 each add one case: with a mocked existing conversation for that target, opening the panel on that page shows it.

- [ ] **Step 2: Run** `node --test tests/aiPanelState.test.js` and `npm run build && npx playwright test tests/e2e/ai-panel.spec.js`. Expected: FAIL on the new cases.
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** the same commands plus `npm run test:unit`. Expected: PASS. Earlier `ai-panel.spec.js` cases that expected an empty new conversation on a target with conversations change to expect the most recent one. Ledger each change.
- [ ] **Step 5: Commit** — `feat(chat): AI panel enters the target's most recent conversation`

---

### Task 8: Panel capabilities the new targets need

**Files:**
- Modify: `frontend/src/aiPanel/aiPanel.js`, `frontend/src/aiPanel/documentAdapter.js`, `frontend/src/main.js` (the `installAiPanel` call ~3656), `frontend/src/styles/ai-panel.css`, `frontend/src/locales/{ko,en}/chat.json`
- Test: `frontend/tests/aiPanelAdapters.test.js` (new, `node --test`, same fake-DOM approach as `tests/paper2codeChat.test.js`)

**Interfaces:**
- **Adapter contract additions** (all optional):
  - `composerTools: Element`: placed in `.chat-input-footer` while a target of this kind is shown. It replaces the global `composerTools` param, which is removed. The document adapter receives `aiPanelProvider`.
  - `applyQuote(target, quote, text, context) -> string`: returns the message content and may set fields on `context`. Without it, the panel keeps today's PDF quote logic.
  - `quoteLabel(quote) -> string`: chip text for non-text quotes, e.g. Paper2Code `file · L3–L9`.
- **Panel API additions:**
  - `contextChanged()`: re-renders the chips and the header label of the shown target. Pages call it when their selection or viewport changes.
  - `focusTab(tab)` is also called by pages when their inner target changes (board or paper switch). Its existing key comparison already switches targets.
  - Read-only: `loadRecord` stores `record.readonly = conversation.readonly`. A read-only record renders a notice `chat:panel.readonly` above the composer and disables input and send.
  - `installAiPanel({ ..., inline: HTMLElement | null })`:
    - With `inline`, the root is appended to that element with class `ai-panel--inline`. It is always shown.
    - It has no topbar button, no global shortcut listener, no `window.__easypaperAiPanel`, no `ai-panel-open` body class and no resizer.
    - `focusTab` is never wired.
- **Labels:** `chat:panel.targets.{graph,whiteboard,compare,paper2code}`. They are used when `target.label` is empty and for list rows whose `target_label` is empty.

- [ ] **Step 1: Write the failing tests**

```js
test('adapter composer tools swap with the shown kind', () => {
  const docTools = el('div'); const graphTools = el('div')
  const panel = installAiPanel({ tabs: fakeTabs(), adapters: { document: fakeAdapter('document', { composerTools: docTools }), graph: fakeAdapter('graph', { composerTools: graphTools }) } })
  panel.open({ target: { kind: 'graph', id: 'graph', label: '' } })
  assert.equal(graphTools.parentElement?.className, 'chat-input-footer')
  assert.equal(docTools.parentElement, null)
})
test('applyQuote shapes the message and the context', async () => { ...adapter returns 'plain question' and sets context.quote... })
test('a read-only conversation disables the composer', async () => { ...messages API returns conversation.readonly true... })
test('inline panel registers no global shortcut or button', () => { ...two installs; window.__easypaperAiPanel is the non-inline one... })
```

If the fake DOM in `tests/paper2codeChat.test.js` cannot host the panel (it needs `CSS.escape`, `getBoundingClientRect`), put these four cases in the e2e spec `tests/e2e/ai-panel-targets.spec.js` instead, and ledger the move.

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** `npm run test:unit && npm run build && npx playwright test tests/e2e/ai-panel.spec.js`. Expected: PASS (step 1 panel behaviour unchanged).
- [ ] **Step 5: Commit** — `feat(chat): per-kind composer tools, quote hook, read-only and inline AI panel`

---

### Task 9: Graph target and removal of the graph chat

**Files:**
- Create: `frontend/src/aiPanel/graphAdapter.js`
- Modify:
  - `frontend/src/researchGraphController.js`: remove the graph chat state and functions (`graphChat*`, `rg-chat-*`, the inspector chat tab and pane, `#rg-ask-ai-btn`, `mountChatModelPicker` / `streamGraphChatAPI` / `formatChatHtml` / `installCodeCopy` deps if unused);
  - `frontend/src/main.js`: the controller deps ~9140–9175, `openGraphPaperChat`, and the adapter in `installAiPanel`;
  - graph CSS (`.rg-chat-*`, `.rg-inspector-tab*` for chat), `common.json` `researchGraph.chat.*` keys that become unused.
- Test: `frontend/tests/aiPanelAdapters.test.js`, e2e `frontend/tests/e2e/ai-panel-targets.spec.js` (new), `frontend/tests/e2e/research-graph-interaction.spec.js` (drop the chat cases)

**Interfaces:**
- **Controller:**
  - It gains `getAiContext()`, which returns:
    - with a selected node:

      ```js
      { nodeId, nodeType, nodeLabel, primaryDocId, relatedDocIds, graphContext, paperCount }
      ```

      built with `collectGraphChatContext(lastGraphData, selectedNodeId, { maxRelatedPapers: 5, activeNode })`;
    - otherwise `null`.
  - It takes a dep `onAiContextChange()` and calls it after a selection change and after graph data reloads.
- **`createGraphAdapter({ graph: () => controller, composerTools })`:**
  - `kind: 'graph'`.
  - `targetOf(tab)`: for `tab.kind === 'page' && tab.target === 'graph'`, returns `{ kind: 'graph', id: 'graph', label: t('chat:panel.targets.graph') }`.
  - `getContext()`: `graph()?.isMounted() ? graph().getAiContext() || {} : {}`.
  - `scopeLabel()`: `chat:graph.scopeNode` `{label, count}` or `chat:graph.scopeOverview`.
  - `starterPrompt()`: `chat:graph.starterNode` / `chat:graph.starterOverview`.
  - `stream(...)`:

    ```js
    streamGraphChatAPI({ kind: 'graph', conversation_id, new_conversation, messages,
                         node_id, node_type, node_label, primary_doc_id, related_doc_ids, graph_context }, handlers)
    ```

    It returns the abort function.
- **Main:**
  - A `ProviderModelPicker` for the `graph` group becomes the graph adapter's `composerTools` (reuse the `graphChatPicker` construction).
  - `#rg-chat-paper-btn`: `openGraphPaperChat(docId)` becomes "select stays as is, `aiPanel.open({ target: graphTarget })`". The panel then shows the node's papers.
  - The heatmap's `data-hm-open-chat` keeps opening the paper's document conversation.

- [ ] **Step 1: Write the failing e2e** (mock `/api/library/graph**` like `research-graph-interaction.spec.js`, and `/api/chat/graph/stream` with an SSE body)

```js
test('graph page chats about the selected node in the global panel', async ({ page }) => {
  // open #graph, select the paper node "Paper One"
  await page.locator('#ai-panel-toggle').click()
  await expect(panel(page).locator('#ai-panel-input')).toBeVisible()
  await expect(panel(page).locator('.ai-panel-scope')).toContainText('Paper One')
  await panel(page).locator('#ai-panel-input').fill('How is it related?')
  await panel(page).locator('#ai-panel-input').press('Enter')
  const body = JSON.parse((await streamRequest).postData())
  expect(body).toMatchObject({ kind: 'graph', new_conversation: true, primary_doc_id: 'p1', node_label: 'Paper One' })
  await expect(panel(page).locator('.chat-message.assistant')).toContainText('Graph answer')
  await expect(page.locator('#rg-ask-ai-btn, #rg-inspector-tab-chat, #rg-chat-input')).toHaveCount(0)
})

test('graph node selection updates the context chip without switching conversation', async ({ page }) => { ... })
test('[+] on the graph page starts a new graph conversation', async ({ page }) => { ... })
```

- [ ] **Step 2: Run** `npm run build && npx playwright test tests/e2e/ai-panel-targets.spec.js -g graph`. Expected: FAIL.
- [ ] **Step 3: Implement** the adapter, the controller hooks and the removal.
- [ ] **Step 4: Run** `npm run test:unit && npm run build && npx playwright test tests/e2e/ai-panel-targets.spec.js tests/e2e/research-graph-interaction.spec.js tests/e2e/spotlight-actions.spec.js`. Expected: PASS. Update the spotlight command count only by commands removed here, and say so in the commit.
- [ ] **Step 5: Commit** — `feat(chat): graph target in the AI panel; remove the graph chat`

---

### Task 10: Whiteboard target

**Files:**
- Create: `frontend/src/aiPanel/whiteboardAdapter.js`
- Modify: `frontend/src/whiteboard/whiteboardModel.js`, `frontend/src/pages/whiteboardPage.js` (`loadBoard` ~2765, selection bar render, viewport change), `frontend/src/main.js` (whiteboard host ~7080, adapter)
- Test: `frontend/tests/whiteboardModel.test.js`, e2e `ai-panel-targets.spec.js`

**Interfaces:**
- **`serializeBoardForAi(state, itemIds = null, { maxChars = 12000 } = {}) -> { text: string, docIds: string[] }`:**
  - `itemIds` null means the whole board.
  - Lines, in this order:
    - frames: `Frame: <title>`;
    - paper groups whose items are included: `Paper: <title>` (and the group `docId` goes into `docIds`);
    - text items in z-order:
      - sticky / text: `Sticky: <text>`;
      - markdown: `Note: <title> — <content>`;
      - figure / snippet: `Figure: <label> — <caption> (p.N)`;
      - matrix: `Table: <title> | <columns>` then one row per line;
      - shape with label: `Shape: <label>`;
    - connectors with a label between included items: `Link: <from> → <to>: <label>`.
  - The text is cut at `maxChars` with a final `…`.
  - `docIds` are unique, in order of first appearance, and capped at 6.
- **Whiteboard page:**
  - `getAiContext()` returns `{ boardId, title, state, itemIds }`. `itemIds` is the selected item ids if any, else the ids of items whose bounds intersect the visible world rect (`screenToWorld` of the canvas container corners), else `null`.
  - It returns `null` while no board is loaded.
  - Host callbacks `onAiTargetChange()` (after `loadBoard` and after a board rename) and `onAiContextChange()` (selection change, viewport change throttled to 300 ms).
- **`createWhiteboardAdapter({ board: () => pageContext, loadBoard: getWhiteboardAPI, composerTools })`:**
  - `targetOf(tab)`: a whiteboard page tab with a loaded board gives `{ kind: 'whiteboard', id: boardId, label: title }`; else null.
  - `prepare(target)`: when the board is not on screen, fetch it once and cache its state, for whole-board context.
  - `getContext(target)`: `{ text, docIds } = serializeBoardForAi(...)` from the live page when `boardId === target.id`, else from the cache with `itemIds = null`.
  - `stream`: `streamGraphChatAPI({ kind: 'whiteboard', board_id: target.id, graph_context: text, related_doc_ids: docIds, conversation_id, new_conversation, messages }, handlers)`.
  - `scopeLabel`: `chat:whiteboard.scopeSelection` `{count}` / `scopeVisible` / `scopeBoard`.
- **Main:** a `ProviderModelPicker` for the `whiteboard` group becomes this adapter's `composerTools`. Wire `onAiTargetChange` to `aiPanel.focusTab(tabWorkspace.focusedTab())` and `onAiContextChange` to `aiPanel.contextChanged()`.

- [ ] **Step 1: Write the failing tests**

```js
test('serializeBoardForAi lists selected items and their papers', () => {
  let s = createEmptyBoardState()
  s = addPaperToState(s, { id: 'p1', metadata: { title: 'Paper One' }, total_pages: 1 }).state  // match the real return shape
  s.items.n1 = { id: 'n1', type: 'sticky', text: 'key idea', x: 0, y: 0, w: 10, h: 10, z: 99 }
  const pageItem = Object.values(s.items).find(i => i.type === 'page')
  assert.deepEqual(serializeBoardForAi(s, new Set(['n1'])).docIds, [])
  const all = serializeBoardForAi(s)
  assert.match(all.text, /Paper: Paper One/); assert.match(all.text, /Sticky: key idea/)
  assert.deepEqual(all.docIds, ['p1'])
  assert.deepEqual(serializeBoardForAi(s, new Set([pageItem.id])).docIds, ['p1'])
})
test('serializeBoardForAi caps text length', () => { ...a 20k-char sticky... assert.ok(text.length <= 12000) })
```

e2e: `whiteboard page chats about the board and switches target with the board`. It opens `#whiteboard` with two mocked boards and sends, expecting a body matching `{ kind: 'whiteboard', board_id: 'b1' }` with `graph_context` containing the sticky text. It then switches to board `b2` and checks that the panel header shows `b2`'s title with an empty new conversation.

- [ ] **Step 2: Run** `node --test tests/whiteboardModel.test.js` and the e2e with `-g whiteboard`. Expected: FAIL.
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** `npm run test:unit && npm run build && npx playwright test tests/e2e/ai-panel-targets.spec.js tests/e2e/whiteboard*.spec.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(chat): whiteboard target in the AI panel`

---

### Task 11: Compare target and removal of the compare screen

**Files:**
- Create: `frontend/src/aiPanel/compareAdapter.js`
- Modify:
  - `frontend/src/main.js`:
    - remove `compareScreen` and `compareChatState`, `openCompareScreen`, `renderCompare*`, `sendCompareChatMessage`, `showCompareScreen` and their listeners;
    - `launchCompareByDocIds`, the library compare buttons ~7325–7365 and the `#compare?ids=` route ~19111 open the panel;
    - remove the `openCompare` tabs hook ~3632;
  - `frontend/src/workspaceTabs.js` (`chatsShowingCompare` ~923, the `openCompare` call ~1018);
  - `frontend/src/pages/whiteboardPage.js` host `openCompareDocs`;
  - `frontend/index.html` (`#compare-screen` ~359);
  - compare CSS.
- Test: e2e `frontend/tests/e2e/compare-chat.spec.js` (rewrite against the panel), `workspace-tabs.spec.js` / `workspace-split-view.spec.js` if they reference the compare route.

**Interfaces:**
- **`compareTarget(docs: {id, title}[]) -> { kind: 'compare', id: sortedIds.join(','), label: titles.join(' · ') }`**, exported from `compareAdapter.js`.
- **`createCompareAdapter({ composerTools })`:**
  - `kind: 'compare'`.
  - `targetOf: () => null`. Compare has no tab; it is opened explicitly.
  - `getContext: () => ({})`.
  - `stream`: `streamCompareChatAPI({ doc_ids: target.id.split(','), conversation_id, new_conversation, messages }, handlers)`.
  - `starterPrompt`: `chat:compare.starter`.
  - `composerTools`: the same `aiPanelProvider` element as the document adapter. The panel moves it between kinds.
- **Entry points:**
  - `openCompareChat(ids)` in `main.js` fetches the docs, then calls `aiPanel.open({ target: compareTarget(docs) })`. Task 7's rule enters the most recent conversation.
  - Library selection buttons, `launchCompareByDocIds`, the whiteboard `openCompareDocs` and the `#compare?ids=…` deep link all call it. The deep link then routes to `#library`.

- [ ] **Step 1: Write the failing e2e** (rewrite `compare-chat.spec.js`)

```js
test('library compare opens the AI panel on a compare conversation', async ({ page }) => {
  // select two docs in the library, click #lib-select-compare-btn
  await expect(panel(page)).toBeVisible()
  await expect(panel(page).locator('.ai-panel-target')).toHaveText('Document A · Document B')
  // send -> request to /api/chat/compare/stream with doc_ids ['doc-A','doc-B'] and new_conversation true
  await expect(page.locator('#compare-screen')).toHaveCount(0)
})
test('#compare?ids= deep link opens the same conversation', async ({ page }) => { ... recent conversation is shown ... })
test('a compare conversation with a deleted paper is read-only', async ({ page }) => { ... readonly: true -> notice, input disabled ... })
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** `npm run build && npx playwright test tests/e2e/compare-chat.spec.js tests/e2e/workspace-tabs.spec.js tests/e2e/workspace-split-view.spec.js tests/e2e/minimal-ui.spec.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(chat): compare target in the AI panel; remove the compare screen`

---

### Task 12: Paper2Code target and removal of the assistant pane

**Files:**
- Create: `frontend/src/aiPanel/paper2codeAdapter.js` (gets `buildCodeChatRequestPayload` and `formatQuoteChipLabel` from `paper2codeChat.js`)
- Delete: `frontend/src/paper2code/paper2codeChat.js`, `frontend/tests/paper2codeChat.test.js`. Move its payload and label tests into `tests/aiPanelAdapters.test.js`.
- Modify:
  - `frontend/src/pages/paper2codePage.js`: remove `chatPane`, `setChatOpen`, the right pane, `#p2c-assistant-toggle-btn` and `syncChatContext`; `handleAskSelectedCode` / `handleAskComment` call `host.openAiPanel({ quote })`;
  - `frontend/src/paper2code/paper2codeApi.js`: drop `fetchCodeChatHistoryAPI`, `clearCodeChatHistoryAPI`, `streamCodeChatAPI`;
  - `frontend/src/main.js` `buildPaper2CodeHost`;
  - `paper2code.json` keys `chat.*` / `topbar.toggleAssistant*`;
  - P2C CSS.
- Test: `frontend/tests/aiPanelAdapters.test.js`, `frontend/tests/paper2codePage.test.js` (drop chat assertions, add the quote handoff), e2e `ai-panel-targets.spec.js`

**Interfaces:**
- **Paper2Code page:**
  - `getAiContext()` returns `{ docId, title, targetType, conceptId, currentPage }` or `null` when no paper is selected.
  - Host callbacks:
    - `onAiTargetChange()` after `selectPaper`;
    - `onAiContextChange()` after the active concept / full-example target changes;
    - `openAiPanel({ quote })`, where `quote = { code, label, lineStart, lineEnd }`.
- **`createPaper2CodeAdapter({ page: () => pageApi, composerTools, modelSelection: () => ({provider, model, effort}) | null })`:**
  - `targetOf(tab)`: a paper2code page tab with a selected paper gives `{ kind: 'paper2code', id: docId, label: title }`.
  - `applyQuote(target, quote, text, context)`: sets `context.quote = quote` and returns `text`. The quoted code never enters the question text.
  - `quoteLabel(quote)`: `formatQuoteChipLabel(quote.label, quote.lineStart, quote.lineEnd)`.
  - `stream(...)`:

    ```js
    streamEvents(`/paper2code/${encodeURIComponent(target.id)}/chat/stream`, {
      ...buildCodeChatRequestPayload({ question, targetType, conceptId, quote: context.quote,
                                       modelSelection: modelSelection(), currentPage, verifyEvidence }),
      conversation_id, new_conversation }, handlers)
    ```

    `question` is the last user message.
  - `onCitation(target, citation)` opens `#viewer?id=…&page=…` (same as the document adapter's no-runtime path).
  - `totalPages`: from the page's project document when on screen, else 0.
- **Main:**
  - `mountPaper2CodeModelPicker` mounts into the adapter's `composerTools` element once; its handle's `getValue()` feeds `modelSelection`.
  - `openAiPanel({ quote })` calls `aiPanel.open({ target: p2cTarget, quote: { text: quote.code, ...quote } })`. The quote chip shows `quoteLabel`.

- [ ] **Step 1: Write the failing tests**

```js
test('code quote goes out as quoted_code', () => {
  const context = {}
  const content = adapter.applyQuote(target, { code: 'x = 1', label: 'model.py', lineStart: 3, lineEnd: 3 }, 'why?', context)
  assert.equal(content, 'why?')
  const body = captured(() => adapter.stream({ target, messages: [{ role: 'user', content }], context, newConversation: true, ...noop }))
  assert.deepEqual([body.question, body.quoted_code, body.quoted_line_start, body.new_conversation], ['why?', 'x = 1', 3, true])
})
```

e2e:
- `Paper2Code page chats about the open paper; the editor Ask AI quotes code into the panel`: the editor's `.p2c-cm-comment-ask` makes the panel show a chip `model.py · L3`; the send goes to `/api/paper2code/doc-A/chat/stream`; `#p2c-assistant-toggle-btn` has count 0.

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement**
- [ ] **Step 4: Run** `npm run test:unit && npm run build && npx playwright test tests/e2e/ai-panel-targets.spec.js tests/e2e/paper2code*.spec.js`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(chat): Paper2Code target in the AI panel; remove the assistant pane`

---

### Task 13: AI Chats page with every conversation and an in-page chat view; tools-card icon

**Files:**
- Modify:
  - `frontend/src/pages/aiChatsPage.js`: rewrite the list part; keep the page shell, header and empty state copy;
  - `frontend/index.html`: `#page-chats` drops `.chat-session-subtabs` / `#chat-session-list`; `#chat-toggle-btn` svg becomes the `panelRight` (or `layers`) icon;
  - `frontend/src/main.js`: `chatSubtab*` refs, `#chat?id=` route ~19125, `renderAiChatsPage` call ~7068, the `getChatSessionsAPI` use ~10792;
  - `frontend/src/api.js`: remove `getChatSessionsAPI` / `getChatHistoryAPI` when no caller is left;
  - backend: remove `/chat/sessions`, `/chat/compare-sessions` and `/chat/{session_id}/history` routes and their tests only if no frontend caller is left (grep first, then decide and ledger).
- Test: e2e `frontend/tests/e2e/ai-panel-targets.spec.js`, plus any existing spec that opens `#chats` (grep `page-chats` / `#chats`).

**Interfaces:**
- **`renderAiChatsPage(documentMode, host)`**, where `host = { adapters, toast, confirm }` is passed from `main.js`.
- **Layout:** the page renders a two-column layout.
  - **Left:**
    - kind filter chips `all | document | compare | graph | whiteboard | paper2code` (`chat:chats.filter.*`);
    - rows from `listConversationsAPI({ kind })`, each with title, target label (or `chat:panel.targets.<kind>`), relative time and a "대화" action;
    - the `#chat?id=<doc>` deep link pre-selects that doc's latest conversation.
  - **Right:** one inline panel, created once per page mount with `installAiPanel({ tabs: null-object, adapters: host.adapters, inline: rightColumn, toast, confirm })`.
- **"대화" / row click:** `inlinePanel.open({ target: { kind: row.kind, id: row.target, label }, conversationId: row.id })`. The side panel is not opened.
- **Mode:** the general-documents mode hides the graph / whiteboard / paper2code filters (those pages do not exist there).
- **Concurrency:** the inline panel and the side panel are independent instances. The same conversation can be shown in both. Ledger the ruling: no cross-instance stream lock; a reasonable user does not send from both at once, and a second send just appends.

- [ ] **Step 1: Write the failing e2e**

```js
test('AI Chats lists every kind and opens a conversation inside the page', async ({ page }) => {
  // conversations: document, compare, graph, whiteboard, paper2code
  await page.evaluate(() => { location.hash = '#chats' })
  await expect(page.locator('#page-chats .aic-row')).toHaveCount(5)
  await page.locator('#page-chats [data-kind-filter="graph"]').click()
  await expect(page.locator('#page-chats .aic-row')).toHaveCount(1)
  await page.locator('#page-chats .aic-row [data-action="chat"]').click()
  await expect(page.locator('#page-chats .ai-panel--inline .chat-message')).toHaveCount(2)
  await expect(page.locator('#ai-panel')).toBeHidden()          // the side panel stays closed
  await page.locator('#page-chats .ai-panel--inline #ai-panel-input').fill('follow up')
  // send -> /api/chat/graph/stream with conversation_id of that row
})
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.** Inline and side panel ids collide (`#ai-panel-input`, …). Scope element lookups inside `root` (`$` already does). Switch the inline instance's root to `id="ai-panel-inline"`. Do not reuse `id="ai-panel"` for it.
- [ ] **Step 4: Run** `npm run test:unit && npm run build`, then the full e2e suite with 3 workers. Expected: PASS except known load timeouts (re-run those alone).
- [ ] **Step 5: Commit** — `feat(chat): AI Chats page lists every conversation with an in-page chat view`

---

### Task 14: Real-provider smoke and cleanup

**Files:** none committed except fixes.

- [ ] **Step 1: Backend smoke with real Claude Code (haiku)** through a temporary pytest file in `backend/tests/` that is deleted afterwards, mirroring the step 1 smoke:
  - Graph conversation, two turns.
    - Turn 1 selects p1 and turn 2 selects p1 plus p2.
    - Expect the turn 2 prompt to carry `[E:paper_p2]` and "Also relevant, supplied earlier" for `paper_p1`.
    - The answer names papers as `[논문: …]`.
  - Whiteboard conversation: its CLI session is separate from the graph one.
  - Paper2Code: a new conversation's turn 1 has full evidence even after the legacy Paper2Code session saw it.
- [ ] **Step 2: Delete** the temporary test, `~/.claude/projects/*smoke*` transcripts and `backend/easypaper.db`.
- [ ] **Step 3: Full verification:** the backend suite, `npm run test:unit`, `npm run build`, and full e2e with 3 workers.
- [ ] **Step 4: Commit** any fixes the smoke forced, each with a test.
