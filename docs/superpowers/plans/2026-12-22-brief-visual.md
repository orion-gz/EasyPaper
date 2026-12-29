# Brief 한눈에 보기 그림 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Brief 맨 위에 논문의 구조와 핵심 아이디어를 보여 주는 AI 생성 HTML 그림을 표시한다.

**Architecture:** 새 모듈 `brief_visual.py`가 페이지 번호가 붙은 본문을 모델에 보내고, 채팅의 HTML 그림 컴파일러로 검증한 A2UI surface를 `page_insights`에 저장한다. 라우터는 시작(POST)과 상태(GET)를 나눠 제공한다. 프런트엔드 모듈 `briefVisual.js` 하나가 요청, 대기, 표시, 재시도를 맡고 뷰어 모달과 Notes가 함께 쓴다.

**Tech Stack:** FastAPI, SQLite, pytest, Vanilla JS, Vite, Playwright

**Spec:** `docs/superpowers/specs/2026-12-22-brief-visual-design.md`

## Global Constraints

- 연구 모드 문서만. `local_only` 문서는 생성하지 않는다.
- 본문 한도 60,000자(앞 45,000 + 뒤 15,000), Ollama는 `OLLAMA_CONTEXT_BUDGET_CHARS`(16,000자)를 3:1로 나눈다.
- 검증 실패 시 한 번만 다시 요청. 제한 시간 480초. 화면은 3초 간격으로 확인.
- 저장 위치 `page_insights`, kind `brief_visual_v1`, suffix는 언어 코드.
- Sandbox 보안 규칙(`_UNSAFE_SANDBOX_PATTERNS`, CSP, `sandbox="allow-scripts"`)을 바꾸지 않는다.
- 새 문구는 locale 네 개(ko, en, ja, zh-Hans)와 `developer-context.json`에 추가한다. JS에 한글 문자열을 직접 쓰지 않는다.

## Review Focus

- 생성 중에 Brief를 닫았다 다시 열기: 같은 생성을 이어서 기다리고 새로 호출하지 않는다. (Task 3)
- 실패한 논문의 Brief를 여러 번 열기: 자동으로 다시 호출하지 않고 '다시 시도'를 보여 준다. (Task 3)
- 글자가 없는 스캔 PDF: 모델을 부르지 않고 실패로 끝난다. (Task 3)
- Notes에서 논문을 빠르게 바꾸기: 앞 논문의 그림이 뒤 논문에 나타나지 않는다. (Task 5)
- 대기 중 네트워크 오류: 진행 표시가 끝없이 돌지 않고 '다시 시도'가 나온다. (Task 4)

---

### Task 1: 섹션 제목 인식

**Files:**
- Modify: `backend/services/section_parser.py`
- Test: `backend/tests/test_section_parser.py`

**Interfaces:**
- Produces: `detect_sections(pages) -> dict[str, str]` (이름과 반환 형식은 그대로)

- [ ] **Step 1: 실패하는 테스트 작성**

```python
def test_words_in_sentences_are_not_headings():
    pages = [_page(1, "Abstract\nOur method improves results.\n\n1. Introduction\nPrior work fails."),
             _page(2, "3. Method\nWe hypothesize A."), _page(3, "5. Conclusion\nA holds.")]
    sections = detect_sections(pages)
    assert "Prior work fails" in sections["intro_related"]
    assert "We hypothesize A" in sections["method_results"]

def test_conclusion_on_the_reference_page_is_kept():
    pages = [_page(1, "1. Introduction\nWhy."), _page(2, "3. Methods\nHow."),
             _page(3, "5. Conclusion\nA holds.\nReferences\n[1] Someone. Some Paper. 2020.")]
    sections = detect_sections(pages)
    assert "A holds" in sections["conclusion"] and "Someone" not in sections["conclusion"]

def test_method_heading_of_an_appendix_does_not_drop_the_conclusion():
    pages = [_page(1, "1. Introduction\nWhy."), _page(2, "5. Conclusion\nA holds."), _page(3, "A. Method\nDetails.")]
    assert "A holds" in detect_sections(pages)["conclusion"]
```

- [ ] **Step 2: 실패 확인** — `pytest tests/test_section_parser.py -q`, 새 테스트 실패
- [ ] **Step 3: 구현**
  - 제목 정규식 다섯 개: 줄 시작(`^[ \t#*]*`)에서 시작하고 뒤에 `(?=[^\n.,;]{0,40}[:.]?[ \t*]*$)`가 온다. 방법 제목은 `Methods`와 앞의 `our|the|proposed|materials and`도 받는다.
  - `_find_reference_start_offset`은 페이지 시작이 아니라 참고문헌 제목 줄의 위치를 돌려준다.
  - 결론보다 뒤에 있는 방법·결과 위치는 무시한다.
- [ ] **Step 4: 통과 확인** — `pytest tests/test_section_parser.py tests/test_primer.py tests/test_reference_ranking.py tests/test_paper2code_pipeline.py tests/test_adaptive_briefing.py -q`
- [ ] **Step 5: 실제 논문 측정** — 앱이 파싱한 11편에서 방법 없음 3 이하, 결론 없음 3 이하. PDF 65편에서 방법 없음 19 이하, 결론 없음 8 이하.
- [ ] **Step 6: Commit** — `fix(brief): read real section headings`

### Task 2: 그림용 본문, 프롬프트, 검증

**Files:**
- Create: `backend/services/brief_visual.py`
- Test: `backend/tests/test_brief_visual.py`

**Interfaces:**
- Consumes: `find_reference_start_page_index`, `select_briefing_excerpts`, `compile_html_visual_surface_with_reason`, `compile_and_validate_surface_dict`, `_load_builtin_html_visual_body`
- Produces:
  - `build_source(pages: list[dict], document_type: str, budget: int = MAX_SOURCE_CHARS) -> str`
  - `build_instruction(language: str) -> str`
  - `validate_visual(raw: str, doc_id: str, total_pages: int) -> dict` — surface를 돌려주고, 거부하면 이유를 담은 `ValueError`

- [ ] **Step 1: 실패하는 테스트 작성** — 테스트마다 확인할 것:
  - `build_source`: 각 페이지에 `--- Page N ---`가 붙고, 참고문헌 시작 페이지까지만 포함된다. 한도를 넘으면 앞 3/4와 뒤 1/4이 남고 길이가 한도 이하다. 50쪽 이상이면 `select_briefing_excerpts` 결과와 같다. 글자가 없으면 `""`.
  - `build_instruction`: 채팅의 HTML 규칙(`NO external URLs`, `.ep-cite`)과 언어 이름이 들어 있고 `ArchitectureDiagram`, `{{`는 없다.
  - `validate_visual`: 정상 그림은 root가 `SandboxVisual`이고 caption이 없다. `object location` 글자는 `ValueError`에 `location`이 나온다. `data-ep-page="99"`(총 12쪽)는 `99`가 나온다. 글자가 없는 SVG, 블록이 없는 답도 `ValueError`.
- [ ] **Step 2: 실패 확인** — `pytest tests/test_brief_visual.py -q`, import 실패
- [ ] **Step 3: 구현** — HTML 규칙은 `HTML_VISUAL.md`의 "Rules for HTML visual blocks"부터 `{{SURFACE_HINT}}` 줄 앞까지 잘라 쓴다. 규칙이 한 곳에만 있어 채팅과 어긋나지 않는다. 표시를 못 찾으면 예외를 낸다.
- [ ] **Step 4: 통과 확인** 후 **Commit** — `feat(brief): prompt and checks for the at-a-glance visual`

### Task 3: 생성, 저장, API

**Files:**
- Modify: `backend/services/brief_visual.py`, `backend/routers/primer.py`, `backend/services/llm_client.py` (`stream_chat`에 `config_group="analysis"`)
- Test: `backend/tests/test_brief_visual.py`, `backend/tests/test_llm_model_groups.py`

**Interfaces:**
- Produces:
  - `get_state(doc: dict, target_lang: str) -> dict`, `start(doc: dict, target_lang: str, force: bool = False) -> dict` — 둘 다 `{"status": "none"|"pending"|"ready"|"failed"|"unavailable", "visual": surface | None}`
  - `POST /api/library/{doc_id}/brief-visual` body `{target_lang?, force?}`, `GET /api/library/{doc_id}/brief-visual?target_lang=`

- [ ] **Step 1: 실패하는 테스트 작성** — `test_reference_ranking.py`의 `Model`, `running` 방식을 따른다. 확인할 것:
  - 시작하면 `pending`, 끝나면 `ready`. 호출은 1회이고 `config_group="analysis"`, `usage_label="brief_visual"`.
  - 첫 답이 거부되면 이유를 담아 한 번 더 요청한다. 두 번 거부되면 `failed`이고, `force` 없이 다시 시작해도 호출이 늘지 않는다.
  - 동시에 시작해도 호출은 1회. 글자 없는 PDF는 호출 0회에 `failed`.
  - `force`가 실패하면 `failed`와 함께 이전 그림이 남는다. 문서 revision이 바뀌면 저장하지 않는다.
  - DB에 `<iframe>`이 든 값을 직접 넣으면 `get_state`가 그림을 돌려주지 않는다.
  - `local_only`, 일반 모드 문서는 `unavailable`이고 호출 0회. 다른 사용자의 문서는 404. `GET`은 생성을 시작하지 않는다.
- [ ] **Step 2: 실패 확인**, **Step 3: 구현**
  - 실행 중인 작업과 실패 기록은 `(doc_id, revision, lang)`을 key로 메모리에 둔다. 서버가 다시 시작되면 `none`부터 다시 시작한다.
- [ ] **Step 4: 통과 확인** — `pytest tests/test_brief_visual.py tests/test_llm_model_groups.py tests/test_primer_router.py -q` 후 **Commit** — `feat(brief): generate and store the at-a-glance visual`

### Task 4: 뷰어 Brief

**Files:**
- Create: `frontend/src/briefVisual.js`, `frontend/tests/e2e/brief-visual.spec.js`
- Modify: `frontend/src/library.js`, `frontend/src/main.js`, `frontend/index.html`, `frontend/src/style.css`, `frontend/src/locales/*`

**Interfaces:**
- Produces:
  - `library.js`: `startBriefVisual(docId, targetLang, force = false)`, `fetchBriefVisual(docId, targetLang)`
  - `briefVisual.js`: `briefVisualEnabled(mode) -> boolean`, `mountBriefVisual(container, { docId, targetLang, totalPages, onJumpPage }) -> cleanup()`
- Consumes: Task 3 API, `mountOrUpdateA2uiHost`, `cleanupA2uiSurfaces`

- [ ] **Step 1: E2E 작성** — 확인할 것:
  - 도구 모음의 Brief에 iframe과 안내 문구가 보이고, 그림 안의 `p. 2`를 누르면 모달이 닫히고 2페이지로 이동한다.
  - 처음 열 때 뜨는 Brief에서 누르면 2페이지부터 읽기 시작한다.
  - `pending` 다음에 `ready`가 오면 Brief 글은 처음부터 보이고 그림이 나중에 채워진다.
  - `failed`면 '다시 시도'가 보이고, 누르면 `force: true`로 요청한다. `GET`이 500이어도 같다.
  - 모델 JS에 문법 오류가 있어도 그림과 페이지 링크가 동작한다.
  - 그림이 스스로 `emitAction`으로 페이지 이동을 보내면 무시한다.
  - Sandbox 설정이 꺼져 있으면 요청하지 않는다. `unavailable`이면 이유를 표시한다.
  - 폭 390px에서 모달에 가로 스크롤이 없다.
- [ ] **Step 2: 구현**
  - 모달의 `#primer-body` 안, 탭 위에 `<div id="primer-visual">`을 둔다. Brief 글을 표시한 뒤 붙이고, 닫을 때 정리한다.
  - `onJumpPage`는 `navigator.userActivation?.isActive`일 때만 부른다. 페이지 이동이 아닌 동작은 무시한다.
  - 처음 열 때는 `hidePrimerModal({ page })`로 넘기고, 책갈피보다 먼저 적용한다.
  - '동작 줄이기' CSS는 animation과 transition의 시간을 0.01ms로 줄인다. `animation: none`이면 투명하게 시작하는 요소가 보이지 않는다.
- [ ] **Step 3: 확인** — `npm run test:unit`, `npm run build`, 새 E2E 통과 후 **Commit** — `feat(viewer): show the paper at a glance in the brief`

### Task 5: Notes

**Files:**
- Modify: `frontend/src/pages/notesPage.js`
- Test: `frontend/tests/e2e/brief-visual.spec.js`

- [ ] **Step 1: E2E 작성** — 브리핑 탭에 그림이 보이고, 페이지 링크가 `#viewer?id=…&page=2`로 연다. A의 그림이 늦게 도착하는 동안 B로 바꾸면 B에 A의 그림이 나타나지 않는다. 일반 모드에서는 요청하지 않는다.
- [ ] **Step 2: 구현** — 브리핑 내용 맨 위에 자리를 두고, 내용을 다시 그릴 때마다 이전 그림을 정리한 뒤 새로 붙인다.
- [ ] **Step 3: 확인** 후 **Commit** — `feat(notes): show the paper at a glance in the briefing tab`

### Task 6: 실제 모델과 전체 확인

- [ ] **Step 1:** 설정된 읽기 분석 모델로 방법 논문, 서베이, 실험 논문을 한 편씩 생성한다. 사용자의 DB에는 저장하지 않는다. 구조, 수치, 페이지 번호를 원문과 대조하고 라이트·다크, 390px·620px 화면을 본다. 어긋나면 프롬프트를 고치고 다시 확인한다.
- [ ] **Step 2:** 백엔드 전체 테스트, 프런트 단위 테스트, 빌드, Brief·Notes·채팅 A2UI E2E를 병렬로 실행한다. 실패는 `origin/main`과 비교한다.
- [ ] **Step 3:** 전체 diff를 검토하고 고친 뒤 커밋한다.
