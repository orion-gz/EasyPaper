<div align="center">

![EasyPaper](https://shieldcn.dev/header/surface.svg?title=EasyPaper&subtitle=Workspace+for+documents+with+AI&mode=dark)

[![badge](https://shieldcn.dev/badge/README-English.svg?theme=blue)](./README.en.md)

[![Stars](https://shieldcn.dev/github/stars/orion-gz/EasyPaper.svg)](https://github.com/orion-gz/EasyPaper/stargazers)
[![badge](https://shieldcn.dev/github/orion-gz/EasyPaper/release.svg)](https://github.com/orion-gz/EasyPaper/releases) [![badge](https://shieldcn.dev/badge/Website-Download-1a1a1d.svg?logo=githubpages&logoColor=fff)](https://orion-gz.github.io/EasyPaper/) [![badge](https://shieldcn.dev/github/orion-gz/EasyPaper/ci.svg)](https://github.com/orion-gz/EasyPaper/actions)
[![Last Commit](https://shieldcn.dev/github/last-commit/orion-gz/EasyPaper.svg)](https://github.com/orion-gz/EasyPaper/commits/main)

![Runs on MacOS](https://shieldcn.dev/badge/Runs%20on-MacOS-000000.svg?mode=light&logo=apple&logoColor=fff) ![Runs on Windows](https://shieldcn.dev/badge/Runs%20on-Windows-0078D4.svg?logo=windows&logoColor=fff) ![Runs on Linux](https://shieldcn.dev/badge/Runs%20on-Linux-FCC624.svg?logo=linux&logoColor=000)

</div>

EasyPaper는 PDF를 AI로 번역하고, 읽고, 주석을 남기고, 문서 내용을 바탕으로 대화할 수 있는 웹·데스크톱 워크스페이스입니다. 로컬 Ollama, Gemini, Claude, OpenAI와 Antigravity·Claude Code·Codex CLI를 지원합니다.

<p align="center">
  <img src="./image/main.png" alt="EasyPaper 작업 공간" width="100%">
</p>

## 두 가지 읽기 모드

| 모드 | 대상 | 주요 기능 |
|---|---|---|
| 연구 모드 | 논문, 서베이, 학위 논문, 프리프린트, 학술 보고서 | 논문 구조·방법론·근거·인용 분석, 읽기 전 브리핑, 관련 연구 평가, 연구 그래프, 논문 비교, 글쓰기 보조 |
| 일반 문서 모드 | 기술 문서, 서적, 기사, 보고서, 매뉴얼, 정책 문서, 발표 자료 등 | 문서 유형별 번역, 요약, 어휘, 문서 중심 질의응답, 전문 검색, 문서 개요 |

기기의 PDF를 올리거나, **웹에서 가져오기**에 PDF 링크나 웹 문서(아티클) 주소를 붙여 넣어 문서를 추가할 수 있습니다. 일반 문서 모드에서는 문서 목적과 유형에 맞는 기능을 활용할 수 있습니다.

## Lab Mode

웹과 원격 연결 데스크톱에서 공유 EasyPaper 서버의 계정·문서·AI 서비스를 사용할 수 있습니다. 관리자는 멤버 계정과 공유 모델을 관리하고, SSH를 통해 추론 서버에 연결할 수 있습니다. 설정 → 랩 모드에서 만든 설치 프롬프트를 CLI 에이전트에 전달해 서버를 설치할 수도 있습니다. [랩 모드 설정 가이드](./docs/lab-mode.ko.md) · [SSH 및 추론 서버 연결 가이드](./docs/ssh-connections.ko.md)

## 원격 서버 연결 및 동기화

데스크톱 앱에서 로컬 사용과 원격 EasyPaper 서버 연결을 전환할 수 있습니다. 라이브러리를 양방향으로 동기화하고, 로컬에 캐시한 원격 문서를 오프라인에서 열 수 있습니다. [데스크톱 원격 서버 연결 가이드](./docs/desktop-remote-server.md)

## 주요 기능

### 읽기와 번역

- 원문과 AI 번역문을 나란히 보는 문장 단위 정렬 뷰어. 번역이 필요 없는 문서는 원문만 읽기로 표시
- 연구 PDF의 인용·그림·표·수식 미리보기 오버레이와 AI 설명, 미리보기와 PDF 선택 영역 고정. 수식은 클릭하면 바로 설명
- 원하는 번역어를 직접 정하는 내 용어집
- 하이라이트, 주석, Markdown 메모, 주석 포함 PDF 내보내기
- 백그라운드 문서 분석과 스캔 PDF 글자 인식(OCR), 접을 수 있는 목차, 이전 읽기 위치 복귀, 집중 읽기

### AI에게 질문하기

- 어느 화면에서든 `Ctrl/Cmd+J`로 여는 AI 패널. 답변의 인용을 누르면 근거 문장으로 이동
- 구조도, 수식 그래프, 비교표, 퀴즈를 답변 안에 그리는 대화형 위젯. 입력창에 `/a2ui`를 입력해 직접 요청 가능
- 문서 본문과 번역문까지 찾는 통합 검색과 명령 팔레트(`Ctrl/Cmd+K`), 라이브러리 전체에 질문하고 근거 페이지로 이동
- 지난 대화를 모아 보고 고정·잠금·삭제하는 AI 대화 페이지

### 연구와 글쓰기 (연구 모드)

- 논문의 기존 한계, 핵심 아이디어, 구조, 결과를 그림 한 장으로 보여 주는 읽기 전 브리핑
- 참고문헌 중 관련이 깊은 10편을 인용 이유와 함께 골라 주는 [관련 연구 평가](./docs/features/reference-analysis.md)
- 내 문장의 근거를 라이브러리에서 찾고, 초안의 인용을 검증하고, 문장마다 근거가 연결된 관련 연구 초안을 쓰는 글쓰기 보조
- 논문 사이의 관계를 보는 연구 그래프와 화이트보드, 논문의 핵심 코드를 찾거나 구현하는 Paper2Code

### 라이브러리와 연동

- DOI, arXiv, BibTeX, CSL-JSON으로 논문 가져오기
- BibTeX·`\cite{}` 복사, `.bib`·RIS·CSL-JSON 내보내기, Obsidian 노트 내보내기
- Zotero와 컬렉션·서지 정보·태그·노트 양방향 동기화
- 내 태그와 문서 노트, 읽기 기록과 분석, 논문 추천, 작업 센터에서 문서 처리 진행 확인 및 재시도
- 문서·번역·채팅·주석·읽기 기록의 ZIP 백업 및 가져오기

화면 언어는 한국어, 영어, 일본어, 중국어(간체)를 지원합니다.

## 빠른 시작

### 데스크톱 앱

[다운로드 페이지](https://orion-gz.github.io/EasyPaper/)나 [최신 릴리스](https://github.com/orion-gz/EasyPaper/releases/latest)에서 설치 파일을 받을 수 있습니다. Tauri 기반 앱에는 백엔드 사이드카가 포함되어 있어 Python과 Node.js 추가 설치가 필요하지 않습니다.

| OS | 설치 파일 |
|---|---|
| Windows | `.msi` 또는 `.exe` |
| macOS (Apple Silicon) | `_aarch64.dmg` |
| Linux | `.AppImage`, `.deb`, 또는 `.rpm` |

첫 실행 시 온보딩에서 AI Provider 를 선택하고 설정합니다. 서명되지 않은 데스크톱 빌드는 운영체제 보안 경고를 표시할 수 있습니다.

> [!IMPORTANT]
> **주의사항**
> macOS: 앱이 완전히 서명되지 않은 상태라 최신 macOS(Ventura 이후)에서는
> 우클릭 → 열기로 우회되지 않고 "앱이 손상되었기 때문에 열 수 없습니다" 라는
> 오해의 소지가 있는 메시지가 뜹니다. 실제로 파일이 손상된 게 아니라 다운로드
> 시 붙는 quarantine 속성 때문이니, 터미널에서 아래 명령으로 지운 뒤 다시
> 실행하세요.
> ```bash
> xattr -cr /Applications/EasyPaper.app
> ```
> Windows: "Windows의 PC 보호" 화면에서 추가 정보 → 실행을 선택하면
> 정상적으로 설치됩니다.

### 소스로 실행하기

Python 3.8+, Node.js 20.19+ 또는 22.12+, npm이 필요합니다. Ollama는 선택 사항입니다.
아래 스크립트를 통해 쉽게 실행할 수 있습니다.

```bash
git clone https://github.com/orion-gz/EasyPaper.git
cd EasyPaper
./scripts/sh/setup.sh
./scripts/sh/start.sh
```

Windows에서는 `scripts\bat\setup.bat`을 실행한 뒤 `scripts\bat\start.bat`을 실행하세요. 서버가 시작되면 `http://localhost:8000`에서 사용할 수 있습니다.

## Docker

```bash
git clone https://github.com/orion-gz/EasyPaper.git
cd EasyPaper
docker compose up -d --build
```

서버는 `http://localhost:8000`에서 실행됩니다. 데이터는 `/data` 볼륨에 보존되며, 중지는 `docker compose down`으로 할 수 있습니다.

## 초기 계정

| 항목 | 값 |
|---|---|
| 아이디 | `admin` |
| 비밀번호 | `admin` |

웹(서버) 설치에서는 처음 로그인하면 비밀번호를 바꾸기 전까지 다른 기능을 쓸 수 없습니다. 데스크톱 앱은 이 컴퓨터에서만 접속하므로 바로 사용할 수 있으며, 설정에서 언제든 바꿀 수 있습니다.

## 테스트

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

## CLI 기반 AI Provider

EasyPaper는 시작 시 설치·로그인된 `agy`, `claude`, `codex` CLI를 감지합니다. 감지된 공급자는 모델 선택기에서 바로 사용할 수 있으며 API 공급자와 Ollama도 함께 지원합니다.

변경 이력은 [CHANGELOG.md](./CHANGELOG.md)에서 확인할 수 있습니다.

## 라이선스

EasyPaper는 [GNU AGPL-3.0](./LICENSE) 라이선스로 배포됩니다.
