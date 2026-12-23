// EasyPaper release page: OS-matched download, ko/en switch.
const REPO = 'orion-gz/EasyPaper'
const API = `https://api.github.com/repos/${REPO}/releases/latest`
const FALLBACK = `https://github.com/${REPO}/releases/latest`
const RELEASE_KEY = 'easypaper_site_release'
const LOCALE_KEY = 'easypaper_site_locale'
const THEME_KEY = 'easypaper_site_theme'
const STARS_KEY = 'easypaper_site_stars'

export const STRINGS = {
  ko: {
    title: 'EasyPaper, 원문과 번역을 문장 단위로 맞춰 읽는 PDF 리더',
    'nav.skip': '본문으로 건너뛰기',
    'nav.label': '섹션',
    'nav.features': '기능',
    'nav.providers': 'AI Provider',
    'nav.start': '시작하기',
    'nav.faq': 'FAQ',
    'nav.download': '다운로드',
    'nav.locale': '언어',
    'nav.theme': '테마 전환',
    'nav.star': 'GitHub에서 EasyPaper에 Star 주기',
    'hero.title': '논문을 번역문과 나란히, 문장 단위로 읽으세요',
    'hero.lead': 'EasyPaper는 PDF를 위한 데스크톱 앱입니다. 원문과 AI 번역을 문장 단위로 맞추고, 읽고 있는 문서에 근거해 질문에 답하며, 하이라이트와 메모를 본문 옆에 남깁니다.',
    'hero.github': 'GitHub 소스 보기',
    'download.mac': 'macOS용 다운로드',
    'download.windows': 'Windows용 다운로드',
    'download.linux': 'Linux용 다운로드',
    'download.other': '다른 플랫폼',
    'download.all': '모든 릴리스',
    'download.loading': '최신 버전을 확인하는 중…',
    'download.unavailable': '최신 릴리스 페이지에서 받을 수 있습니다',
    'download.missing': '{tag} 버전은 릴리스 페이지에서 받을 수 있습니다',
    'download.macNote': 'Apple Silicon(M1 이후) 전용입니다. Intel Mac 빌드는 제공하지 않습니다.',
    'asset.mac': 'macOS (Apple Silicon)',
    'asset.windows': 'Windows',
    'asset.windowsAlt': 'Windows (MSI)',
    'asset.linux': 'Linux (Debian, Ubuntu)',
    'asset.linuxAlt': 'Linux (Fedora, RHEL)',
    'video.play': '데모 재생',
    'video.pause': '데모 일시정지',
    'features.title': '논문을 읽고, 찾고, 쓰는 일까지',
    'features.lead': '영상은 모두 arXiv 논문 샘플로 실제 앱을 녹화한 화면입니다.',
    'scene.viewer.title': '원문과 번역을 문장 단위로 나란히',
    'scene.a2ui.tab': '문서 AI 채팅',
    'scene.a2ui.title': '읽고 있는 문서에 근거한 답변',
    'scene.a2ui.text': 'AI가 글과 함께 구조도, 값을 바꿔 보는 그래프, 비교표를 답변 안에 그려 줍니다. 답변의 인용을 누르면 근거가 된 문장으로 이동합니다.',
    'scene.brief.tab': '논문 한눈에 보기',
    'scene.brief.title': '읽기 전에 논문 전체를 그림 한 장으로',
    'scene.brief.text': '브리핑이 논문의 기존 한계, 핵심 아이디어, 구조, 결과를 그림 한 장에 담고, 무엇부터 읽을지 알려 줍니다. 쪽 번호를 누르면 원문의 그 쪽이 열립니다.',
    'scene.explain.tab': '그림·표·수식 설명',
    'scene.explain.title': '그림, 표, 수식을 본문 옆에서 설명',
    'scene.explain.text': '본문의 "Figure 1", "Table 1"에 마우스를 올리면 원본과 AI 설명이 함께 나오고, 수식은 클릭하면 설명합니다. 그림과 표의 자동 설명은 설정 → 뷰어에서 켭니다.',
    'scene.annotate.tab': '하이라이트와 메모',
    'scene.annotate.title': '하이라이트, 주석, 메모를 한곳에',
    'scene.annotate.text': '문장에 하이라이트와 주석을 남기고 여백에 메모를 붙입니다. 주석을 포함한 PDF로 내보낼 수 있습니다.',
    'scene.search.tab': '본문 검색과 라이브러리 질문',
    'scene.search.title': '모든 논문의 본문에서 찾고 묻기',
    'scene.search.text': 'Ctrl/Cmd+K로 모든 문서의 본문과 번역문을 검색해 해당 문장으로 바로 이동합니다. 라이브러리 화면의 AI 패널에 질문하면 문서 본문을 근거로 답하고 출처 쪽을 답니다.',
    'scene.related.tab': '관련 연구',
    'scene.related.title': '참고문헌 가운데 먼저 볼 10편',
    'scene.related.text': 'AI가 참고문헌 가운데 이 논문과 관련이 깊은 10편을 인용 이유와 함께 골라 줍니다. 쪽 번호를 누르면 인용된 곳으로 이동하고, 본문에서도 강조됩니다.',
    'scene.writing.tab': '글쓰기 보조',
    'scene.writing.title': '내 문장의 근거를 라이브러리에서',
    'scene.writing.text': '내 글의 문장을 뒷받침하거나 반박하는 구절을 라이브러리 논문에서 찾고, 초안의 인용이 맞는지 검증합니다. 고른 논문으로 관련 연구 초안을 쓰면 문장마다 근거가 연결됩니다.',
    'scene.graph.tab': '연구 그래프',
    'scene.graph.title': '논문과 개념이 이어진 지도',
    'scene.graph.text': '라이브러리의 논문과 핵심 개념을 연결된 지도로 보여 줍니다. 허브 개념과 먼저 읽을 선행 논문을 한눈에 찾을 수 있습니다.',
    'scene.whiteboard.tab': '화이트보드',
    'scene.whiteboard.title': '논문 사이의 관계를 보드 위에서',
    'scene.whiteboard.text': '논문을 무한 보드에 펼쳐 놓고 메모와 연결선으로 논문 사이의 관계를 정리합니다. AI가 주제별 영역과 비교표를 구성해 줄 수도 있습니다.',
    'scene.paper2code.tab': 'Paper2Code',
    'scene.paper2code.title': '논문의 개념을 코드로',
    'scene.paper2code.text': '논문의 공식 GitHub 저장소에서 핵심 코드를 찾고, 없으면 AI가 개념별로 직접 구현합니다. 각 코드는 논문의 절과 수식에 연결됩니다.',
    'more.title': '그 밖의 기능',
    'more.guide': '가이드',
    'more.modes.title': '두 가지 읽기 모드',
    'more.modes.text': '연구 모드는 논문 구조·방법론·근거·인용을 분석하고, 일반 문서 모드는 기술 문서, 서적, 보고서, 매뉴얼 같은 문서에 맞춰 번역과 요약을 제공합니다.',
    'more.refs.title': '인용·그림·표·수식 오버레이',
    'more.refs.text': '연구 PDF에서 참조를 누르면 해당 인용, 그림, 표, 수식을 바로 위에 띄워 보여 줍니다.',
    'more.translate.title': '용어집과 번역 품질',
    'more.translate.text': '용어집에 적어 둔 번역어를 항상 쓰고, 번역문의 수식을 제대로 표시합니다. MinerU로 분석하면 스캔한 PDF도 문서의 언어에 맞춰 글자를 읽습니다.',
    'more.cite.title': '인용 복사와 내보내기',
    'more.cite.text': 'BibTeX나 \\cite{}를 복사하고, 여러 편을 .bib, RIS, CSL-JSON이나 Obsidian 노트로 내보냅니다.',
    'more.zotero.title': 'Zotero 동기화',
    'more.zotero.text': '컬렉션, 서지 정보, 태그, 노트를 양방향으로 동기화합니다. 양쪽에서 함께 바뀐 항목은 나란히 비교해 남길 쪽을 고릅니다.',
    'more.lab.title': 'Lab Mode',
    'more.lab.text': '공유 EasyPaper 서버에서 멤버 계정과 공유 모델을 관리하고, SSH로 추론 서버에 연결합니다.',
    'more.remote.title': '원격 서버 연결과 동기화',
    'more.remote.text': '데스크톱 앱에서 원격 서버에 연결해 라이브러리를 양방향으로 동기화하고, 캐시한 문서는 오프라인에서도 엽니다.',
    'more.search.title': '명령 팔레트와 작업 센터',
    'more.search.text': '문서와 기능을 바로 찾고, 작업 센터에서 문서 처리 진행을 확인하고 다시 시도합니다.',
    'more.backup.title': '내보내기와 백업',
    'more.backup.text': '번역과 주석을 넣은 PDF로 내보내고, 문서, 번역, 채팅, 주석, 읽기 기록을 ZIP으로 백업해 다른 기기에서 가져옵니다.',
    'more.languages.title': '화면 언어',
    'more.languages.text': '한국어, English, 日本語, 简体中文 화면을 지원합니다.',
    'providers.title': '지원하는 AI Provider',
    'providers.lead': '설치하고 로그인한 CLI는 앱이 시작할 때 감지되어 모델 선택기에 나타납니다.',
    'providers.local': '내 컴퓨터에서 실행',
    'providers.api': 'Gemini, Claude, OpenAI는 API 키로도 연결할 수 있습니다.',
    'start.title': '시작하기',
    'start.install.title': '설치',
    'start.install.text': '위에서 운영체제에 맞는 설치 파일을 받습니다. Python이나 Node.js를 따로 설치할 필요가 없습니다.',
    'start.install.mac': '앱이 아직 공증되지 않아 "손상되었기 때문에 열 수 없습니다"라는 메시지가 뜰 수 있습니다. 파일이 손상된 것이 아니니, 터미널에서 아래 명령을 실행한 뒤 다시 여세요.',
    'start.install.windows': '"Windows의 PC 보호" 화면이 뜨면 추가 정보 → 실행을 선택하세요.',
    'start.install.linux': 'Debian/Ubuntu는 .deb, Fedora/RHEL은 .rpm 패키지로 설치합니다.',
    'start.provider.title': 'AI Provider 선택',
    'start.provider.text': '첫 실행 시 온보딩에서 사용할 AI Provider를 고르고 설정합니다. 로컬 Ollama, CLI, API 키 중 편한 방식을 쓰면 됩니다.',
    'start.read.title': 'PDF 열기',
    'start.read.text': '라이브러리에 PDF를 추가하고 연구 모드나 일반 문서 모드로 엽니다. 번역, 채팅, 주석을 바로 쓸 수 있습니다.',
    'start.source': '소스로 실행하거나 Docker로 자체 호스팅하는 방법은',
    'start.sourceLink': 'README를 참고하세요',
    'faq.title': '자주 묻는 질문',
    'faq.offline.q': '인터넷 없이도 쓸 수 있나요?',
    'faq.offline.a': 'Ollama로 로컬 모델을 쓰면 번역과 채팅이 내 컴퓨터 안에서 동작합니다. CLI나 API Provider를 쓰는 경우에는 해당 서비스에 연결되어 있어야 합니다.',
    'faq.warning.q': '설치할 때 보안 경고가 떠요.',
    'faq.warning.a': '아직 코드 서명(macOS 공증, Windows Authenticode)을 적용하지 않아서입니다. Windows에서는 추가 정보 → 실행을 선택하고, macOS에서는 터미널에서 아래 명령을 실행하세요.',
    'faq.intel.q': 'Intel Mac에서도 쓸 수 있나요?',
    'faq.intel.a': '설치 파일은 Apple Silicon용만 제공합니다. Intel Mac에서는 소스로 실행하거나 Docker로 웹 앱을 띄워 사용할 수 있습니다.',
    'faq.data.q': '문서와 기록은 어디에 저장되나요?',
    'faq.data.a': '데스크톱 앱은 문서, 번역, 주석, 기록을 내 컴퓨터에 저장합니다. 원격 EasyPaper 서버에 연결했을 때만 그 서버와 라이브러리를 동기화합니다.',
    'faq.team.q': '연구실이나 팀이 함께 쓸 수 있나요?',
    'faq.team.a': 'Lab Mode로 공유 서버를 운영하면 관리자가 멤버 계정과 공유 모델을 관리하고, 멤버는 웹이나 데스크톱 앱으로 접속합니다.',
    'faq.web.q': '웹 앱으로 자체 호스팅할 수 있나요?',
    'faq.web.a': '네. 저장소를 클론한 뒤 Docker Compose로 실행하면 http://localhost:8000에서 사용할 수 있습니다.',
    'faq.license.q': '라이선스는 무엇인가요?',
    'faq.license.a': 'EasyPaper는 GNU AGPL-3.0 오픈소스입니다. 소스 코드는 GitHub에 공개되어 있습니다.',
    'cta.title': 'EasyPaper 받기',
    'footer.label': '프로젝트',
    'footer.repo': '저장소',
    'footer.releases': '릴리스',
    'footer.changelog': '변경 이력',
    'footer.note': 'GNU AGPL-3.0 오픈소스',
    'download.meta': '{tag} {kind}, {size}',
    'kind.dmg': '디스크 이미지',
    'kind.exe': '설치 파일',
    'kind.msi': 'MSI 설치 파일',
    'kind.deb': 'Debian 패키지',
    'kind.rpm': 'RPM 패키지',
    'figure.one': '그림 1',
    'figure.two': '그림 2',
    'scene.viewer.caption': 'Vaswani 외, Attention Is All You Need (2017). 원문 옆에 한국어 번역이 문장 단위로 붙습니다.',
    'scene.a2ui.caption': '인코더 구조를 블록 다이어그램으로, √d_k의 효과를 그래프로 답합니다. 블록을 누르면 역할과 논문 쪽수가 나오고, d_k 슬라이더를 움직이면 곡선이 바뀝니다.',
    'scene.brief.caption': 'Attention Is All You Need의 브리핑. 그림 아래에서 읽는 순서를 확인하고, 쪽 번호를 눌러 3쪽을 엽니다.',
    'scene.explain.caption': 'Figure 1과 Table 1의 설명을 차례로 띄우고, 4쪽의 수식을 클릭해 설명을 엽니다.',
    'scene.annotate.caption': '초록의 두 문장에 하이라이트와 메모를 남기고, 메모는 노트 패널에서 확인합니다.',
    'scene.search.caption': '논문 3편에서 "long sequences"를 찾아 해당 문장으로 이동한 뒤, 어텐션 비용을 줄인 방법을 라이브러리에 질문합니다.',
    'scene.related.caption': 'Attention Is All You Need의 참고문헌을 평가하고, ConvS2S가 인용된 5쪽으로 이동해 인용 이유를 봅니다.',
    'scene.writing.caption': '한 문장의 근거를 논문 두 편에서 찾고, 논문 3편으로 관련 연구 문단을 씁니다.',
    'scene.graph.caption': '샘플 논문 8편과 개념 4개. Attention을 검색해 연결된 논문을 찾습니다.',
    'scene.whiteboard.caption': '시퀀스 모델링 논문 3편으로 AI가 주제 영역, 노트, 비교표를 구성합니다.',
    'scene.paper2code.caption': 'Attention Is All You Need의 개념 4개를 논문의 절, 수식과 연결된 코드로 구현합니다.',
    'cta.text': 'macOS(Apple Silicon), Windows, Linux용 설치 파일을 제공합니다.',
  },
  en: {
    title: 'EasyPaper, a PDF reader with sentence-aligned translation',
    'nav.skip': 'Skip to content',
    'nav.label': 'Sections',
    'nav.features': 'Features',
    'nav.providers': 'AI providers',
    'nav.start': 'Get started',
    'nav.faq': 'FAQ',
    'nav.download': 'Download',
    'nav.locale': 'Language',
    'nav.theme': 'Switch theme',
    'nav.star': 'Star EasyPaper on GitHub',
    'hero.title': 'Read papers next to their translation, sentence by sentence',
    'hero.lead': 'EasyPaper is a desktop app for PDFs. It lines up the source with its AI translation, answers questions from the document you are reading, and keeps your highlights and notes beside the text.',
    'hero.github': 'Source on GitHub',
    'download.mac': 'Download for macOS',
    'download.windows': 'Download for Windows',
    'download.linux': 'Download for Linux',
    'download.other': 'Other platforms',
    'download.all': 'All releases',
    'download.loading': 'Checking the latest version…',
    'download.unavailable': 'Available on the latest release page',
    'download.missing': '{tag} is available on the release page',
    'download.macNote': 'Apple Silicon (M1 or later) only. There is no Intel Mac build.',
    'asset.mac': 'macOS (Apple Silicon)',
    'asset.windows': 'Windows',
    'asset.windowsAlt': 'Windows (MSI)',
    'asset.linux': 'Linux (Debian, Ubuntu)',
    'asset.linuxAlt': 'Linux (Fedora, RHEL)',
    'video.play': 'Play demo',
    'video.pause': 'Pause demo',
    'features.title': 'Read, search and write with your papers',
    'features.lead': 'Every clip is a recording of the real app with sample papers from arXiv.',
    'scene.viewer.title': 'Source and translation, sentence by sentence',
    'scene.a2ui.tab': 'Document chat',
    'scene.a2ui.title': 'Answers grounded in the document you are reading',
    'scene.a2ui.text': 'Answers can draw diagrams, adjustable plots and comparison tables next to the text. Click a citation in an answer to go to the sentence it rests on.',
    'scene.brief.tab': 'Papers at a glance',
    'scene.brief.title': 'The whole paper in one picture, before you read',
    'scene.brief.text': "The briefing puts a paper's problem, core idea, structure and results in one picture and suggests what to read first. A page number opens the paper there.",
    'scene.explain.tab': 'Figure and equation explanations',
    'scene.explain.title': 'Figures, tables and equations, explained in place',
    'scene.explain.text': 'Point at "Figure 1" or "Table 1" in the text to see the original with an AI explanation, or click an equation to have it explained. Turn on auto-explain for figures and tables in Settings → Viewer.',
    'scene.annotate.tab': 'Highlights and notes',
    'scene.annotate.title': 'Highlights, annotations and memos in one place',
    'scene.annotate.text': 'Highlight sentences, annotate them and pin memos in the margin. Export the PDF with your annotations.',
    'scene.search.tab': 'Search and ask your library',
    'scene.search.title': 'Search and question every paper at once',
    'scene.search.text': 'Press Ctrl/Cmd+K to search the text and translations of every document and go straight to the sentence. Ask in the AI panel on the library page for answers based on your documents, with page citations.',
    'scene.related.tab': 'Related work',
    'scene.related.title': 'The ten references that matter most',
    'scene.related.text': 'AI picks the ten references most related to the paper and says why each is cited. Select a page to jump to the citation, which is highlighted in the text too.',
    'scene.writing.tab': 'Writing assistant',
    'scene.writing.title': 'Back your sentences with papers you have read',
    'scene.writing.text': 'Find passages in your library that support or contradict a sentence, and check the citations in a draft. Write a related work draft from chosen papers, with sources for each sentence.',
    'scene.graph.tab': 'Research graph',
    'scene.graph.title': 'A map of your papers and their ideas',
    'scene.graph.text': 'See your papers and their key concepts as a connected map. Spot hub concepts and the prerequisite papers to read first.',
    'scene.whiteboard.tab': 'Whiteboard',
    'scene.whiteboard.title': 'Lay out how papers relate',
    'scene.whiteboard.text': 'Lay papers out on an infinite board and map how they relate with notes and connectors. AI can build the topic zones and a comparison table for you.',
    'scene.paper2code.tab': 'Paper2Code',
    'scene.paper2code.title': 'From the paper to the code',
    'scene.paper2code.text': "Find the core code in a paper's official GitHub repository, or let AI implement each concept when there is none. Each piece links back to its section and equations.",
    'more.title': 'Also in the app',
    'more.guide': 'Guide',
    'more.modes.title': 'Two reading modes',
    'more.modes.text': 'Research mode analyses structure, methods, evidence and citations. General document mode fits translation and summaries to technical docs, books, reports and manuals.',
    'more.refs.title': 'Citation, figure, table and equation overlays',
    'more.refs.text': 'Click a reference in a research PDF and the citation, figure, table or equation opens right over the page.',
    'more.translate.title': 'Glossary and translation quality',
    'more.translate.text': 'Translations always use the terms in your glossary and show equations properly. Parsed with MinerU, scanned PDFs are read with a text model for their language.',
    'more.cite.title': 'Citations and export',
    'more.cite.text': 'Copy BibTeX or \\cite{}, and export several papers as .bib, RIS, CSL-JSON or Obsidian notes.',
    'more.zotero.title': 'Zotero sync',
    'more.zotero.text': 'Sync collections, bibliographic details, tags and notes both ways. When an item changed on both sides, compare the two and choose which to keep.',
    'more.lab.title': 'Lab Mode',
    'more.lab.text': 'Run a shared EasyPaper server with member accounts and shared models, and connect inference servers over SSH.',
    'more.remote.title': 'Remote server and sync',
    'more.remote.text': 'Connect the desktop app to a remote server, sync your library both ways, and open cached documents offline.',
    'more.search.title': 'Command palette and task center',
    'more.search.text': 'Jump to any document or action, and follow or retry document processing in the task center.',
    'more.backup.title': 'Export and backup',
    'more.backup.text': 'Export a PDF with your translation and annotations, or back up documents, translations, chats, annotations and reading history as a ZIP to import on another machine.',
    'more.languages.title': 'Interface languages',
    'more.languages.text': 'Use the app in English, 한국어, 日本語 or 简体中文.',
    'providers.title': 'Supported AI providers',
    'providers.lead': 'Installed and signed-in CLIs are detected at startup and appear in the model picker.',
    'providers.local': 'Runs on your computer',
    'providers.api': 'Gemini, Claude and OpenAI also work with an API key.',
    'start.title': 'Getting started',
    'start.install.title': 'Install',
    'start.install.text': 'Get the installer for your OS above. No separate Python or Node.js install is needed.',
    'start.install.mac': 'The app is not notarized yet, so macOS may say it "is damaged and can’t be opened". The file is fine; run this in Terminal and open it again.',
    'start.install.windows': 'If "Windows protected your PC" appears, choose More info → Run anyway.',
    'start.install.linux': 'Install the .deb on Debian/Ubuntu or the .rpm on Fedora/RHEL.',
    'start.provider.title': 'Pick an AI provider',
    'start.provider.text': 'On first launch, onboarding asks which AI provider to use and sets it up: local Ollama, a CLI, or an API key.',
    'start.read.title': 'Open a PDF',
    'start.read.text': 'Add a PDF to your library and open it in research or general document mode. Translation, chat and notes are ready.',
    'start.source': 'To run from source or self-host with Docker,',
    'start.sourceLink': 'see the README',
    'faq.title': 'Questions',
    'faq.offline.q': 'Does it work without the internet?',
    'faq.offline.a': 'With local models through Ollama, translation and chat run on your computer. CLI and API providers need a connection to their service.',
    'faq.warning.q': 'Why does my OS warn me during install?',
    'faq.warning.a': 'The builds are not code-signed yet (no macOS notarization or Windows Authenticode). On Windows choose More info → Run anyway; on macOS run this in Terminal:',
    'faq.intel.q': 'Does it run on Intel Macs?',
    'faq.intel.a': 'Installers are built for Apple Silicon only. On an Intel Mac you can run it from source or self-host the web app with Docker.',
    'faq.data.q': 'Where are my documents stored?',
    'faq.data.a': 'The desktop app keeps documents, translations, notes and history on your computer. It syncs a library only when you connect it to a remote EasyPaper server.',
    'faq.team.q': 'Can a lab or team share it?',
    'faq.team.a': 'Yes, with Lab Mode: an admin runs a shared server and manages member accounts and shared models; members use the web or desktop app.',
    'faq.web.q': 'Can I self-host the web app?',
    'faq.web.a': 'Yes. Clone the repository and start it with Docker Compose; it serves on http://localhost:8000.',
    'faq.license.q': 'What is the license?',
    'faq.license.a': 'EasyPaper is open source under the GNU AGPL-3.0. The source code is on GitHub.',
    'cta.title': 'Download EasyPaper',
    'footer.label': 'Project',
    'footer.repo': 'Repository',
    'footer.releases': 'Releases',
    'footer.changelog': 'Changelog',
    'footer.note': 'Open source under the GNU AGPL-3.0',
    'download.meta': '{tag} {kind}, {size}',
    'kind.dmg': 'disk image',
    'kind.exe': 'installer',
    'kind.msi': 'MSI installer',
    'kind.deb': 'Debian package',
    'kind.rpm': 'RPM package',
    'figure.one': 'Figure 1',
    'figure.two': 'Figure 2',
    'scene.viewer.caption': 'Vaswani et al., Attention Is All You Need (2017), with the Korean translation set beside each sentence.',
    'scene.a2ui.caption': 'The encoder answered as a diagram and √d_k as a plot: select a block for its role and page in the paper, or drag the d_k slider to redraw the curve.',
    'scene.brief.caption': 'The briefing for Attention Is All You Need: the picture, the reading path below it, and a page number that opens page 3.',
    'scene.explain.caption': 'Explanations for Figure 1 and Table 1, then for an equation clicked on page 4.',
    'scene.annotate.caption': 'A highlight and a memo on two sentences of the abstract, with the memo listed in the notes panel.',
    'scene.search.caption': '"long sequences" found inside three papers, then a question to the whole library about cutting the cost of attention.',
    'scene.related.caption': 'References of Attention Is All You Need, ranked; then a jump to page 5, where ConvS2S is cited, to see why.',
    'scene.writing.caption': 'Evidence for one sentence from two papers, then a related work paragraph written from three.',
    'scene.graph.caption': 'Eight sample papers and four concepts, searched for Attention.',
    'scene.whiteboard.caption': 'Three sequence-modeling papers laid out by AI into topic zones, notes and a comparison table.',
    'scene.paper2code.caption': 'Four concepts from Attention Is All You Need, implemented in code tied to their sections and equations.',
    'cta.text': 'Installers for macOS (Apple Silicon), Windows and Linux.',
  },
}

const SUFFIXES = { mac: '_aarch64.dmg', windows: '_x64-setup.exe', windowsAlt: '_x64_en-US.msi', linux: '_amd64.deb', linuxAlt: '.x86_64.rpm' }

// Private browsing and blocked site data make storage throw; the page works without it.
function stored(area, key, value) {
  try {
    if (value === undefined) return window[area].getItem(key)
    window[area].setItem(key, value)
  } catch {}
  return null
}

// The user agent keeps the OS family even with UA reduction. Mobile first: Android UAs also say "Linux".
export function detectOS(ua = navigator.userAgent, touchPoints = navigator.maxTouchPoints || 0) {
  if (/Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1)) return null
  if (/Windows/.test(ua)) return 'windows'
  if (/Macintosh|Mac OS X/.test(ua)) return 'mac'
  // Only x86_64 Linux builds ship; an ARM visitor gets the full list instead of a .deb dpkg would refuse.
  if (/Linux|X11/.test(ua) && !/CrOS|aarch64|arm/.test(ua)) return 'linux'
  return null
}

export function mapAssets(release) {
  const assets = {}
  for (const [key, suffix] of Object.entries(SUFFIXES)) {
    const asset = release?.assets?.find(item => item.name.endsWith(suffix))
    if (asset) assets[key] = { name: asset.name, url: asset.browser_download_url, size: asset.size }
  }
  return assets
}

async function loadRelease() {
  const cached = stored('sessionStorage', RELEASE_KEY)
  if (cached) {
    try { return JSON.parse(cached) } catch {}
  }
  const response = await fetch(API, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`GitHub API ${response.status}`)
  const data = await response.json()
  const release = { tag_name: data.tag_name, assets: (data.assets || []).map(({ name, size, browser_download_url }) => ({ name, size, browser_download_url })) }
  stored('sessionStorage', RELEASE_KEY, JSON.stringify(release))
  return release
}

const os = detectOS()
const state = { locale: 'en', release: null, failed: false }
const t = key => STRINGS[state.locale][key] ?? key
const megabytes = bytes => `${Math.round(bytes / 1e6)} MB`

const extension = name => name.slice(name.lastIndexOf('.') + 1)

function renderDownload() {
  const assets = mapAssets(state.release)
  for (const link of document.querySelectorAll('[data-download]')) {
    link.hidden = !os
    link.href = (os && assets[os]?.url) || FALLBACK
    const label = link.querySelector('[data-download-label]')
    if (label) label.textContent = t(os ? `download.${os}` : 'nav.download')
  }
  const version = document.getElementById('download-version')
  if (version) {
    version.textContent = state.release
      ? (os && assets[os]
        ? t('download.meta').replace('{tag}', state.release.tag_name).replace('{kind}', t(`kind.${extension(assets[os].name)}`)).replace('{size}', megabytes(assets[os].size))
        : t('download.missing').replace('{tag}', state.release.tag_name))
      : t(state.failed ? 'download.unavailable' : 'download.loading')
  }
  const note = document.getElementById('mac-silicon-note')
  if (note) note.hidden = os !== 'mac'
  // Install notes: only the visitor's OS when known, all of them otherwise.
  for (const node of document.querySelectorAll('[data-os-note]')) node.hidden = Boolean(os) && node.dataset.osNote !== os
  const other = document.getElementById('download-other')
  if (other) {
    if (!os) other.open = true
    const list = other.querySelector('ul')
    list.replaceChildren(...Object.entries(assets).map(([key, asset]) => {
      const item = document.createElement('li')
      const link = Object.assign(document.createElement('a'), { href: asset.url })
      link.dataset.asset = asset.name
      link.append(
        Object.assign(document.createElement('span'), { textContent: t(`asset.${key}`) }),
        Object.assign(document.createElement('span'), { className: 'ext', textContent: `.${extension(asset.name)}` }),
        Object.assign(document.createElement('span'), { className: 'size', textContent: megabytes(asset.size) }),
      )
      item.append(link)
      return item
    }))
    const all = document.createElement('li')
    all.append(Object.assign(document.createElement('a'), { href: FALLBACK, textContent: t('download.all') }))
    list.append(all)
  }
}

export function setLocale(locale) {
  state.locale = Object.hasOwn(STRINGS, locale) ? locale : 'en'
  document.documentElement.lang = state.locale
  document.title = t('title')
  for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n)
  for (const node of document.querySelectorAll('[data-i18n-aria]')) node.setAttribute('aria-label', t(node.dataset.i18nAria))
  for (const button of document.querySelectorAll('[data-locale-switch] button')) {
    button.setAttribute('aria-pressed', String(button.dataset.locale === state.locale))
  }
  for (const link of document.querySelectorAll('[data-doc-ko]')) {
    link.href = `https://github.com/${REPO}/blob/main/${link.dataset[state.locale === 'ko' ? 'docKo' : 'docEn']}`
  }
  renderDownload()
  document.dispatchEvent(new CustomEvent('localechange', { detail: state.locale }))
}

// Demo clips: media/<scene>-<locale>-<theme>.mp4, matching the page's language and the system theme.
const darkScheme = matchMedia('(prefers-color-scheme: dark)')
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
// A saved choice wins over the system theme; index.html's inline head script sets data-theme before first paint.
const theme = () => document.documentElement.dataset.theme || (darkScheme.matches ? 'dark' : 'light')
const clip = (scene, extension) => `media/${scene}-${state.locale}-${theme()}.${extension}`
const videos = [...document.querySelectorAll('video.demo')]
const visible = new Set()
const userPaused = new WeakSet()

// Each clip's play/pause button sits in its figure caption, off the recording.
const playButton = video => video.closest('figure').querySelector('.video-play')

function syncPlayButton(video) {
  const button = playButton(video)
  button.dataset.state = video.paused ? 'paused' : 'playing'
  button.querySelector('.video-play-label').textContent = t(video.paused ? 'video.play' : 'video.pause')
}

function autoplay(video) {
  if (reducedMotion.matches || userPaused.has(video) || !visible.has(video)) return
  video.play().catch(() => syncPlayButton(video))
}

function showClip(video) {
  const src = clip(video.dataset.scene, 'mp4')
  if (video.getAttribute('src') === src) return
  video.poster = clip(video.dataset.scene, 'jpg')
  video.src = src
  autoplay(video)
}

for (const video of videos) {
  const button = playButton(video)
  button.addEventListener('click', () => {
    if (video.paused) {
      userPaused.delete(video)
      video.play().catch(() => {})
    } else {
      userPaused.add(video)
      video.pause()
    }
  })
  video.addEventListener('play', () => syncPlayButton(video))
  video.addEventListener('pause', () => syncPlayButton(video))
}

// Only clips on screen play; the rest stay paused and unloaded (preload="none").
const observer = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (isIntersecting) {
      visible.add(target)
      autoplay(target)
    } else {
      visible.delete(target)
      target.pause()
    }
  }
}, { threshold: 0.35 })
for (const video of videos) observer.observe(video)

const tabs = [...document.querySelectorAll('[role="tab"][data-scene]')]
const featureVideo = document.getElementById('feature-video')

function selectTab(tab) {
  for (const other of tabs) {
    const selected = other === tab
    other.setAttribute('aria-selected', String(selected))
    other.tabIndex = selected ? 0 : -1
    other.style.removeProperty('--progress')
  }
  const scene = tab.dataset.scene
  document.getElementById('feature-panel').setAttribute('aria-labelledby', tab.id)
  for (const [id, key] of [['feature-title', 'title'], ['feature-text', 'text'], ['feature-caption', 'caption']]) {
    const node = document.getElementById(id)
    node.dataset.i18n = `scene.${scene}.${key}`
    node.textContent = t(node.dataset.i18n)
  }
  featureVideo.dataset.i18nAria = `scene.${scene}.title`
  featureVideo.setAttribute('aria-label', t(featureVideo.dataset.i18nAria))
  featureVideo.dataset.scene = scene
  userPaused.delete(featureVideo)
  // Restart the fade-in; it runs on the poster too, so a clip that never loads is still shown.
  featureVideo.parentElement.classList.remove('is-switching')
  void featureVideo.offsetWidth
  if (!reducedMotion.matches) featureVideo.parentElement.classList.add('is-switching')
  showClip(featureVideo)
}

// The tab list is a column on wide screens and a row below 960px (style.css).
const tablist = document.querySelector('[role="tablist"]')
const narrow = matchMedia('(max-width: 960px)')
const orient = () => tablist.setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical')
orient()
narrow.addEventListener('change', orient)

tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(tab))
  tab.addEventListener('keydown', event => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    const target = step ? tabs[(index + step + tabs.length) % tabs.length] : event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : null
    if (!target) return
    event.preventDefault()
    target.focus()
    selectTab(target)
  })
})

// Signature: the active tab fills with the clip's playback progress.
function trackProgress() {
  const tab = tabs.find(item => item.getAttribute('aria-selected') === 'true')
  if (tab && featureVideo.duration) tab.style.setProperty('--progress', String(featureVideo.currentTime / featureVideo.duration))
  if (!featureVideo.paused) requestAnimationFrame(trackProgress)
}
featureVideo.addEventListener('play', () => requestAnimationFrame(trackProgress))

document.addEventListener('localechange', () => {
  for (const video of videos) {
    showClip(video)
    syncPlayButton(video)
  }
})
darkScheme.addEventListener('change', () => {
  if (!stored('localStorage', THEME_KEY)) document.documentElement.dataset.theme = darkScheme.matches ? 'dark' : 'light'
  videos.forEach(showClip)
})
document.querySelector('[data-theme-toggle]').addEventListener('click', () => {
  const next = theme() === 'dark' ? 'light' : 'dark'
  document.documentElement.dataset.theme = next
  stored('localStorage', THEME_KEY, next)
  videos.forEach(showClip)
})

function initialLocale() {
  const saved = stored('localStorage', LOCALE_KEY)
  if (saved && Object.hasOwn(STRINGS, saved)) return saved
  return (navigator.language || '').toLowerCase().startsWith('ko') ? 'ko' : 'en'
}

for (const button of document.querySelectorAll('[data-locale-switch] button')) {
  button.addEventListener('click', () => {
    stored('localStorage', LOCALE_KEY, button.dataset.locale)
    setLocale(button.dataset.locale)
  })
}
setLocale(initialLocale())
loadRelease()
  .then(release => { state.release = release })
  .catch(() => { state.failed = true })
  .finally(renderDownload)

async function loadStars() {
  const cached = stored('sessionStorage', STARS_KEY)
  if (cached) return Number(cached)
  const response = await fetch(`https://api.github.com/repos/${REPO}`, { headers: { Accept: 'application/vnd.github+json' } })
  if (!response.ok) throw new Error(`GitHub API ${response.status}`)
  const { stargazers_count: stars } = await response.json()
  stored('sessionStorage', STARS_KEY, String(stars))
  return stars
}

loadStars().then(stars => {
  const count = document.querySelector('[data-star-count]')
  count.textContent = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(stars)
  count.hidden = false
}).catch(() => {})
