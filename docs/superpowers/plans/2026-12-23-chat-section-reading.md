# Chat Section Reading Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A document or Paper2Code question gets every page it needs: the whole section it names, and any page the model asks for.

**Architecture:** `document_outline.py` turns the parsed pages into sections with exact start and end positions. `retrieve_context` puts the sections a question names first. `page_reading.py` tells the model which pages it has and answers its `<<<READ:6, 8-9>>>` line by asking the same question again with those pages added.

**Tech Stack:** FastAPI, pytest; vanilla ES modules, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-23-chat-section-reading-design.md`

## Global Constraints

- At most 2 page requests per question; the call after that says no more can be requested.
- Pages added on request: 40,000 characters per question in total. The first evidence keeps its 40,000 (Ollama 16,000).
- Ollama gets the section lookup only, never the request line.
- The outline in the prompt is at most 6,000 characters; the deepest levels go first.
- Only document chat and Paper2Code chat change. Compare, graph, whiteboard and library chats do not.
- The request line is never shown or stored. A question counts once for the rate limit.
- Every new UI string: `ko`, `en`, `ja`, `zh-Hans` and `developer-context.json`. `npm run build` checks it.

## Review Focus

1. **The marker split across tokens, or an `AnswerRestart` in the middle of it:** nothing of it reaches the screen. Task 3.
2. **The second call cites evidence of the first:** the citation stays. Task 4.
3. **A model that asks for pages it already has, or that do not exist:** it goes straight to the last call. Task 3.
4. **A resumed CLI session whose ledger was just cleared:** pages are not claimed as supplied. Task 4.
5. **"Table 2.2", "5.2%", "GPT-4.1" when sections 2.2, 5.2 and 4.1 exist:** not read as sections. Task 2.

---

### Task 1: Outline

**Files:** Create `backend/services/document_outline.py`; test `backend/tests/test_document_outline.py`

**Interfaces — Produces:**
- `Section(number: str, title: str, level: int, start_page: int, start: int, end_page: int, end: int)`, frozen. `start` and `end` are character positions in the text of their page.
- `document_outline(pages: list[dict], source_path: str = "", content_kind: str = "pdf") -> list[Section]`, in reading order.
- `format_outline(sections, limit: int = 6000) -> str`: one line per section, `2.2 Title (p.6-11)`.

- [x] Failing tests: subsections stay inside their parent; a numbered list inside 2.2 does not end it; a contents page is not taken for the body; `II-B`; `A.1` after the references; bookmarks when there are no numbered headings; the page is left out when the next heading opens it; the limit drops the deepest level.
- [x] Implement. End of a section = its next sibling, else the next heading of an ancestor, else the first later heading that sorts after it, else the references, else the end.
- [x] Compare the ranges on the 18 parsed papers with the text.

### Task 2: Sections a question names

**Files:** Modify `backend/services/document_outline.py`, `backend/services/context_retrieval.py`; tests `test_document_outline.py`, `backend/tests/test_section_retrieval.py`

**Interfaces — Produces:**
- `sections_in_question(question: str, sections) -> list[Section]`
- `retrieve_context(..., sections: Sequence[Section] = ())`: their chunks come first.
- `ContextResult.omitted_pages: frozenset[int]`: pages of those sections that did not fit.

- [x] Failing tests: "section 2.2", "2.2절", "§2.2", "2.2와 3.1 비교", "II-B", "부록 A", a two-word title; and the Review Focus 5 inputs. Retrieval returns every page of the section, keeps the current page, and reports omitted pages at a small budget.
- [x] Implement, run `test_grounded_screen_context.py`, `test_cross_lingual_retrieval.py`, `test_document_modes.py`.

### Task 3: Page requests

**Files:** Create `backend/services/page_reading.py`; test `backend/tests/test_page_reading.py`

**Interfaces — Produces:**
- `reading_prompt(sections, total_pages) -> str` for the system prompt.
- `PageReader(doc_id, pages, revision, evidence, earlier=(), omitted=(), can_request=True, sections=())` with `.evidence: list[dict]` and `async answer(messages, ask) -> AsyncIterator[str | PagesRequested]`, where `ask(header: str, evidence: list[dict], messages: list[dict])` returns a token stream. When it asks again, the last message says that it is the same question and which pages it needed.
- `PagesRequested(pages: list[int])`; `strip_requests(text: str) -> str`.

- [x] Failing tests: request then answer; split marker; restart; two requests at most; invalid pages; budget; marker after a real answer is only removed; a short remark before the marker still counts as a request; `can_request=False`.
- [x] Implement.

### Task 4: Both chat endpoints

**Files:** Modify `backend/routers/chat.py`, `backend/routers/paper2code.py`, `backend/services/llm_client.py`; tests `backend/tests/test_chat_page_reading.py`

**Interfaces — Produces:** SSE event `reading` with `{"pages": [6, 8, 9]}`. `resumed_evidence(session_id, provider) -> dict` in `llm_client`.

- [x] Failing tests on both endpoints: the event, the second call's evidence, one stored question and one stored answer without the marker, citations from both calls, Ollama without the rule.
- [x] Implement, run every chat, Paper2Code and CLI session test.

### Task 5: Panel

**Files:** Modify `frontend/src/aiPanel/aiPanel.js`, `frontend/src/locales/*/chat.json`, `developer-context.json`; test `frontend/tests/e2e/ai-panel.spec.js`

- [x] Failing test: `reading` shows "p.6, 8–9" until the answer starts.
- [x] Implement, `npm run test:unit`, `npm run build`, the AI panel specs.

### Task 6: Real check

- [x] Haiku and Luna on the design's questions plus a bare "이 섹션 설명해줘", through the real endpoint code. No Antigravity calls (quota).
- [x] Full backend and frontend tests; compare failures with `origin/main`.
