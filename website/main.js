// EasyPaper release page: OS-matched download, ko/en switch.
const REPO = 'orion-gz/EasyPaper'
const API = `https://api.github.com/repos/${REPO}/releases/latest`
const FALLBACK = `https://github.com/${REPO}/releases/latest`
const RELEASE_KEY = 'easypaper_site_release'
const LOCALE_KEY = 'easypaper_site_locale'

export const STRINGS = {
  ko: {
    title: 'EasyPaper — AI와 함께 읽는 PDF 워크스페이스',
    'nav.features': '기능',
    'nav.providers': 'AI Provider',
    'nav.start': '시작하기',
    'nav.faq': 'FAQ',
    'nav.download': '다운로드',
    'nav.locale': '언어',
    'hero.title': 'PDF를 번역하고, 읽고, 문서와 대화하세요.',
    'hero.lead': '원문과 AI 번역을 문장 단위로 나란히 보고, 문서 내용에 근거한 AI와 대화하는 데스크톱 워크스페이스입니다.',
    'download.mac': 'macOS용 다운로드',
    'download.windows': 'Windows용 다운로드',
    'download.linux': 'Linux용 다운로드',
    'download.other': '다른 플랫폼',
    'download.all': '모든 릴리스 보기',
    'download.loading': '최신 버전을 확인하는 중…',
    'download.unavailable': '최신 릴리스 페이지에서 받을 수 있습니다',
    'download.macNote': 'Apple Silicon(M1 이후) 전용입니다. Intel Mac 빌드는 제공하지 않습니다.',
    'asset.mac': 'macOS · Apple Silicon (.dmg)',
    'asset.windows': 'Windows · 설치 파일 (.exe)',
    'asset.windowsAlt': 'Windows · MSI (.msi)',
    'asset.linux': 'Linux · Debian/Ubuntu (.deb)',
    'asset.linuxAlt': 'Linux · Fedora/RHEL (.rpm)',
    'hero.github': 'GitHub에서 보기',
  },
  en: {
    title: 'EasyPaper — a PDF workspace for reading with AI',
    'nav.features': 'Features',
    'nav.providers': 'AI providers',
    'nav.start': 'Get started',
    'nav.faq': 'FAQ',
    'nav.download': 'Download',
    'nav.locale': 'Language',
    'hero.title': 'Translate, read, and talk to your PDFs.',
    'hero.lead': 'A desktop workspace that lines up the source and its AI translation sentence by sentence, with an AI assistant grounded in the document you are reading.',
    'download.mac': 'Download for macOS',
    'download.windows': 'Download for Windows',
    'download.linux': 'Download for Linux',
    'download.other': 'Other platforms',
    'download.all': 'All releases',
    'download.loading': 'Checking the latest version…',
    'download.unavailable': 'Available on the latest release page',
    'download.macNote': 'Apple Silicon (M1 or later) only. There is no Intel Mac build.',
    'asset.mac': 'macOS · Apple Silicon (.dmg)',
    'asset.windows': 'Windows · Installer (.exe)',
    'asset.windowsAlt': 'Windows · MSI (.msi)',
    'asset.linux': 'Linux · Debian/Ubuntu (.deb)',
    'asset.linuxAlt': 'Linux · Fedora/RHEL (.rpm)',
    'hero.github': 'View on GitHub',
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
  if (/Linux|X11/.test(ua) && !/CrOS/.test(ua)) return 'linux'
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

function renderDownload() {
  const assets = mapAssets(state.release)
  const extension = name => name.slice(name.lastIndexOf('.'))
  for (const link of document.querySelectorAll('[data-download]')) {
    link.hidden = !os
    link.href = (os && assets[os]?.url) || FALLBACK
    const label = link.querySelector('[data-download-label]')
    if (label) label.textContent = t(os ? `download.${os}` : 'nav.download')
  }
  const version = document.getElementById('download-version')
  if (version) {
    version.textContent = state.release
      ? (os && assets[os] ? `${state.release.tag_name} · ${extension(assets[os].name)} · ${megabytes(assets[os].size)}` : `${state.release.tag_name} · ${t('download.unavailable')}`)
      : t(state.failed ? 'download.unavailable' : 'download.loading')
  }
  const note = document.getElementById('mac-silicon-note')
  if (note) note.hidden = os !== 'mac'
  const other = document.getElementById('download-other')
  if (other) {
    if (!os) other.open = true
    const list = other.querySelector('ul')
    list.replaceChildren(...Object.entries(assets).map(([key, asset]) => {
      const item = document.createElement('li')
      const link = Object.assign(document.createElement('a'), { href: asset.url })
      link.dataset.asset = asset.name
      link.append(t(`asset.${key}`), Object.assign(document.createElement('span'), { textContent: megabytes(asset.size) }))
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
  renderDownload()
  document.dispatchEvent(new CustomEvent('localechange', { detail: state.locale }))
}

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
