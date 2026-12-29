# Changelog

EasyPaper의 변경 이력입니다. 데스크톱 릴리스는 버전별로, 이전 변경 사항은 병합된 날짜별로 정리합니다.

## 1.7.3 - 2026-12-27

### 한국어 (1.7.2 → 1.7.3)

- AI 패널의 A2UI 버튼을 "시각화"로 바꾸고, `/`를 입력하면 스킬 목록을 표시하며, `/a2ui`와 `/sandbox`로 다음 답변의 시각화 형식을 지정
- 연구 그래프의 논문 사이 연결선을 관련도와 점수에 따라 다른 굵기로 표시하고, 클릭하면 연결 강도를 수치로 표시
- 확대·축소를 개선: Ctrl+휠과 터치패드 핀치(Windows 앱, Chromium 계열 브라우저)가 입력한 만큼 빠르게 반응하고, 버튼 확대·축소는 부드럽게 움직이며, 확대 후 흐려지거나 포인터 아래 지점이 밀리는 문제를 수정
- 수식 하나를 상자 하나로 강조하고 일부만 가리켜도 전체를 선택하며, 번호 없는 수식과 `(1-9)`, `(3a)` 같은 번호를 인식하고, 수식이 문장을 끊거나 주변 문장을 끌어들이지 않도록 수정
- 그림·표를 열면 맞는 그림과 캡션 전체를 보여 주고, 그림 라벨, 두 단에 걸친 캡션, 선이 적은 표, 잘려 나간 도면의 영역을 바르게 인식
- 단과 그림을 건너 이어지는 문장과 문단을 하나로 유지하고, 읽는 순서를 바로잡으며, 러닝 헤드, 쪽 번호, 여백 용어가 본문에 섞이지 않도록 수정
- 한국어·중국어·일본어 논문의 띄어쓰기, 수식, 캡션, 참조, 참고문헌 목록을 바르게 읽고, 한글(HWP) 수식 글꼴, Symbol 글꼴, 문자표가 없는 글꼴, 오래된 LaTeX 비트맵 글꼴의 글자를 복원
- 스캔 문서를 Tesseract 프로그램으로 읽어 서버가 멈추거나 단이 섞이지 않게 하고, 필요한 쪽에만 OCR을 적용하며, 옆으로 스캔한 쪽과 Marker·MinerU가 읽은 스캔의 문장 위치를 지원
- Marker·MinerU가 빠뜨린 본문, 참고문헌, 알고리즘, 각주를 유지하고, 글자는 PDF 원문의 철자를 따르며, 쪽 경계의 문단과 표의 행을 바르게 나눔
- 괄호로 묶은 위첨자 번호와 더 다양한 저자 표기를 인용으로 연결
- 저장한 논문은 열 때 새 규칙으로 한 번 다시 분석하고 저장한 번역을 새 분석에 연결. 번역, 주석, 메모, 채팅 기록은 그대로 유지
- 여러 논문을 동시에 분석할 때 서로 섞이는 문제를 고치고, 그림을 빼고 텍스트를 읽어 분석을 단축
- AI 답변이 생성되는 동안 채팅이 깜박이는 문제를 수정
- 설정 창이 토글할 때 튀는 문제, 탭을 옮긴 뒤 탭 바 스크롤과 대화상자 포커스, 화면 문구를 불러오는 중의 클릭 유실, 랩 모드 CLI가 먼저 종료될 때 답변이 사라지는 문제를 수정
- 새 기능과 작은 개선 사항을 소개하는 업데이트 둘러보기 슬라이드를 추가하고, 1.7.2 둘러보기를 본 사용자에게는 새 슬라이드만 표시

### English (1.7.2 → 1.7.3)

- Rename the AI panel's A2UI button to Visual, list the skills when you type `/`, and set the format of the next visual answer with `/a2ui` or `/sandbox`.
- Draw links between papers in the research graph with a width that follows their relevance and score, and show the strength when a link is clicked.
- Improve zoom: Ctrl+wheel and touchpad pinch (Windows app and Chromium browsers) respond as fast as the input, the zoom buttons ease, and pages no longer turn blurry or drift under the pointer.
- Highlight each formula as one box from any of its parts, recognise unnumbered formulas and numbers such as `(1-9)` and `(3a)`, and keep formulas from cutting sentences or swallowing the text around them.
- Open a figure or table reference to the right picture and its whole caption, and detect figure labels, two-column captions, sparsely ruled tables, and clipped drawings correctly.
- Keep sentences and paragraphs whole across columns and figures, fix the reading order, and keep running heads, page numbers, and margin terms out of the body text.
- Read word spacing, formulas, captions, references, and bibliographies in Korean, Chinese, and Japanese papers, and recover letters from Hangul (HWP) equation fonts, the Symbol font, fonts without a character table, and old LaTeX bitmap fonts.
- Read scans with the Tesseract program so the server no longer stalls or mixes columns, use OCR only where needed, and handle sideways pages and sentence positions in scans read by Marker or MinerU.
- Keep the body text, references, algorithms, and footnotes that Marker and MinerU dropped, spell words as the PDF does, and split page-break paragraphs and table rows correctly.
- Link raised citation numbers in round brackets and more author name forms.
- Analyse each saved paper once more with the new rules when you open it, and reconnect its stored translation. Translations, annotations, memos, and chat history are kept.
- Keep papers that are analysed at the same time apart, and analyse faster by reading text without pictures.
- Stop the chat from flickering while an answer streams.
- Fix the Settings dialog jumping on toggles, tab bar scroll and dialog focus after moving tabs, clicks lost while page texts load, and Lab mode answers lost when the CLI exits early.
- Add update tour slides for the new features and a list of smaller improvements; people who saw the 1.7.2 tour see only the new slides.

## 1.7.2 - 2026-12-23

### 한국어 (1.7.1 → 1.7.2)

- 논문 브리핑을 기존 한계, 핵심 아이디어, 구조, 결과를 담은 그림 한 장으로 시작하고, 브리핑 글은 논문 본문을 근거로 쪽 링크, 읽는 순서, 관련 논문, 복습 질문을 함께 제공
- 통합 검색과 명령 팔레트에서 모든 문서의 본문과 번역문을 검색하고, 라이브러리 화면의 질문에는 문서 본문을 근거로 해당 쪽을 여는 인용과 함께 답변
- 연구 모드에 글쓰기 보조를 추가: 문장을 뒷받침하거나 반박하는 구절 찾기, 초안의 인용 검증, 논문 2~10편으로 문장마다 근거가 연결된 관련 연구 초안 작성을 지원하며 로컬 전용 논문은 외부 AI로 보내지 않음
- AI가 논문의 참고문헌을 평가해 관련이 깊은 10편을 인용 이유와 함께 새 사이드바 탭, 본문, 연구 그래프에 표시하고, 더 다양한 본문 인용 형식과 참고문헌 목록을 올바르게 연결
- Zotero와 컬렉션, 서지 정보, 태그, 노트를 양방향으로 동기화하고, 로컬 Zotero 7에서 가져오며, 충돌한 항목은 나란히 비교해 해결
- DOI, arXiv, BibTeX, CSL-JSON으로 논문을 가져오고, BibTeX나 `\cite{}` 복사와 `.bib`, RIS, CSL-JSON, Obsidian 노트 내보내기를 지원하며, 내 태그와 문서 노트를 추가
- 일본어와 중국어(간체) 화면, 번역이 필요 없는 문서를 위한 원문만 읽기 모드, 번역할 때 항상 지키는 내 용어집을 추가
- 수식을 클릭하면 바로 설명하고, 수식 상자를 수식 자체에 맞추며, PDF 추출 과정에서 깨진 수식을 번역문에서 LaTeX로 복원
- `/a2ui`로 인터랙티브 위젯을 직접 요청할 수 있고, 더 풍부한 구조도와 오프라인 수식 렌더링을 제공하며, AI가 답하기 전에 절 전체를 읽거나 필요한 쪽을 더 요청
- Claude Code와 Codex의 답변과 번역을 쓰는 대로 표시하고, AI 답변이 실패하면 오류 카드로 원인을 안내
- 모델 목록에 Claude Opus 5.6과 Sonnet 5.6, GPT-6.3 Astra, Gemini Helium, Qwen 3.8과 4, Muse Glimmer 1.5를 추가하고 GPT-5.6 Luna를 복원
- Marker가 놓친 기호, 수식, 캡션을 복원하고, Marker가 OCR 없이 실행되면 알려 주며, 스캔 PDF의 언어에 맞춰 MinerU의 글자 인식 모델을 선택
- 대시보드, 읽기 기록, 라이브러리를 더 빠르게 불러오고, 화면을 불러오는 동안 스켈레톤을 표시
- 100%가 아닌 화면 배율에서 집중 모드, 원문 강조, 드래그 선택의 위치가 어긋나는 문제, 메모를 열었을 때의 페이지 정렬, 업로드를 멈추게 하던 AI 분류 대화상자를 수정하고, 뷰어, 라이브러리, 화이트보드, Paper2Code, 채팅, 노트, 동기화의 여러 버그를 수정
- 새 기능을 소개하는 업데이트 둘러보기 슬라이드를 추가하고, 설정의 버튼은 이번 릴리스의 슬라이드만 다시 재생

### English (1.7.1 → 1.7.2)

- Open a paper briefing with one picture of its earlier limits, key idea, structure, and results. Briefing text is now grounded in the paper body with page links, a reading path, related papers, and review questions.
- Search the body text and translations of every document from workspace search and the command palette, and ask questions on the library page that are answered from your documents with citations that open the page.
- Add a writing assistant in research mode: find passages that support or contradict a sentence, check the citations in a draft, and draft related work from 2–10 papers with every sentence linked to its source. Local-only papers are never sent to external AI.
- Rank a paper's references with AI and explain the ten most relevant in a new sidebar tab, in the text, and in the research graph. More in-text citation forms and bibliography layouts are linked correctly.
- Sync collections, bibliographic data, tags, and notes with Zotero in both directions, import from a local Zotero 7, and resolve conflicts side by side.
- Import papers by DOI, arXiv, BibTeX, or CSL-JSON, copy BibTeX or `\cite{}`, export `.bib`, RIS, CSL-JSON, and Obsidian notes, and add your own tags and document notes.
- Add Japanese and Simplified Chinese interfaces, a source-only reading mode for documents that need no translation, and a personal glossary that translations must follow.
- Explain an equation by clicking it, fit equation boxes to the formula itself, and restore formulas that PDF extraction flattened as LaTeX in translations.
- Request an interactive widget with `/a2ui`, with richer architecture diagrams and offline math rendering, and let the AI read whole sections or ask for more pages before it answers.
- Show Claude Code and Codex answers and translations while they are written, and explain why an AI answer failed with an error card.
- Add Claude Opus 5.6 and Sonnet 5.6, GPT-6.3 Astra, Gemini Helium, Qwen 3.8 and 4, and Muse Glimmer 1.5 to the model lists, and restore GPT-5.6 Luna.
- Recover symbols, formulas, and captions that Marker lost, tell you when Marker runs without OCR, and match MinerU's text recognition to the language of scanned PDFs.
- Load the dashboard, reading history, and library faster, and show skeleton placeholders while screens load.
- Fix focus mode, source highlights, and drag selection at UI scales other than 100%, page alignment with memos open, AI classification dialogs that stalled uploads, and other bugs across the viewer, library, whiteboard, Paper2Code, chat, notes, and sync.
- Add update tour slides for the new features; the Settings button replays only this release's slides.

## 1.7.1 - 2026-12-16

### 한국어 (1.7.0 → 1.7.1)

- AI 답변에 인터랙티브 위젯을 표시: 선언형 A2UI 컴포넌트와 샌드박스 시각화를 AI 패널 답변 안에서 렌더링
- AI로 그림·표·수식을 설명: 오버레이에 자동 설명을 표시하고, 전용 모델 그룹과 개인정보 정책, 설정의 백그라운드 자동 생성 옵션을 제공하며 수식 설명과 더 선명한 잘라낸 이미지를 포함
- AI 패널 입력창에 질문이 읽는 문서를 칩으로 표시하고, 두 편 이상이면 그래프·뷰어·Paper2Code·비교·화이트보드 대상에서 다음 질문에 쓰지 않을 논문을 제외
- AI 패널 대화 전체에 하나의 채팅 모델을 사용하고 Paper2Code 모델 설정을 추가했으며, 화이트보드 모델은 AI 생성에만 적용
- 업데이트 창에 설치된 버전과 새 버전 사이의 모든 버전의 개발자 코멘트를 표시
- 로컬 전용 문서에서 파생된 항목은 OpenAlex 조회를 건너뛰고, KaTeX와 글꼴을 CDN 대신 번들로 제공하며, 웹·서버 설치는 기본 관리자 비밀번호를 바꾸도록 요구
- 확대·축소 중 페이지 프레임과 번역 블록이 페이지와 함께 크기를 바꾸고, 메모를 열어도 원문과 번역이 가운데 정렬을 유지
- 인라인 수식과 단 나눔이 있는 MinerU 문장을 매핑하고, 수식 오버레이와 AI 패널 근거 카드의 LaTeX 렌더링을 보강
- AI 입력창이 줄이 늘 때마다 커지도록 하고, 수식의 설명 버튼 위로 문장 메뉴가 열리지 않게 했으며, 기록과 노트 페이지에서 대시보드 문구를 불러오도록 수정
- 새 기능을 소개하는 업데이트 둘러보기 슬라이드 3장을 추가해 1.7.0 둘러보기를 본 사용자에게만 표시하고, 설정·서버 연결 대화상자와 스크롤바를 정리

### English (1.7.0 → 1.7.1)

- Show AI answers with interactive widgets: declarative A2UI components and sandboxed visuals render inside AI panel answers.
- Explain figures, tables, and equations with AI: overlays show automatic explanations, with a dedicated model group, a privacy policy, and a Settings option to generate them in the background. Equation explanations and crisper clipped images are included.
- List the documents a question reads as chips in the AI panel composer. With two or more, remove a paper from the next questions in the graph, viewer, Paper2Code, compare, and whiteboard targets.
- Use one chat model for all AI panel conversations and add a Paper2Code model setting; the whiteboard model now applies to AI generation only.
- Show developer comments for every version between your installed version and the new one in the update dialog.
- Skip OpenAlex lookups for anything derived from a local-only document, bundle KaTeX and fonts instead of loading them from CDNs, and require web and server installs to replace the default admin password.
- Keep the page frame and translation block in step with the page while zooming, and keep the original and translation centered when memos are open.
- Map MinerU sentences that contain inline math and column breaks, and harden LaTeX rendering for equation overlays and AI panel evidence cards.
- Grow the AI composer with each new line, keep the sentence menu from opening over an equation's Explain button, and load dashboard strings on the History and Notes pages.
- Add three update tour slides for the new features, shown only to people who saw the 1.7.0 tour, and tidy the Settings dialog, server connection dialog, and scrollbars.

## 1.7.0 - 2026-12-11

### 한국어 (1.6.9 → 1.7.0)

- AI 패널이 현재 화면을 이해하도록 개선: 라이브러리, 노트, 기록, 대시보드, 화이트보드, Paper2Code 화면에 대해 질문할 수 있으며, 데이터베이스에서 만든 화면 맥락을 워크스페이스별로 분리된 페이지 대화에 스트리밍
- 대화를 탐색·고정·잠금·삭제하는 AI 대화 페이지를 추가하고, 행 메뉴, 논문별 보기, 크기 조절 가능한 패널을 제공
- 연구 답변에서 라이브러리 밖 논문을 OpenAlex로 확인하고, 로컬 전용 논문이 포함된 비교 질문은 외부 조회에서 제외하며, 중지해도 답변이 사라지지 않도록 확인 시간을 제한
- 답변 링크를 앱 밖에서 열고, 선택·표시 논문 ID를 서버 한도로 제한하며, 라이브러리 범위 칩이 검색과 필터를 따르도록 하고, 노트 맥락에서 너무 큰 논문은 일부를 유지
- 화이트보드와 Paper2Code 홈을 카드로 표시하고 상단 바에 뒤로/앞으로 이동을 추가했으며, 라이브러리·노트·기록의 페이지 부제를 제거
- 업데이트 후 새 기능을 실제 화면 녹화로 소개하는 업데이트 둘러보기를 추가하고, 전역 AI 어시스턴트 패널을 안내
- DocC JSON을 읽어 JS 전용 문서를 가져오고, 전체 문서 가져오기, 계층형 목차, DocC 그룹 제목을 지원
- 설정 → 랩 모드에서 CLI 에이전트로 랩 서버를 설치: 생성된 설치 프롬프트가 Docker 또는 systemd를 묻고, 서버가 출력한 연결 코드를 앱이 해석
- 케밥 메뉴가 UI 배율과 관계없이 버튼 아래에 열리도록 하고 기록 버튼 정렬을 수정
- EasyPaper를 AGPL-3.0 라이선스로 공개

### English (1.6.9 → 1.7.0)

- Make the AI panel page-aware: ask about the Library, Notes, History, Dashboard, Whiteboard, and Paper2Code screens, with page context built from the database and streamed in page conversations kept separate per workspace.
- Add an AI Chats page to browse, pin, lock, and delete conversations, with row menus, a by-paper view, and resizable panes.
- Check papers outside the library on OpenAlex in research answers, keep compare questions about local-only papers out of external lookups, and bound the check so stopping cannot lose the answer.
- Open answer links outside the app, cap selected and visible paper ids to server limits, make the library scope chip follow search and filters, and keep part of an oversized paper in notes context.
- Show the Whiteboard and Paper2Code homes as cards with back/forward navigation in the top bar, and remove page subtitles from Library, Notes, and History.
- Add an update tour with real-UI screen recordings that introduces new features after an update, including the global AI assistant panel.
- Import JS-only documentation by reading DocC JSON, with full-document import, hierarchical outlines, and DocC group headings.
- Install the Lab server with a CLI agent from Settings → Lab mode: the generated install prompt asks for Docker or systemd, and the server prints a connection code the app parses.
- Open kebab menus under their button at any UI scale and align the history buttons.
- License EasyPaper under AGPL-3.0.

## 1.6.9 - 2026-12-06

### 한국어 (1.6.8 → 1.6.9)

- PDF 열기 및 스크롤 시 현재 보이는 페이지 렌더링을 우선 처리하고, 비트맵 페인팅 전에 페이지 시트를 먼저 표시하며 캐시 조회 지연 제한과 미리보기 유지로 반응성을 개선
- 가시 영역의 읽기 도구를 필요 시점에 생성하고 스크롤·제스처 중 번역 DOM과 텍스트 레이아웃 작업을 지연 처리하며, 텍스트 레이아웃 갱신 중에도 메모 편집기를 유지
- HTML 문서에서 원문을 먼저 표시하고 현재 보이는 영역의 번역을 지연 로딩·자동 갱신하도록 개선
- 문서 업로드 직후 데스크톱 동기화를 자동으로 재시도하고 완료 문구를 수정
- 랩 모드 가이드 전반에 온보딩 단계 바와 공통 선택기를 적용
- Antigravity, Claude Code, Codex CLI 제공자의 모델 목록을 최신화

### English (1.6.8 → 1.6.9)

- Prioritize visible PDF page rendering, display page sheets before bitmap painting, bound bitmap cache lookup latency, and preserve previews across detail updates for smoother opening and scrolling.
- Mount reading tools on demand, defer translation DOM and text-layout work during scroll and gestures, and keep active memo editors intact through text layout updates.
- Display original HTML article content first while loading and refreshing visible translations progressively.
- Retry desktop sync automatically after document uploads and fix sync completion messages.
- Apply the shared onboarding step bar and option selectors across Lab Mode setup guide flows.
- Refresh the Antigravity, Claude Code, and Codex CLI provider model catalogs.

## 1.6.8 - 2026-11-29

### 한국어 (1.6.7 → 1.6.8)

- 연구 홈에서 읽기 작업을 앞에 배치하고 이어 읽기 카드와 활동 히트맵을 정리했으며, 라이브러리와 읽기 목록 탐색을 간소화
- 문서와 이미지의 현재 읽기 맥락을 AI 채팅에 표시하고, 반복 인용을 개별적으로 유지하며 출처 라벨과 인용 구절 이동을 개선
- 좁은 화면에서 뷰어 패널 전환을 개선하고, 노트 목록에 Markdown과 메모 색상을 표시하며, 뷰어 도구 모음을 간소화
- 설정을 작업별로 묶고 데스크톱·뷰어 설정 레이아웃을 다듬었으며, 온보딩 연결 옵션과 CLI 로그인 선행 조건을 명확히 안내
- 웹 업데이트에서 npm 실행 경로를 찾고 프런트엔드 빌드를 원자적으로 교체하도록 개선
- 인용 오버레이가 갱신될 때 키보드 포커스를 유지하고 긴 PDF를 열 때 불필요한 렌더링 작업을 줄임

### English (1.6.7 → 1.6.8)

- Put reading actions first on Research Home, refine the resume card and activity heatmap, and simplify browsing the library and reading list.
- Show the current reading context in AI chat for articles and images. Preserve repeated citations, clarify source labels, and keep cited passages visible when navigating to them.
- Improve pane switching at narrow widths, render Markdown and memo colors in the reader's notes list, and simplify the viewer toolbar.
- Group settings by task, refine desktop and viewer settings layouts, and clarify onboarding connection options and the CLI sign-in prerequisite.
- Resolve the npm executable during web updates and rebuild the frontend atomically.
- Keep keyboard focus on citation controls when overlays refresh and reduce rendering work for long PDFs.

## 1.6.7 - 2026-11-27

### 한국어 (1.6.6 → 1.6.7)

- 워크스페이스(대시보드·라이브러리·읽기 기록·AI 채팅·노트·연구 그래프)와 뷰어 전반에 미니멀리스트 듀얼 아키타입 UI 리디자인 및 설정의 UI 스타일 선택 기능을 추가
- 한국어·영어 UI 문구를 다듬어 가독성과 맞춤법을 개선
- 온보딩 안내 버튼을 설정의 정보 탭으로 이동하고 여백 스타일을 수정하며, 대시보드의 가로·세로 스크롤바를 숨김
- 추출 상태 표시 점을 새로고침 버튼 왼쪽으로 배치하고, `llama-server`가 없을 때 Marker OCR로 폴백하도록 수정

### English (1.6.6 → 1.6.7)

- Redesign workspace (dashboard, library, reading history, AI chats, notes, research graph) and viewer with a minimalist dual-archetype UI and add a UI style selector in Settings.
- Polish English and Korean UI copy for clarity and fix Korean grammar.
- Move the onboarding guide button to the Info tab in Settings with fixed spacing, and hide horizontal and vertical scrollbars in the dashboard.
- Place the extraction status dot to the left of the refresh button and fall back to Marker OCR when `llama-server` is missing.

## 1.6.6 - 2026-11-24

### 한국어 (1.6.5 → 1.6.6)

- 현재 읽는 페이지 주변의 그림 오버레이를 점진적으로 추출하고 진행 상태를 표시
- 렌더링한 PDF 페이지 비트맵을 세션 간에 캐시하고 스크롤 중 렌더링된 페이지를 유지해 문서 다시 열기와 페이지 이동 속도를 개선
- 설정의 데이터 탭에서 PDF 페이지 캐시 상태를 확인하고 캐시를 삭제하는 기능을 추가

### English (1.6.5 → 1.6.6)

- Extract figure overlays progressively around the current reading page and show extraction status.
- Cache rendered PDF page bitmaps across sessions and retain rendered pages while scrolling for faster document reopening and navigation.
- View the PDF page cache status and clear the cache from the Data tab in Settings.

## 1.6.5 - 2026-11-23

### 한국어 (1.6.4 → 1.6.5)

- 읽는 페이지 주변의 그림 오버레이를 지연 추출하고, 캡션에서 교재 그림 번호를 복구하며 클릭 시 온디맨드로 그림을 찾도록 개선
- 업로드 시점의 PDF 텍스트·Marker·MinerU 추출을 첫 문서 열기 시점으로 지연하고, AI 분류를 분리해 뷰어 로딩 화면에 추출 진행 상태를 표시
- Tauri 데스크탑 뷰어 스크롤과 대형 문서 렌더링 성능을 개선하고, 문장 강조 박스를 통합해 기호·소수점 분리 현상을 수정
- 모델 추론 강도(reasoning effort) 슬라이더를 추가하고 추론 팝오버·모델 메뉴 정렬, 번역 프롬프트 칩, 다국어 프롬프트 표시 및 번역 설정 레이아웃을 개선
- Windows 원격 업로드의 Content-Length 처리, 업로드 ID 정리, 폴링 재개를 수정하고 한국어 README를 기본으로 연결

### English (1.6.4 → 1.6.5)

- Load figure overlays lazily around the active reading page, recover textbook figure labels from captions, and resolve textbook figures on demand when clicked.
- Defer PDF text and Marker/MinerU extraction from upload to first document open, separate AI classification from upload, and report extraction progress in the viewer loading screen.
- Improve Tauri desktop viewer scrolling and large-document rendering performance, and unify sentence highlight boxes to prevent symbol or decimal splits.
- Add a model reasoning effort slider, align the reasoning popover and model menu, and refine translation prompt chips, localized prompt displays, and translation setup layout.
- Fix Windows remote upload content-length handling, upload ID cleanup, and polling resume, and make the Korean README default with a link to the English README.

## 1.6.4 - 2026-11-21

### 한국어 (1.6.3 → 1.6.4)

- 첫 실행 시 번역 환경을 단계별로 설정하는 안내를 추가
- 번역 설정에 지침 칩과 고급 프롬프트 편집 기능을 추가
- 데스크톱 설정에 원격 서버 연결 및 라이브러리 동기화 상태를 표시
- API 및 개인 CLI 모델 목록을 갱신하고 사용 중단되거나 기업 전용인 Antigravity 모델을 숨김

### English (1.6.3 → 1.6.4)

- Add a step-by-step guide for setting up translation on first launch.
- Add translation instruction chips and an advanced prompt editor in settings.
- Show remote server connection and library sync status in desktop settings.
- Refresh API and personal CLI model lists and hide retired or enterprise-only Antigravity models.

## 1.6.3 - 2026-11-19

### 한국어 (1.6.2 → 1.6.3)

- CLI 설정에서 Antigravity, Claude Code, Codex 모델 선택 목록을 갱신
- 데스크톱 설정에서 업데이트 릴리스 노트를 Markdown으로 표시
- README를 최신화하고 Lab Mode와 SSH 연결의 한국어 가이드를 추가하여 한국어 README에 연결

### English (1.6.2 → 1.6.3)

- Update the Antigravity, Claude Code, and Codex model options in CLI settings.
- Render update release notes as Markdown in desktop settings.
- Update the README and add Korean guides for Lab Mode and SSH connections, with links from the Korean README.

## 1.6.2 - 2026-11-16

### 한국어 (1.6.1 → 1.6.2)

- PDF를 열 때 OCR·문서 분석을 백그라운드에서 실행하여 분석 완료를 기다리지 않고 읽기를 시작하도록 개선
- 분석 준비 상태를 표시하고 완료 후 OCR 텍스트·그림·참고문헌·목차를 갱신하며, 준비 실패 시에도 PDF 읽기를 유지
- OCR 텍스트 전환 중 강조 표시·밑줄의 위치와 메모 편집을 보존하고, 문서 전환 시 이전 문서의 비동기 결과가 현재 뷰어에 반영되지 않도록 수정

### English (1.6.1 → 1.6.2)

- Open PDFs without waiting for OCR and document analysis by preparing analysis sessions in the background.
- Show analysis preparation status and refresh OCR text, figures, references, and the outline when ready; keep PDFs readable if preparation fails.
- Preserve highlight and underline positions and memo editing during OCR text upgrades; prevent stale asynchronous results from affecting the viewer after switching documents.

## 1.6.1 - 2026-11-14

### 한국어 (1.6.0 → 1.6.1)

- Lab 설치·연결 가이드 및 환경별 설치·유지보수를 개선하고 SSH와 여러 추론 서버 연결을 지원
- 공유 모델 다운로드·검증·삭제, 개인 모델·CLI 설정, Lab 가입 제한 및 멤버 비밀번호·계정 삭제 관리를 개선
- 원격 라이브러리 로컬 캐시와 오프라인 동기화, 연결된 데스크톱 확인과 동기화 요청을 추가하고 계정 잠금·전송 검증·업로드 복구를 개선
- 접을 수 있는 문서 목차와 참고문헌 미리보기 카드를 추가하고 이전 WebView 및 페이지 이동 후 PDF 렌더링을 수정
- 라이브러리 메뉴, 채팅 코드·Markdown 표시, 설정 입력 피드백, 로딩·오류·빈 상태 UI를 개선하고 macOS CI 러너를 갱신

### English (1.6.0 → 1.6.1)

- Improved Lab setup and connection guides, deployment-specific installation and maintenance, with SSH and multiple inference server support.
- Improved shared model downloads, validation and deletion, personal model and CLI settings, Lab admission controls, and member password and account deletion management.
- Added remote library local caching, offline sync, connected desktop details and sync requests; improved account locking, transfer validation and upload recovery.
- Added a collapsible document outline and reference preview cards; fixed PDF rendering in older WebViews and after page jumps.
- Improved library menus, chat code and Markdown layout, inline settings feedback, loading, error and empty states; updated macOS CI runners.

## 1.6.0 - 2026-11-02

### 한국어 (1.5.6 → 1.6.0)

- 데스크톱 앱에서 로컬 사용과 원격 EasyPaper 서버 연결을 전환하고, 서버별 로그인 세션과 로컬 데이터를 분리
- 로컬·원격 라이브러리의 양방향 동기화 추가. 최초 병합 또는 한쪽 라이브러리 대체를 미리 확인하고, 충돌 시 자동 병합을 중단하며 실패한 동기화를 재개
- 웹과 원격 연결된 데스크톱 앱이 공유 서버의 계정·문서·AI 서비스를 사용하는 Lab Mode 추가. 관리자 모델 설정, 멤버 계정, 개인 CLI 실행 격리 및 배포 구성을 제공

### English (1.5.6 → 1.6.0)

- Added a choice between local use and a remote EasyPaper server in the desktop app, with separate server sign-in sessions and preserved local data.
- Added two-way local and remote library sync. Preview an initial merge or replacement, stop automatic merging on conflicts, and resume interrupted syncs.
- Added shared Lab Mode for the web app and remotely connected desktop app, with server accounts, documents, and AI services. It includes administrator model settings, member accounts, isolated personal CLI execution, and deployment configuration.

## 1.5.6 - 2026-11-01

### 한국어 (1.5.5 → 1.5.6)

- 문서를 열 때 준비·문서 정보 확인·PDF 로딩·페이지 렌더링·읽기 위치 복원 단계를 진행률과 함께 표시. PDF 다운로드 진행 상황도 반영하고 문서가 준비되거나 로딩에 실패하면 표시를 종료
- PDF 이미지 영역 추출에 실패했을 때 원인을 서버 로그에 기록하여 문제 진단을 개선

### English (1.5.5 → 1.5.6)

- Show staged progress while opening a document, from viewer preparation and metadata lookup through PDF loading, page rendering, and reading-position restoration. Reflect PDF download progress and dismiss the indicator when the document is ready or loading fails.
- Log PDF image-region extraction failures on the server to help diagnose errors.

## 1.5.5 - 2026-10-30

### 한국어 (1.5.4 → 1.5.5)

- 패키지 앱에서 Marker·MinerU의 자식 프로세스가 올바르게 시작되도록 수정
- 선택한 고급 PDF 파서를 관리형 작업자로 실행하고, 실패 시 다른 파서로 조용히 대체하지 않도록 수정. 파서 변경 후 이전 번역이 재사용되지 않도록 콘텐츠 버전을 갱신하고, 설치된 파서를 활성화하기 전에 모델 실행을 검증
- PDF 텍스트 선택과 문장 강조 표시가 문장 경계를 벗어나지 않도록 수정

### English (1.5.4 → 1.5.5)

- Fixed child-process startup for Marker and MinerU in the packaged app.
- Ran selected advanced PDF parsers through managed workers and prevented silent fallback to a different parser. Content revisions now change with the parser so stale translations are not reused, and installed parsers are activated only after model execution is validated.
- Kept PDF text selection and sentence highlights within sentence boundaries.

## 1.5.4 - 2026-10-29

### 한국어 (1.5.3 → 1.5.4)

- 설치 후 추가되는 Marker·MinerU 의존성이 사용하는 Python 표준 라이브러리를 플랫폼별 데스크톱 앱에 포함하여 `pickletools` 등 모듈 누락으로 파싱과 그림·표·수식 오버레이 추출이 실패하는 문제를 수정
- 데스크톱 앱 빌드 후 완성된 백엔드 실행 파일에서 주요 표준 모듈 21개의 import를 확인하도록 검사 추가

### English (1.5.3 → 1.5.4)

- Bundled platform-specific Python standard-library modules required by post-install Marker and MinerU dependencies, addressing missing-module failures such as `pickletools` during parsing and figure, table, and equation overlay extraction.
- Added a build check that imports 21 representative standard-library modules from the finished desktop backend executable.

## 1.5.3 - 2026-10-28

### 한국어 (1.5.2 → 1.5.3)

- 문서 업로드와 라이브러리 재처리에서 같은 PDF 파서 작업이 중복 실행되지 않도록 수정
- 패키지 앱의 Marker·MinerU 파서에 필요한 XML 모듈과 Marker의 `cmath` 모듈을 포함하여 실행 시 모듈 누락 오류를 수정
- 설정의 참고문헌 미리보기 선택 메뉴 정렬과 선택값 표시를 수정하고, 참고문헌 미리보기의 작업 버튼 간격을 조정

### English (1.5.2 → 1.5.3)

- Prevented duplicate PDF parser runs during document upload and library reprocessing.
- Bundled required XML modules for packaged Marker and MinerU parsers and `cmath` for Marker to fix missing-module errors at runtime.
- Fixed alignment and selected-value display in the reference preview settings picker, and adjusted spacing between reference preview action buttons.

## 1.5.2 - 2026-10-28

### 한국어 (1.5.1 → 1.5.2)

- PDF 추출 캐시 초기화 후 선택한 파서가 실패해도 PDF 기본 텍스트 선택·호버 기능과 좌우 메모 영역이 유지되도록 수정
- 캐시 초기화 후 뷰어를 다시 열 때 정렬된 메모가 접힌 상태로 남지 않도록 수정
- 패키지 앱의 Marker·MinerU 작업자가 선택한 파서의 의존성만 우선 사용하도록 수정하여 파서 전환 시 의존성 혼합을 방지

### English (1.5.1 → 1.5.2)

- Preserved native PDF text selection, hover actions, and left/right memo lanes when the selected parser fails after clearing the extraction cache.
- Restored expanded aligned memos when reopening the viewer after clearing its cache.
- Made packaged Marker and MinerU workers prioritize only the selected parser's dependencies, preventing dependency mixing when switching parsers.

## 1.5.1 - 2026-10-27

### 한국어 (1.5.0 → 1.5.1)

- 페이지의 모든 메모를 한 번에 왼쪽 또는 오른쪽 여백에 정렬하는 버튼을 추가. 메모가 없는 페이지에서는 버튼을 비활성화
- ChatGPT 로그인 및 OpenAI API 모델 목록에 GPT-6.1 Terra를 추가하고, ChatGPT 로그인에서는 추론 수준을 선택할 수 있도록 지원
- 활성 탭과 메모 정렬 버튼의 밑줄 표시를 부드러운 그림자 스타일로 변경하고 정렬 방향 아이콘을 수정
- 배포 검사에서 프런트엔드 E2E 테스트를 분할 실행하고 PR의 Tauri 검사를 병렬화하여 CI 안정성과 실행 시간을 개선

### English (1.5.0 → 1.5.1)

- Added buttons to align all memos on a page to the left or right margin at once; the buttons are disabled when the page has no memos.
- Added GPT-6.1 Terra to ChatGPT sign-in and OpenAI API model lists, with reasoning-level choices for ChatGPT sign-in.
- Replaced active tab and memo alignment underlines with soft shadows and corrected the alignment direction icons.
- Sharded frontend E2E deployment checks and ran Tauri pull-request checks in parallel to improve CI reliability and speed.

## 1.5.0 - 2026-10-26

### 한국어 (1.4.10 → 1.5.0)

- 개별 메모를 원문 페이지의 왼쪽 또는 오른쪽 여백에 정렬하는 기능을 추가. 메모를 문서 위치 순서대로 배치하고 원문과 연결선을 유지
- 병렬 보기에서 오른쪽 메모를 원문과 번역문 사이 또는 번역문 바깥에 배치하고, 메모가 페이지 높이를 넘을 때 아래 공간 확장 또는 메모 영역 스크롤을 선택하는 설정을 추가
- 메모에 굵게·기울임·제목·목록·인용·코드·링크 서식 도구와 단어 수 표시를 추가하고 조작 버튼을 서식 표시줄에 정리
- 정렬 해제 시 메모 위치와 편집 포커스를 유지하고, 정렬된 메모가 있어도 원문 페이지 크기를 유지하도록 수정
- 메모 조작 버튼의 색상을 메모 색상에 맞추고 설정 화면 컨트롤의 정렬을 개선

### English (1.4.10 → 1.5.0)

- Added left and right margin alignment for individual memos, ordered by their document anchors with connectors to the source text.
- Added settings to place right-aligned memos between the original and translation or outside the translation in parallel view, and to extend the page or scroll the memo margin when notes exceed page height.
- Added a memo formatting bar with bold, italic, heading, list, quote, code, and link actions plus a word count; moved memo controls into the bar.
- Preserved memo position and editing focus when detaching from a margin, and kept the original page size when memos are aligned.
- Matched memo control colors to their notes and improved control alignment in Settings.

## 1.4.10 - 2026-10-25

### 한국어 (1.4.9 → 1.4.10)

- 문서 또는 작업 공간 탭 전환 시 현재 문서의 읽기 세션을 종료하고, 해당 문서로 돌아오면 새 세션을 시작하도록 수정
- 빠르게 탭을 돌아올 때 이전 세션의 종료 저장을 기다리도록 하여 서로 다른 방문 기록이 하나의 세션으로 합쳐지는 문제를 방지
- 같은 문서 안에서 이동할 때는 읽기 세션이 유지되도록 수정

### English (1.4.9 → 1.4.10)

- Fixed reading-session tracking when switching document or workspace tabs: leaving a document ends the current visit, and returning starts a new session.
- Made rapid tab returns wait for the previous session to finish saving, preventing separate visits from being merged.
- Kept the reading session active when navigating within the same document.

## 1.4.9 - 2026-10-25

### 한국어 (1.4.8 → 1.4.9)

- 데스크톱 앱에 소스 배포 전용 ANTLR 의존성을 wheel로 포함하고 호환되는 MinerU 2.x 파이프라인을 사용하여 MinerU 설치 오류를 수정. 설정 새로고침 후에도 설치 결과와 오류 로그를 유지
- PDF 추출 캐시 초기화 후 선택한 파서를 텍스트와 그림·표·수식 영역에 적용하도록 수정. 앱 재시작 후에도 Marker·MinerU의 관리 환경에서 이미지 영역을 추출하도록 개선
- 읽기 설정을 뷰어 설정 카테고리로 이동
- 선택한 텍스트의 툴팁 작업 이름이 한 줄로 표시되도록 수정

### English (1.4.8 → 1.4.9)

- Fixed MinerU installation in packaged desktop apps by bundling the source-only ANTLR dependency as a wheel and using the compatible MinerU 2.x pipeline. Installation results and error logs remain visible after settings refreshes.
- Fixed PDF extraction-cache resets to apply the selected parser to text and figure, table, and equation regions. Marker and MinerU image extraction uses their managed environments, including after restarting the app.
- Moved reading preferences into the Viewer settings category.
- Kept selected-text tooltip action labels on one line.

## 1.4.8 - 2026-10-23

### 한국어 (1.4.7 → 1.4.8)

- Spotlight에서 라이브러리 문서 검색·열기, 최근 읽은 문서 조회, PDF 업로드, URL 가져오기, 진행 중인 작업 조회 명령을 추가
- 사이드바·전체 화면 전환, 탭 닫기·다시 열기, 밝은 테마·어두운 테마 지정 명령을 추가
- 페이지 이동, 확대율·너비 맞춤, 목차, 북마크, 페이지 메모, 문서 인용 복사를 지원하는 읽기 명령을 추가
- 질문 작성, 새 대화 시작, 선택한 텍스트 또는 현재 문서 요약을 지원하는 AI 명령을 추가하고 인수 검증·실행 가능 여부 확인을 적용
- 비라틴 문자 키보드 배열에서도 Ctrl/Cmd+K로 검색창을 열고 닫도록 개선하고 설정의 단축키 안내와 접근성 레이블을 추가

### English (1.4.7 → 1.4.8)

- Added Spotlight commands to search and open library documents, list recently read documents, upload PDFs, import URLs, and view running tasks.
- Added commands for sidebar and fullscreen controls, closing and reopening tabs, and selecting light or dark themes.
- Added reader commands for page navigation, zoom and fit width, outline, bookmarks, page memos, and copying document citations.
- Added AI commands to prepare a question, start a fresh conversation, and summarize selected text or the current document, with argument validation and availability checks.
- Improved Ctrl/Cmd+K to toggle search, including with non-Latin keyboard layouts, and added shortcut guidance in Settings and accessibility labels.

## 1.4.7 - 2026-10-21

### 한국어 (1.4.6 → 1.4.7)

- Spotlight 스타일 검색의 `/` 명령을 확장하여 설정 카테고리·작업 공간 페이지 이동, 테마 전환, 로그아웃, 읽기 작업을 지원. 명령 ID·번역된 이름·키워드로 검색할 수 있으며 미니멀 UI에서는 사용 가능한 페이지만 표시
- 검색창을 화면 중앙에 배치하고 검색·명령 안내 문구를 명확히 하며 검색 입력창의 포커스 테두리를 제거
- 검색 결과와 작업 목록을 포함한 작업 공간 화면의 글꼴·테마 토큰·간격을 일관되게 정리
- 참고문헌 읽기 우선순위 미리보기를 점수와 현재 페이지의 간결한 인용 이유로 정리. 요청 페이지별로 분석·캐시를 구분하고 해당 페이지의 인용 근거만 사용하도록 수정

### English (1.4.6 → 1.4.7)

- Expanded Spotlight-style search with `/` commands for settings categories, workspace pages, theme switching, logout, and reader actions. Find commands by ID, localized label, or keywords; minimal UI only lists available pages.
- Centered the search dialog, clarified search and command hints, and removed the search input focus border.
- Unified UI typography, theme tokens, and spacing across workspace views, including search results and the task list.
- Simplified reference reading-priority previews to a score and a concise citation reason for the current page. Analysis and cached results are scoped to the requested page, with citation evidence restricted to that page.

## 1.4.6 - 2026-10-20

### 한국어 (1.4.5 → 1.4.6)

- 참고문헌 미리보기에서 현재 문서를 이해하는 데 도움이 되는 읽기 우선순위를 분석하는 기능을 추가. 근거가 되는 인용 문맥, 인용 역할, 이유, 원문 페이지 이동을 제공하며 설정에서 자동 분석을 선택할 수 있음
- PDF의 선택 영역을 최대 5개까지 화면에 고정하는 기능을 추가. 캡처를 이동·크기 조절·접기·닫기하고 원본 페이지로 이동할 수 있으며 키보드로 영역을 선택할 수 있음
- PDF 추출 캐시를 삭제할 때 기존 번역본이 함께 삭제되지 않도록 수정

### English (1.4.5 → 1.4.6)

- Added reading-priority analysis in reference previews to help decide which cited works are useful for understanding the current document. It shows citation context, roles, reasons, and source-page links; automatic analysis is optional in Settings.
- Added up to five pinned captures of selected PDF regions. Captures can be moved, resized, collapsed, closed, and linked back to their source pages; keyboard selection is supported.
- Fixed PDF extraction-cache clearing so existing translations are preserved.

## 1.4.5 - 2026-10-16

### 한국어 (1.4.4 → 1.4.5)

- PDF 핀치 확대/축소 중 캔버스를 유지하고 확대/축소 렌더링을 개선하여 깜빡임과 빈 페이지 표시를 완화
- 페이지 요소 생성과 페이지 크기 조회를 제한된 묶음으로 처리하고 이전 문서 초기화를 취소하여 긴 문서를 열 때 뷰어 멈춤을 완화
- 확대/축소 시 PDF 페이지 크기를 재사용하고 화면 밖 페이지의 렌더링 캐시를 해제하여 반복 작업과 메모리 사용을 줄임
- Easy English 탭 갱신과 강조 표시 탐색의 반복 작업을 줄이고 긴 문서의 읽기 위치 탐색을 개선

### English (1.4.4 → 1.4.5)

- Preserved the PDF canvas through pinch zoom and improved zoom rendering to reduce flicker and blank pages.
- Reduced viewer stalls when opening long documents by creating page elements and loading page dimensions in bounded batches, while cancelling superseded document initialization.
- Cached PDF page dimensions across zoom changes and released off-screen PDF rendering caches to reduce repeated work and memory use.
- Reduced repeated Easy English tab updates and highlight scans, and improved reading-position lookup for long documents.

## 1.4.4 - 2026-10-16

### 한국어 (1.4.3 → 1.4.4)

- 문서별 읽기 설정 복원과 참조·그림·인용 페이지로 이동한 뒤 이전 읽기 위치로 돌아가는 기능을 추가
- PDF·기사 문서에서 선택한 텍스트를 번역·설명하는 빠른 작업과 키보드 선택 지원을 추가
- 원문만·번역만·나란히 보기를 지원하는 집중 읽기 모드를 추가하고 종료 시 기존 패널 배치를 복원
- 문서·메모·질문을 찾는 작업 공간 통합 검색과 Ctrl/Cmd+K로 여는 명령 팔레트를 추가
- 문서 처리 진행 상황 확인·문서 열기·실패한 작업 재시도를 지원하는 작업 진행 센터를 추가
- 새 읽기 기능별 설정을 추가하고 읽기 화면 상호작용·검색 취소·검색 및 작업 조회 비용 제한을 개선
- 인용 미리보기가 클릭 모드 설정을 따르도록 수정하고 업데이트를 정보 및 시스템 설정으로 이동하며 설정 화면 테마 미리보기 정렬을 수정

### English (1.4.3 → 1.4.4)

- Added per-document reading preference restoration and a return action after jumping to references, figures, or cited pages.
- Added configurable quick actions for translating and explaining selected text in PDF and article documents, with keyboard selection support.
- Added focus reading with original-only, translation-only, and side-by-side views, restoring the previous panel layout when leaving focus mode.
- Added workspace search for documents, memos, and questions, plus a command palette accessible with Ctrl/Cmd+K.
- Added a configurable task progress center for viewing document processing progress, opening documents, and retrying failed tasks.
- Added individual settings for the new reading features and improved reader interactions, search cancellation, and search/task query limits.
- Fixed citation previews to respect click mode, moved updates to About & System settings, and kept the theme preview aligned in Settings.

## 1.4.3 - 2026-10-15

### 한국어 (1.4.2 → 1.4.3)

- PDF 뷰어의 휠·핀치 확대/축소에 애니메이션 미리보기를 적용하고 제스처 종료 후 렌더링하도록 개선
- 휠 이벤트 단위별 확대/축소 동작을 일관되게 처리하고 제스처 시작 시 현재 렌더링 배율을 반영
- Antigravity 모델 목록에 Gemini 4 Argon Medium·High를 추가

### English (1.4.2 → 1.4.3)

- Smoothed PDF viewer wheel and pinch zoom with animated previews and deferred rendering after the gesture ends.
- Improved zoom consistency across wheel event units and preserved the current rendered scale when starting a zoom gesture.
- Added Gemini 4 Argon Medium and High to the Antigravity model list.

## 1.4.2 - 2026-10-14

### 한국어 (1.4.1 → 1.4.2)

- 탭을 끌어 순서를 바꿀 때 삽입 위치를 표시하고, 탭 영역 가장자리에서 자동 스크롤하며, 이동 애니메이션과 드래그 중 화면 갱신 처리를 개선
- 새 탭을 현재 탭 뒤가 아닌 탭 목록의 오른쪽 끝에 추가
- Codex 로그인 모델 목록에서 GPT-5.5, OpenAI API 모델 목록에서 o3·GPT-4o·GPT-4o Mini, Gemini 모델 목록에서 Gemini 3.1 Flash-Lite를 제거

### English (1.4.1 → 1.4.2)

- Improved tab reordering with an insertion marker, edge scrolling, move animation, and steadier behavior during drag updates.
- New tabs now open at the right end of the tab list.
- Removed GPT-5.5 from the Codex sign-in model list; o3, GPT-4o, and GPT-4o Mini from the OpenAI API list; and Gemini 3.1 Flash-Lite from the Gemini list.

## 1.4.1 - 2026-10-13

### 한국어 (1.4.0 → 1.4.1)

- 고정된 그림·표·수식 미리보기의 고정 해제를 추가하고 일반 미리보기로 전환하며 고정 상태와 접근성 레이블을 갱신
- 데스크톱 앱의 ZIP 데이터 가져오기에 앱 내부 확인 대화상자를 사용하도록 수정
- 설치형 앱에서 Git 없이 번들된 릴리스 메타데이터로 버전을 표시하도록 수정하고 Git 실행 불가 상황을 처리

### English (1.4.0 → 1.4.1)

- Added an unpin action for pinned Figure, Table, and Equation previews, returning them to a regular preview with updated pin state and accessible labels.
- Fixed ZIP data import to use the app's confirmation dialog in the desktop app.
- Fixed the installed app's version display to read bundled release metadata without requiring Git, and handled unavailable Git gracefully.

## 1.4.0 - 2026-10-12

### 한국어 (1.3.0 → 1.4.0)

- 그림·표·수식 미리보기 고정을 추가하고 여러 창 동시 표시·드래그·방향키 이동·접기·개별 닫기를 지원
- 작업 공간 모드별 호버·클릭 미리보기 설정을 추가하고 열린 문서 탭에 즉시 반영
- 설정 → 데이터 및 시스템에서 문서 원본·첨부 파일, 번역, 질문·비교 대화, 메모·주석, 폴더·그래프, 읽기 이력과 사용자·브라우저 설정의 ZIP 내보내기·가져오기를 추가
- 가져온 문서를 ID와 관계를 재매핑한 새 복사본으로 추가하고 공유 AI 모델·파서·번역 프롬프트 설정의 선택적 복원을 지원하며 인증정보·API 키는 제외
- 백업 검증과 가져오기 실패 시 롤백, 브라우저 설정 복원 재시도 및 영구 삭제된 문서를 포함한 비교 대화 보존을 지원

### English (1.3.0 → 1.4.0)

- Added pinnable Figure, Table, and Equation previews with multiple floating windows, dragging, keyboard movement, collapsing, and individual closing.
- Added a hover/click preview setting per workspace mode, applied immediately to open document tabs.
- Added ZIP export and import in Settings → Data & System for documents and attachments, translations, chats and comparisons, notes and annotations, folders and graphs, reading history, and user/browser settings.
- Imported documents are added as new copies with remapped IDs and relationships. Shared AI model, parser, and translation prompt settings can be restored optionally; credentials and API keys are excluded.
- Added backup validation and rollback on import failure, retryable browser-settings restoration, and preservation of comparison chats containing permanently deleted documents.

## 1.3.0 - 2026-10-12

### 한국어 (1.2.1 → 1.3.0)

- 라이트·다크 모드별 커스텀 테마, 테마 프리셋·색상 편집·설정 미리보기 및 문서 프레임 색상 동기화를 추가
- 미니멀 작업 공간 UI 모드를 추가하고 작업 공간 여백·카드·테마 미리보기를 개선
- 탭 간 읽기 기록을 유지하고 PDF 텍스트 선택·집중 모드 표시·Easy English 원문 대응을 수정
- 라이브러리 검색 취소·응답 순서 처리를 개선하고 빈 라이브러리에서도 폴더를 표시하며 일괄 작업의 부분 실패를 안내
- 휴지통 비우기 범위를 현재 작업 공간 모드로 제한하고 확인 대화상자 내부에 키보드 포커스를 유지
- 메모 화면 재방문 시 이벤트 중복 등록을 방지하고 브리핑 대상 언어를 반영하며 실패한 브리핑 재시도를 지원
- IME 조합 중 Enter 입력으로 채팅 내용이 전송되는 문제를 수정하고 API 모델 목록을 갱신
- Linux 릴리스 패키징 복구와 초안 릴리스의 RPM 업로드를 개선

### English (1.2.1 → 1.3.0)

- Added separate light/dark custom themes with named presets, editable colors, settings previews, and synchronized document-frame colors.
- Added a minimal workspace UI mode and refined workspace spacing, cards, and theme previews.
- Preserved reading history across tabs; fixed PDF text selection, Focus mode markers, and Easy English source matching.
- Improved library search cancellation and response ordering, kept folders visible in empty libraries, and reported partial failures in bulk actions.
- Scoped trash emptying to the current workspace mode and contained keyboard focus within confirmation dialogs.
- Prevented duplicate note event handlers across visits; honored the notes briefing target language and enabled retrying failed briefings.
- Preserved chat input during IME composition when pressing Enter and refreshed the API model catalog.
- Improved Linux release packaging recovery and draft-release RPM uploads.

## 1.2.1 - 2026-10-05

### 한국어 (1.2.0 → 1.2.1)

- Antigravity의 Claude 모델 목록을 Claude Sonnet 5.5·Opus 5.5로 업데이트
- Antigravity Claude의 추론 강도 선택지를 지원되는 Low·Medium·High로 정리
- 일반 모드의 라이브러리·대시보드·뷰어·비교 대화와 안내 메시지에서 ‘논문’ 대신 ‘문서’ 용어를 사용하도록 한국어·영어 UI를 정리

### English (1.2.0 → 1.2.1)

- Updated Antigravity's Claude model list to Claude Sonnet 5.5 and Opus 5.5.
- Aligned Antigravity Claude reasoning effort options with the supported Low, Medium, and High levels.
- Updated Korean and English UI copy to use document terminology in general mode across the library, dashboard, viewer, comparison chats, and status messages.

## 1.2.0 - 2026-10-03

### 한국어 (1.1.0 → 1.2.0)

- Windows·macOS 데스크톱 앱의 작업 탭과 창 조작 버튼을 창 전체 너비의 상단 바 한 줄로 통합하고, 사이드바를 탭 바 아래로 배치
- Windows에 최소화·최대화/복원·닫기 버튼을 추가하고, macOS는 Overlay 제목 표시줄에서 기본 신호등 버튼을 유지
- 빈 영역 창 드래그와 더블클릭 최대화를 지원하면서 탭 선택·닫기·드래그 순서 변경 동작을 유지
- 로그인 화면, 세션 만료 후 화면, 패키징된 백엔드의 시작 대기·시작 오류 화면에서도 창 조작을 지원
- UI 배율 변경과 macOS 전체 화면에 맞춰 제목 표시줄·네이티브 버튼 여백을 조정하고, 검색 입력이 Windows 창 버튼을 가리는 문제를 방지
- 영어/한국어 접근성 레이블과 네이티브 최대화/복원 상태 동기화를 추가하고, Chromium/WebKit 회귀 테스트를 추가

### English (1.1.0 → 1.2.0)

- Integrated workspace tabs and window controls into one full-width top bar in the Windows and macOS desktop apps; moved the sidebar below the tab bar.
- Added minimize, maximize/restore, and close buttons on Windows, and retained native traffic-light controls on macOS with an overlay title bar.
- Added window dragging from empty areas and double-click maximization while preserving tab selection, closing, and drag-to-reorder behavior.
- Kept window controls available on the login screen, after session expiry, and while the packaged backend starts or reports a startup error.
- Adjusted the title bar and native-button spacing for UI scale changes and macOS full screen; prevented the search input from covering Windows controls.
- Added English/Korean accessible labels, synchronized maximize/restore indicators with native window state, and added Chromium/WebKit regression coverage.

## 1.1.0 - 2026-10-03

### 한국어 (1.0.3 → 1.1.0)

- 탭 기반 문서 작업 공간과 상단 탭·작업 공간 키보드 단축키를 추가하고, 문서 로딩 중 탭 전환 및 패널·툴바 동작을 개선
- Easy English 읽기 모드를 추가하고, 원문 문장 대응·하이라이트 정합성을 개선하며 문장 비교 UI를 정리
- 하단 바에 문장 도구와 설정 새로고침을 추가하고, AI 질문 점 탐색·질문 팁·채팅 이동 및 읽은 문서 필터를 개선
- GPT-6.1 Sol 모델 옵션을 추가하고, CLI 모델 목록 및 Claude 인증 공유·호출 직렬화를 개선
- PDF 다중 열 읽기 순서·텍스트 위치 매핑·그림과 표 번호를 수정하고, 번역 누락 처리·오류 표시·재시도를 개선
- PDF 렌더링과 캐시 사용량을 제한하고, 스크롤 성능·읽기 위치·페이지 너비 맞춤·집중 모드 및 메모 복원을 개선
- 문서 삭제·변경 전 작업 종료, URL 가져오기 ID 예약, SQLite 스냅샷 백업 및 비동기 세션 복구로 데이터 정합성과 응답성을 개선
- 패키징된 PDF 파서 워커와 Docker 프론트엔드 빌드 입력을 수정하고, HTTPS 기사 프레임 격리·메모 일반 텍스트 처리·DOMPurify 보안을 강화
- 배포 전 테스트 검증을 적용하고, Tauri 릴리스 게시 및 읽기 화면 E2E 검증의 안정성을 개선

### English (1.0.3 → 1.1.0)

- Added a tab-based document workspace and keyboard shortcuts for top tabs and workspace actions; improved tab navigation during loading and panel/toolbar behavior.
- Added Easy English reading mode, improved sentence alignment and highlights, and simplified the sentence comparison UI.
- Added sentence tools and settings refresh to the bottom toolbar; improved assistant question dot navigation, question tips, chat navigation, and read-document filters.
- Added GPT-6.1 Sol model options and improved CLI model availability, shared Claude authentication, and serialized CLI calls.
- Fixed multi-column PDF reading order, source mapping, and complete figure/table numbers; improved translation omission handling, error reporting, and retries.
- Bounded PDF rendering and cache usage; improved scrolling performance, reading position, page width fitting, Focus mode, and memo restoration.
- Improved data consistency and responsiveness by stopping document workers before mutations, reserving URL import IDs, snapshotting SQLite backups, and restoring sessions asynchronously.
- Fixed packaged PDF parser workers and Docker frontend build inputs; strengthened HTTPS article frame isolation, plain-text memo editing, and DOMPurify security.
- Gated deployment on passing tests and improved Tauri release publishing and reader E2E validation reliability.

## 1.0.3 - 2026-09-20

- fix: 문장 집중 모드에서 호버 미리보기의 범위와 위치를 현재 문장에 맞게 제한하고, 키보드 탐색 및 페이지 스크롤 중에도 안정적으로 갱신되도록 개선
- fix: 집중 모드에서 이전 호버 미리보기가 남아 화면을 가리지 않도록 정리

## 1.0.1 - 2026-09-11

- fix: 데스크톱 재시작 시 PDF 파서 의존성 충돌과 백엔드 시작 무한 대기를 방지
- fix: 데스크톱 업데이트 실패 후에도 백엔드가 유지되고 시작 복구가 정상 동작하도록 개선

## 1.0.0 - 2026-09-10

- feat: 문서 분류 확인, 적응형 읽기 전 브리핑, 점진적 장별 요약을 추가해 긴 문서의 읽기 흐름을 개선 (#536, #539, #540, #542, #558)
- feat: 업로드 시 선택적 AI 분류, 문서 정보 메뉴, 인터페이스 배율, 추천 질문 토글과 최신 GPT-6 Astra·Gemini 3.8 Flash 모델 옵션을 추가 (#535, #541, #544, #546, #548, #552, #556)
- feat: 문장 집중 모드와 AI 답변의 메모 내보내기를 추가 (#563, #564)
- fix: PDF 텍스트·오버레이·번역 렌더링, 뷰어 아웃라인 및 메모 바로가기의 배율별 정합성을 개선 (#543, #550, #553, #554, #560)
- fix: 집중 모드의 배경 블러, 문장 격리, 번역 잘림, 텍스트 선명도·범위·키보드 탐색을 개선 (#566, #568, #570, #572-#579)
- fix: 릴리스 보안, Tauri 업데이트 설정 및 Cargo 패키지 버전 동기화를 강화 (#559, #561, #562)

## 2026-08-31

- feat: 네이티브 select를 커스텀 드롭다운으로 교체해 UI 일관성과 선택 상호작용을 개선 (#512)
- fix: 온보딩 언어 선택기를 헤더로 이동해 레이아웃을 정리 (#510)
- fix: 데스크톱 앱에서 Tauri 버전과 변경 이력을 표시하도록 개선 (#509)

## 2026-08-15

- fix: Windows 데스크톱 PDF 파서 설치 오류 코드 2를 해결하고 크로스플랫폼 frozen sidecar 설치 검증을 추가 (#451)

## 2026-08-14

- feat: 워크스페이스 논문 목록에 다양한 정렬 옵션을 추가 (#448)
- fix: 데스크톱 앱에서 PDF 파서 엔진 설치가 정상 동작하도록 복구 (#444)
- fix: 다중 참고문헌 인용 오버레이와 인용 검색 정확도를 개선 (#445, #447)
- fix: 페이지별 읽기 근거를 누적해 독서 분석 정확도를 개선 (#449)
- feat: Antigravity에 Gemini 3.7 Flash 모델을 추가 (#420)
- feat: 라이브러리에 최근 읽은 순 정렬, 컴팩트 카드 보기 및 필터 접기 상태 저장 기능을 추가 (#421, #424, #425)
- fix: 라이브러리 폴더·목록·컴팩트 카드의 스타일, 높이 및 표시 정보를 일관되게 개선 (#422, #427, #428, #430, #433, #440, #442)
- fix: PDF 파서 관리 인증, 문서 삭제 정합성, 세션 사용자명 처리, API 요청 크기 및 프론트엔드 CSP를 강화 (#423, #426, #429, #431, #435)
- fix: 라이브러리 탐색을 포함한 핵심 프론트엔드 E2E 흐름을 복구 (#434, #437)
- perf: 무거운 프론트엔드 워크스페이스 청크를 분리해 초기 번들 크기를 개선 (#439)
- refactor: 백엔드의 deprecated API를 제거하고 프론트엔드 온보딩 모듈을 분리 (#436, #441)
- ci: 백엔드 pytest 및 프론트엔드 E2E 테스트 게이트를 추가 (#432, #438)

## 2026-08-11

- feat: 노트·AI 채팅 Markdown 렌더링과 지식 그래프 구조화 논문 태그 추가 (#408, #416)
- feat: 라이브러리 항목의 열기·선택·이름 편집 상호작용 개선 (#412)
- fix: PDF 제목 추출·번역 초기화와 수동 편집 제목의 영속성 보장 (#409, #413, #414, #415, #417)
- fix: 노트 카드 색상, 대시보드 AI 인사이트 제목, Reading Score 유지 정합성 개선 (#406, #407, #410)
- fix: AI 채팅 미리보기 범위를 제한하고 카드 뷰 액션 버튼 노출 보장 (#411, #418)

## 2026-08-10

- ci: AppImage linuxdeploy 실패가 Linux deb·rpm 배포를 막지 않도록 번들 대상 분리 (#404)
- ci: Linux Tauri 릴리스에서 필수 시스템 패키지 설치가 건너뛰어지던 조건 수정 (#402)
- fix: PDF·AI 채팅 상호작용과 유휴 상태를 기준으로 읽기 시간 분류 정확도 개선 (#398)
- fix: 의미 있는 페이지 방문·상호작용을 기준으로 Reading Score, EMA, 타임라인 정합성 보정 (#400)
- fix: Windows에서 HTML5 드래그앤드롭이 동작하도록 Tauri 기본 드롭 핸들러 비활성화 (#399)

## 2026-08-09

- feat: 라이브러리에서 마우스 드래그로 여러 논문을 선택하고 Ctrl/Cmd 조합 선택을 지원 (#395)
- fix: 중첩 폴더 삭제 시 하위 폴더·논문을 함께 처리하고 폴더 탐색·선택·이동 데이터 정합성 개선 (#393, #394)
- feat: 번역 완료 후 페이지 인사이트 자동 생성 및 용도별 AI 모델 설정 추가 (#364)
- security: `python-multipart` 취약점 대응, 고비용 API 레이트리밋 및 관리자 전용 시스템 업데이트 적용 (#370, #384, #387)
- security: 상태 변경 CLI 설치 API를 POST로 제한하고 Gemini API 키·런타임 오류 노출 차단 (#386, #389)
- fix: 사용자명 변경 시 연관 데이터·폴더를 함께 마이그레이션하고 LLM 사용량을 성공한 호출에만 기록 (#378, #390)
- perf: 지식 그래프 레이아웃·카테고리 엣지·OpenAlex 검증 및 비교 세션 조회 성능 개선 (#374, #375, #376, #377)
- perf: 공유 페이지 데이터 TTL 캐시와 Reading History 증분 렌더링 적용 (#379, #380)
- fix: 토스트·모달·라이트 테마 접근성과 SPA 페이지 전환 stale render race 개선 (#371, #372, #373, #381)
- refactor: 문서 소유권 검사, CLI 설치 스트림 및 LLM 스트림 오류 처리를 공통화 (#383, #385, #388)
- test: 프론트엔드 단위 테스트 실행 스크립트와 CI 게이트 추가 (#382)

## 2026-08-07

- feat: 라이브러리 폴더 트리 관리 및 카드형 폴더 UI 추가 (#363, #365)
- fix: 라이브러리 폴더 생성·이름 변경·삭제·실행 취소·키보드 조작·탐색·드래그 UX 개선 (#366, #367, #368, #369)

## 2026-08-04

- fix: 대시보드 무한 로딩 해결 및 전체 읽은 페이지 수 계산 보정 (#336)
- fix: 대시보드와 Reading History 간 통계 계산 방식 일관성 통일 (#335)
- fix: 전체 및 최근 통계의 읽은 논문 수 일관성 확보 (#334)
- fix: Reading History 페이지 무한 로딩 문제 해결 (#333)
- fix: Reading History 타임라인 조회 실패 시 폴백 추가 (#332)
- fix: Reading History 상시 렌더링 보장 및 대시보드 카드 타이틀 '활동 요약'으로 변경 (#331)
- feat: Reading Analytics 시스템 구현 및 대시보드·History 카드 통합 (#328, #330)
- fix: 2분 이내 연속 타임라인 읽기 세션 인플레이스 갱신 및 병합 (#326)
- fix: 라이브러리 상세 사이드바 불투명도 및 호버 오버레이 투명도 개선 (#327)
- fix: 타임라인 활동 카드 및 좌측 원형 아이콘 수직 중앙 정렬 (#325)
- feat: Reading History 기간 필터 칩(7일 등) 추가 (#324)
- refactor: AI Chats 헤더 중복 타이틀 및 검색 상자 정리 (#323)
- fix: 라이브러리 헤더 서브타이틀 및 버튼 레이아웃 정렬 (#322)
- feat: EMA 기반 읽기 속도 추정 및 독서 활동 히트맵/누적 페이지 계산 고도화 (#313, #317, #321)
- refactor: AI 추천 논문 리스트 높이 확장 및 다시 받기 버튼 헤더 이동 (#318, #319)
- refactor: 대시보드 카드 행 높이 통일 및 빈 공간 제거 (#312, #314, #315, #316)
- feat: Research Graph 개념 히트맵 논문×개념 매트릭스 고도화 및 LLM 점수 적용 (#310, #311)
- fix: Research Graph 타임라인 탭 제거 및 오버레이 인식 범위 수정 (#306, #307, #308, #309)

## 2026-08-03

- feat: AI 추천 논문 개수 확대 및 다시 받기 버튼 추가 (#305)
- feat: 채팅 인용 이미지를 문서별 디렉터리에도 저장해 기기 간 동기화 지원 (#304)
- feat: AI 인사이트를 지도교수 관점 조언으로 개선 및 LLM 기반 전환 (#299, #303)
- fix: 대시보드 최근 읽은 논문 날짜 업데이트 반영 및 최근 질문 클릭 시 AI Chats 드로어 연동 (#301, #302)
- fix: AI Chats 드로어 인용 표시 및 배경 불투명도 수정 (#296, #300)
- fix: LLM 프로바이더 모델 선택 목록 최신 버전 업데이트 (#295)
- feat: AI Chats 우측 드로어 기능, 뷰어 없는 독립 대화 화면 및 추천 결과 캐싱 (#291, #292, #293, #294)
- feat: EasyPaper 사이드바 기반 Research Workspace 리디자인 (#289, #290)

## 2026-08-02

- refactor: 지식 그래프 대시보드 UI 카드형 리디자인 및 개념 히트맵 grid 반응형 개선 (#286, #287, #288)
- feat: 지식 그래프 타임라인 카드 클릭 시 해당 논문 대화 세션으로 이동 (#284, #285)
- fix: 수식 크롭 오버레이 정확도 개선 및 인접 문단/제목 오버레이 흡수 방지 (#278, #279, #280, #281, #282, #283)

## 2026-08-01

- feat: 개인화된 지식 그래프(Research Graph) 3차/4차 구현 및 노드 상세 패널 기능 추가 (#274, #275, #276, #277)

## 2026-07-31

- feat: 개인화된 지식 그래프(Research Graph) 1차/2차 구현 추가 (#272, #273)
- fix: AI 추천 질문 칩 LaTeX 수식 렌더링 미적용 수정 (#271)
- fix: 메모 커넥터 점선이 드래그 선택 범위 시작점에서 그려지도록 수정 (#270)
- fix: 문장 드래그 선택 후 메모 생성 시 선택 범위만 하이라이트되도록 수정 (#269)
- fix: 논문 제목 추출 시 저자명/섹션 헤더 섞임 수정 (#268)
- chore: 데스크톱 앱 버전을 0.1.14로 올리고 CHANGELOG.md에 #259~#266 변경 이력 반영 (#267)
- fix: 목차 아이콘에 빠진 stroke-linecap round로 중앙 정렬 어긋남 수정 (#266)
- fix: 툴바 버튼 마진 통일 및 아이콘 중앙 정렬 (모든 위치) (#265)
- fix: 세로 툴바 버튼 가운데 정렬, 페이지 카운터 크기, 줌 버튼 순서 수정 (#264)

## 2026-07-30

- fix: 좌/우 세로 툴바를 컴팩트한 flat 아이콘 스타일로 재정리 (#263)
- fix: 좌/우 세로 툴바 버튼 모양/찌그러짐 수정 (진짜 원인 발견) (#262)
- fix: 좌/우 세로 툴바에서 페이지 표시 박스가 줌 컨트롤과 겹치던 문제 수정 (#261)
- fix: 좌/우/하단 툴바 위치에서 floating 스크롤 버튼·케밥 메뉴 겹침 수정 (#260)
- fix: 툴바 자동 숨김 위치별 방향 및 doc-title-edit-btn 노출 버그 수정 (#259)
- fix: 툴바 위치(하단/왼쪽/오른쪽) 설정 시 케밥 메뉴·목차 사이드바 렌더링 버그 수정 (#257)
- fix: 읽기 전 브리핑 모달 flicker/버튼 정렬/LaTeX·MD 렌더링/약어 표기 수정 (#256)
- fix: CLI provider(claude_code/codex/antigravity)가 문서별 격리 폴더를 cwd로 쓰도록 수정 (#255)
- fix: 설정 저장 버튼 삭제 및 자동 저장으로 변경 (#254)

## 2026-07-29

- fix: codex/ollama provider에서도 캡처 이미지가 실제로 전달되도록 수정 (#253)
- fix: antigravity(agy) provider에서 캡처 이미지가 실제로 전달되지 않던 문제 수정 (#252)
- fix: AI 어시스턴트 캡처 이미지가 실제로 LLM에 전달되지 않던 문제 수정 (#251)
- fix: 개요 탭 콘텐츠가 길어지면 브리핑 탭 바가 짓눌려 안 보이던 문제 수정 (#250)
- fix: 브리핑 첫 노출 시 탭 바/개요 패널이 안 보이던 문제 - 리페인트 범위 확대 (#249)
- fix: 읽기 전 브리핑 모달 첫 노출 시 탭 바가 안 보이던 문제 수정 (#248)
- hotfix: antigravity 브리핑 생성에서 --effort 강제 제거 + 실패 재시도 쿨다운 (#247)
- fix: 브리핑 LLM 생성 실패 시 빈 결과가 캐시에 영구 저장되던 문제 수정 (#246)
- fix: 그림/표/수식 참조 미리보기 툴팁의 빈 여백 제거 (#245)
- fix: 오버레이 드래그 리사이즈는 자유 형태로 되돌리고 면적 전파만 유지 (#244)
- fix: 오버레이 리사이즈 시 면적 증가율을 다른 오버레이에도 전파 (#243)
- fix: fig/table/equation 오버레이 리사이즈 시 이미지 비율 유지 (#242)

## 2026-07-28

- fix: 툴바 자동 숨김 시 뷰어/어시스턴트 패널 상단 여백 남는 문제 수정 (#240)
- fix: 추천 질문 새로고침 캐싱 및 채팅 버블 radius 축소 (#239)
- fix: 일반 설정의 마지막 체크박스를 토글 스위치로 통일 (#238)
- fix: 케밥 메뉴 번역 모델 라벨 세로 배치 버그 수정 (#237)
- fix: 어시스턴트 패널-floating 스크롤 버튼 겹침 수정 (#236)
- feat: 번역 시 vision 지원 provider에 페이지 이미지 첨부해 수식 정확도 개선 (#235)
- feat: 일반 설정 메뉴 checkbox를 toggle switch로 변경 (#234)
- feat: 툴바 위치 설정 기능 추가 (위/아래/왼쪽/오른쪽) (#233)
- feat: 우측 하단 floating 스크롤 버튼 추가 (#232)
- feat: 툴바 추가 메뉴(케밥)로 번역/메모/테마 관련 항목 재구성 (#231)
- feat: 스크롤 방향에 따른 상단 툴바 자동 숨김/표시 (#230)
- feat: 번역 모드 설정 추가 (자동/번역창 펼칠 때/스크롤 시) (#229)
- feat: AI 어시스턴트 답변에 추천 후속 질문 3개 표시 (#228)
- fix: 참조 미리보기 툴팁 리사이즈 시 이미지 비율 유지 (#227)
- feat: 읽기 전 브리핑에 다시 생성하기 기능 추가 (#226)
- fix: 메모 색상 하이라이트 미동기화 및 접기 UI 빈 공간 버그 수정 (#225)
- fix: 브리핑 생성이 리버스 프록시 타임아웃에 걸려 실패하는 문제 수정 (#224)
- feat: 읽기 전 브리핑에 연구 계보/파인만 설명/실험 흐름/용어집 추가 (#223)
- fix: 참고문헌 목록의 저자-연도 스타일이 2단 레이아웃에서 통째로 뭉쳐 파싱되던 문제 수정 (#222)
- feat: Figure/Table/Equation 참조 감지 로직을 다양한 표기 스타일로 확장 (#221)
- feat: 인용(Citation) 오버레이 감지 로직을 다양한 스타일로 확장 (#220)

## 2026-07-27

- feat: 연관 논문 그래프를 참고문헌 매칭 대신 LLM 추천 + 실존 검증 방식으로 개선 (#217)
- design: 읽기 전 브리핑 모달을 이모지 대신 아이콘 배지 기반으로 재디자인 (#216)
- fix: 참고문헌 링크 조회를 Semantic Scholar에서 OpenAlex로 교체 (#215)
- perf: 라이브러리 목록/문서 열기 성능 개선 (N+1 쿼리, 미캐싱 이미지 추출, 프론트 중복 요청 제거) (#214)
- feat: 논문을 처음 열 때 뜨는 "읽기 전 브리핑" 기능 추가 (#213)
- fix: Claude Code CLI 세션 격리 시 인증 실패 및 stderr 유실 버그 수정 (#212)
- feat: 캡처 즉시 인용 및 참조 미리보기 툴팁 리사이즈 기능 추가 (#211)
- perf: 서버 시작 시 미완료 잡이 있는 문서만 세션으로 즉시 복원하도록 변경 및 PDF 텍스트 추출 결과 디스크 캐싱 추가 (#210)
- feat: 감지된 그림/표 오버레이 박스를 드래그로 크기 조절할 수 있는 기능 추가 (#209)
- fix: 표 캡션 방향 오판단으로 인접한 두 표가 하나로 병합되는 회귀 버그 수정 (#208)
- fix: 표 캡션이 표 아래에 있는 논문에서 오버레이 감지 실패하는 문제 수정 (#207)
- fix: macOS 데스크탑 앱 업데이트 설치 시 모듈 임포트 실패 오류 수정 (#205)

## 2026-07-26

- fix: 지울 대상 없는 선택엔 지우기 버튼 숨기고 삭제 후 Ctrl+Z 복원 기능 추가 (#202)
- fix: 어노테이션 호버 툴팁의 삭제 범위 및 메모 삭제 불가 버그 수정 (#201)
- fix: segmentPdfElements 내부의 메모 렌더링 호출이 폴백 세그멘테이션 위치 튐을 막지 못하던 문제 수정 (#200)
- fix: 번역 로딩 중 메모 위치가 잠깐 어긋나던 버그 수정 및 메모 색상별 하이라이트 적용 (#199)
- fix: 텍스트 레이어 재세그멘테이션 시 메모 하이라이트가 복구되지 않던 죽은 코드 제거 (#198)
- fix: 번역 완료 시 메모 하이라이트가 사라지던 버그 수정 및 주석 리스트 펼쳐보기 추가 (#197)
- feat: 라이브러리에 메모/하이라이트/언더라인 조회 기능 추가 (#196)
- feat: 논문 뷰어에 메모 접기/숨기기/전체 숨기기 기능 추가 (#195)
- fix: 채팅 세션 탭 이름 정리 및 논문 열람 성능 개선 (#194)
- feat: 라이브러리에 AI 어시스턴트/논문 비교 채팅 세션 조회 기능 추가 (#193)

## 2026-07-25

- feat: 데스크톱 앱 업데이트 확인 주기 설정 추가 및 macOS/Windows 실행 방법 문서화 (#191)
- fix: 논문 비교 선택 모드에서 열기 버튼 클릭 시 선택 대신 뷰어로 이동하던 문제 수정 (#190)
- fix: 비교 채팅에서 라이브러리/뷰어/로그인 화면으로 돌아갈 때 compare 화면이 겹쳐 남는 문제 수정 (#189)
- feat: 데스크톱 앱 업데이트 발견 시 팝업 알림 및 주기적 재확인 추가 (#187)
- fix: 2단 레이아웃 논문에서 참고문헌 목록의 대부분 항목이 파싱되지 않던 문제 수정 (#185)
- feat: 레퍼런스 오버레이가 다양한 본문 인용 표기와 참고문헌 목록 항목 자체를 감지하도록 개선 (#182)
- fix: 라이브러리 화면에서 번역 진행률 프로그레스 바가 갱신되지 않던 문제 수정 (#181)

## 2026-07-24

- fix: kill_backend_sidecar 커맨드에 ACL 권한이 없어 업데이트 설치 시 sidecar 종료가 조용히 실패하던 문제 수정 (#179)
- fix: 세로로 붙은 표들이 서로의 캡션에 잘못 매칭되어 오버레이가 과도하게 크롭되던 문제 수정 (#178)
- fix: 촘촘히 이어진 여러 표가 하나의 오버레이로 합쳐지는 문제 수정 (#176)
- fix: 자동 업데이트 설치 시 Windows에서 sidecar DLL 잠금으로 실패하던 문제 수정 (#174)
- fix: 앱 버전의 -beta.N prerelease 접미사가 Windows MSI 빌드를 깨뜨리던 문제 수정 (#173)
- fix: 데스크톱 앱 버전을 0.1.1-beta.1로 올려 업데이터가 새 버전을 감지하도록 수정 (#172)
- fix: Figure/Table/Equation 참조 번호가 로마 숫자인 경우 오버레이 매칭 실패 수정 (#171)
- fix: Windows에서 cmd /c 래핑이 agy.exe 프롬프트의 개행 이후를 잘라먹던 문제 수정 (#170)
- fix: Tauri 업데이터 ACL 누락 및 업데이트 버튼 줄바꿈 깨짐 수정 (#169)
- fix: Windows에서 Antigravity 설치 성공을 오탐 실패로 표시하던 문제 수정 (#168)
- fix: start.bat의 PowerShell 정규식 큰따옴표 이스케이프로 cmd.exe 실행 실패 수정 (#167)
- fix: 데스크톱 앱 아이콘을 웹과 동일한 style1 디자인으로 재생성 (#166)
- docs: README에 데스크톱 앱 다운로드/설치 가이드 및 실제 스크린샷 반영 (#165)
- fix: Claude Code/Antigravity CLI 번역 세션에 도구 사용 제한 적용 (#163)
- fix: 업로드 파일 크기 제한을 스트리밍 방식으로 검사 (#162)
- feat: 오버레이 캡션에 원문 볼드 서식 유지 (#161)
- fix: 캐시/잡 상태 파일을 원자적으로 쓰도록 변경 (#160)
- fix: SKIP_LOGIN 경고 문구에 강력한 관리 기능 노출 명시 (#158)
- fix: 번역 진행 상황 폴링이 겹쳐 실행되는 문제 수정 (#157)
- fix: 세션/문서 기반 엔드포인트에 소유자 검증 일관되게 적용 (#156)
- fix: 평문 비밀번호 비교를 타이밍 세이프하게 수정 (#155)
- fix: 로그인에 무차별 대입(brute-force) 방어 추가 (#154)
- fix: AI 채팅/메모/체인지로그 렌더링에서 마크다운 출력 미살균으로 인한 XSS 방지 (#153)
- fix: PDF 원문 드래그 선택 중 reference/fig/table/eq 오버레이 노출 방지 (#152)
- fix: 번역 시 그림 내부 텍스트가 본문에 섞여 들어가는 문제 수정 (#149)
- fix: 릴리스 CI 파이프라인 개선 - 자동 게시, macOS Intel 빌드, 커밋 기반 노트 (#148)
- feat: Tauri 데스크탑 앱에 실제 업데이트 설치 플로우 구현 (#147)
- feat: 정보 탭에 GitHub 저장소 카드 추가 (#146)
- feat: 어시스턴트 모델을 번역 모델과 동일하게 사용하는 체크박스 추가 (#145)
- feat: 설정 모달에 정보 탭 추가 및 시스템 업데이트 섹션 이동 (#144)
- feat: main 브랜치 자동 배포 GitHub Actions 워크플로우 추가 (#142)
- fix: 상하로 쌓인 서브패널 그림의 호버 오버레이 잘림 수정 (#141)
- fix: 서브플롯 여러 개로 나뉜 그림의 호버 오버레이가 절반만 보이던 문제 수정 (#140)
- fix: PDF 내보내기에서 markdown 볼드/LaTeX 수식 렌더링 수정 (#139)

## 2026-07-23

- fix: 세션 유지형 번역 프롬프트에서 표 제외 규칙 드리프트 수정 (#138)
- fix: PDF 내보내기에서 긴 번역을 축소해 한 페이지에 강제로 맞춤 (#137)
- feat: 번역 포함 PDF 내보내기를 뷰어처럼 원문·번역 페이지 페어링 (#136)
- feat: Figure/Table/수식 참조 클릭 시 해당 페이지로 이동 (#135)
- feat: 인용/Figure/Table/수식 오버레이 끄기 설정 추가 (#134)
- fix: 수식/벡터 다이어그램 그림 오버레이 정확도 개선 (#133)
- feat: Figure/Table/수식 참조 호버 미리보기 개선 (#132)
- feat: Figure/Table 참조 호버 미리보기 추가 (#131)
- fix: 로그인 생략 설정 섹션 여백 통일 (#130)
- feat: 로그인 상태 유지 및 로그인 생략 기능 추가 (#129)
- feat: 전체 앱 아이콘을 새 디자인(style1)으로 교체 (#128)
- feat: Tauri 데스크탑 앱화 (Windows/macOS/Linux) (#127)
- ci: Tauri 릴리스 워크플로우를 main에 추가 (#126)
- feat: 온보딩 Ollama 모델 다운로드 추천 목록에 Gemma 등 최신 모델 추가 (#124)
- fix: Windows에서 콘솔 코드페이지 인코딩 문제로 백엔드 기동 실패 수정 (#125)
- ci: Tauri 데스크탑 스파이크 워크플로우를 main에 추가 (#123)
- fix: macOS 뷰어 번역 진행 스피너가 타원형으로 찌그러지는 문제 수정 (#122)
- fix: 온보딩 번역 엔진 선택 후 뷰어에 ollama로 표시되는 문제 수정 (#121)
- fix: macOS CLI 미탐지 및 npm 전역 설치 EACCES 문제 해결 (#120)
- fix: 드롭캡/줄내 이어붙음으로 References 헤더를 못 찾던 문제 수정 (#119)
- feat: 본문 인용 오버레이에 (Author, Year) 스타일 지원 추가 (#118)
- fix: Windows에서 Antigravity CLI 설치 스크립트 실패 문제 수정 (#117)

## 2026-07-22

- fix: KaTeX 인용 텍스트 중복/줄바꿈 및 인용 이미지 새로고침 소실 수정 (#116)
- feat: refresh app icon, remove bloated fake-SVG favicon, harden static file serving (#115)
- feat: add app favicon and icon set (#114)
- docs: refresh README with badges, table of contents, and lighter screenshots (#113)
- feat: add CHANGELOG.md and full-history changelog popup (#112)
- fix: system update restart failure and stale frontend build after update (#111)
- feat: add hover tooltip and Google Scholar fallback for citation references (#110)
- refactor: unify changelog UI across settings and update popups (#109)
- feat: separate update check/run buttons and show changelog in settings (#108)
- feat: support CLI-based AI engines in Docker via host credential mounts (#107)
- feat: add Docker containerization support (#106)
- feat: add Gemini 3.6 Flash model to Antigravity provider list (#105)
- feat: add cross-document comparison chat (#104)
- fix: restore flex layout on library filter row after inline style reset (#103)
- fix: prevent library view toggle from overlapping category tags (#102)
- feat: add clickable reference links for numbered citations (#101)
- feat: 번역/하이라이트/밑줄/메모 포함 PDF 내보내기 추가 (#100)
- feat: 라이브러리 전체 검색 기능 추가 (#99)

## 2026-07-21

- feat: 데이터 백업/복원 스크립트 추가 (#98)
- feat: 구조화된 로깅 도입 (콘솔+로테이팅 파일 핸들러, llm_client.py 우선 전환) (#97)
- test: 프론트엔드 Playwright E2E 테스트 스위트 신규 추가 (#96)
- test: 백엔드 pytest 테스트 스위트 신규 추가 (#95)
- feat: 버전 표시에 커밋 날짜 추가 (#94)
- feat: 자동 업데이트 확인 주기 설정 + 변경 로그 팝업 + 업데이트 완료 안내 추가 (#93)
- fix: 업데이트 후 서버 재시작이 Linux+systemd 전용이던 문제 수정 (크로스플랫폼) (#92)
- feat: AI 채팅 답변에서도 텍스트 선택 인용(Ask AI) 기능 추가 (#91)
- fix: 기본 관리자 비밀번호 사용 중이면 서버 시작 시 경고 출력 (#90)
- fix: 설치 SSE 스트림 클라이언트 연결 끊김 시 좀비 프로세스 방지 (#89)
- fix: 번역 job 재시작 시 _running_tasks 추적 경쟁 조건 수정 (#88)
- fix: CLI 채팅 사용량 이중 카운트 수정 (#87)
- fix: CLI stderr 미드레인으로 인한 파이프 버퍼 데드락 가능성 수정 (#86)
- fix: 아이디 변경 시 논문 라이브러리가 사라지던 문제 수정 (#85)
- fix: 문서 영구삭제 시 업로드 원본/캐시 파일이 남던 문제 수정 (#84)
- fix: 문서 전환 시 PDF 렌더링 경쟁 조건으로 이전 문서가 섞여 보이던 문제 수정 (#83)
- fix: 문서 전환 시 채팅 스트림 미취소로 인한 경쟁 조건 수정 (#82)
- fix: CLI 서브프로세스 타임아웃 부재로 인한 세션 락 영구 고착 문제 수정 (#81)
- fix: CLI 실행 실패가 조용히 삼켜져 빈 번역/오분류가 캐시되던 문제 수정 (#80)
- fix: 라이브러리 엔드포인트 문서 소유자 확인 누락(IDOR) 수정 (#79)
- fix: 모든 설치본이 공유하는 고정 SECRET_KEY 기본값으로 인한 세션 위조 취약점 수정 (#78)
- fix: PROJECT_ROOT 하드코딩으로 인한 CLI 서브프로세스 [Errno 2] 실행 오류 수정 (#77)
- fix: CLI 서브프로세스 HOME 환경변수 하드코딩으로 인한 macOS [Errno 45] 오류 수정 (#76)
- feat: 온보딩 엔진 선택을 2단계 마법사(프로바이더→모델)로 개선 (#75)
- fix: CLI 경로 자동 탐지 개선 및 온보딩 다음 단계 안내 추가 (#74)
- fix: Windows에서 claude/codex/agy CLI [WinError 2] 실행 실패 수정 (#73)
- fix: 온보딩 설치 완료 표시, Ollama 감지, 모델 선택기 사용가능 칩 (#72)
- feat: 온보딩에 Antigravity CLI 자동 설치 추가 (#71)
- fix: setup.bat이 Miniforge/Anaconda 파이썬을 자동으로 탐색해 사용 (#70)
- refactor: bat/sh 스크립트를 scripts/ 상위 디렉터리로 통합 (#69)
- refactor: 배치/셸 스크립트를 bat/, sh/ 디렉터리로 분리 (#68)
- feat: 첫 실행 AI 엔진 자동 감지/설치 온보딩 모달 추가 (#67)
- fix: setup.bat의 Windows Store python 별칭 스텁 오인 문제 수정 (#66)
- fix: 배치 파일 더블클릭 시 창이 바로 닫히던 문제 수정 (#65)
- feat: Windows용 배치 스크립트 추가, 셸 스크립트 원상 복구 (#64)
- fix: Windows에서 셸 스크립트 CRLF 실행 오류 수정 (#63)
- refactor: Windows 지원을 Git Bash 호환 방식으로 통일 (#62)

## 2026-07-19

- fix: 라이트 테마 토스트 가독성 및 로그인 화면 곡률 통일 (#61)
- refactor: 전체 디자인 미니멀 리디자인 및 라이브러리 카드 개선 (#60)
- feat: 테마 색상 컬러 피커 추가 및 기본 강조색/버튼 이펙트 변경 (#59)
- refactor: 탭/태그/버튼 색상을 차분한 톤으로 변경 (#58)
- refactor: 라이브러리 탭/버튼 및 로그인 화면 디자인 통일 (#57)

## 2026-07-18

- refactor: 라이브러리 카드/리스트/미리보기 팝업 디자인을 하나의 언어로 통일 (#56)
- fix: 뷰어 진입 시 history 변수명 충돌로 열기 버튼이 응답 없이 실패하던 심각한 버그 수정 (#55)
- perf: 뷰어 진입 시 순차 실행되던 무관한 비동기 작업들을 병렬화 (#54)
- fix: 미리보기 이미지가 잘려서 크게 보이던 문제와 뷰어 진입이 느려지던 문제 수정 (#53)
- feat: 논문 카드 확장 미리보기(제목+abstract 캡쳐) 및 뷰어로의 부드러운 진입 추가 (#52)
- feat: 라이브러리 카드 디자인을 파스텔 투톤 스타일로 재설계하고 리스트 보기 추가 (#51)
- refactor: 라이브러리 카드를 그라디언트/글로우 대신 색인 카드 스타일로 재설계 (#50)
- refactor: 라이브러리 카드에 카테고리 색 아이덴티티와 모던한 마이크로 인터랙션 추가 (#49)
- refactor: 라이브러리 논문 카드 시각 디자인 리파인 (#48)
- feat: 설정 화면에서 Ollama 미설치 시 원클릭 설치 기능 추가 (#47)
- fix: 번역문 볼드 구간으로 문장이 쪼개질 때 호버/클릭 하이라이트가 일부만 표시되는 문제 수정 (#46)
- feat: Codex CLI 기반 번역/채팅/인사이트 스트리밍 provider 추가 (#45)
- fix: 키워드 클릭 하이라이트가 스크롤 중 사라지고 두 번 클릭해야 보이는 문제 수정 (#44)
- fix: 키워드 클릭 하이라이트 실패 시 무반응 대신 오류를 표시하도록 수정 (#43)
- fix: 줌 변경 후 키워드 클릭 하이라이트가 동작하지 않는 문제 수정 (#42)

## 2026-07-17

- fix: 학술/요약 스타일 번역에 번역투 방지 지침 추가 (#41)
- fix: don't literally translate field-conventional technical terms (#40)

## 2026-07-16

- fix: remove "(GRE 수준 단어)" style labels from keyword definitions (#39)
- fix: locate keyword terms in PDF using fuzzy text matching (#38)
- feat: click a keyword term to locate and highlight it in the PDF (#37)
- fix: exclude basic ML terms from keywords tab and restyle insight tabs (#36)
- feat: add keywords/vocabulary and summary tabs to translation panel (#35)
- fix: make pinch/wheel zoom feel smooth during the gesture (#34)
- feat: support pinch-to-zoom in viewer (trackpad + touchscreen) (#33)
- feat: auto-save and restore last reading position in viewer (#32)
- feat: add viewer setting to disable hover-triggered selection tooltip (#31)
- feat: preserve bold and paragraph indentation from PDF into translation (#30)
- fix: recover sentence alignment when LLM drops/merges [S{n}] tags (#29)
- refactor: replace decorative emoji with simple inline SVG icons (#28)

## 2026-07-15

- fix: resolve race conditions in assistant conversation mapping (#27)
- feat: implement document soft-delete, restore, and trash bin control (#26)
- feat: design and position new paper upload button as floating action button (#25)
- fix: resolve AI assistant session persistence and history redundancy (#24)
- fix: 수식 복사 시 LaTeX 문법으로 복사되도록 수정 (번역본 + PDF 원문 패널) (#23)

## 2026-07-13

- fix: correct reading order for two-column PDF pages (#22)
- fix: reuse a single Claude Code CLI session per document (#21)
- Fix/chat session split (#20)
- Feature/sentence matching rebuild (#19)

## 2026-07-11

- Feature/unify cli sessions (#18)

## 2026-07-07

- Feat/claude streaming (#17)

## 2026-07-06

- Feat/library history (#16)

## 2026-07-03

- Fix/ai assistant (#15)
- Ux refinement (#14)

## 2026-07-02

- Ux refinement (#13)

## 2026-06-30

- Fix/math latex rendering (#12)
- Feat/sentence matching fix (#11)
- build: force add updated dist/index.html to align with new build assets (#10)

## 2026-06-25

- Feat/figure ask (#9)
- Feat/sentence matching (#8)
- fix: translation suffix mismatch fallback logic to prevent translatio… (#7)
- fix: retrieve real-time quota usage from Antigravity cloud server (#6)
- Feat/advanced settings (#5)
- Feat/advanced settings (#4)
- fix: 뷰어 뒤로가기 알림 팝업 제거 및 번역체 경어체(~합니다)로 통일 (#3)

## 2026-06-24

- feat: 서비스 포트, 호스트, agy CLI 절대 경로 매개변수화 및 .env 설정 추가 (#2)
- fix: 라이트 테마 UI 색상 및 가독성 개선 (#1)
