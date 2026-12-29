export const UI_LOCALES = {
  en: { code: 'en', nativeName: 'English', direction: 'ltr', fallback: 'en' },
  ko: { code: 'ko', nativeName: '한국어', direction: 'ltr', fallback: 'en' },
  ja: { code: 'ja', nativeName: '日本語', direction: 'ltr', fallback: 'en' },
  'zh-Hans': { code: 'zh-Hans', nativeName: '简体中文', direction: 'ltr', fallback: 'en' },
}

export const INITIAL_NAMESPACES = ['common', 'navigation', 'onboarding', 'viewer']
export const FEATURE_NAMESPACES = {
  settings: ['settings', 'errors'],
  dashboard: ['dashboard', 'errors'],
  history: ['dashboard', 'errors'],
  notes: ['dashboard', 'library', 'chat', 'errors'],
  library: ['library', 'errors'],
  viewer: ['viewer', 'chat', 'errors'],
  chat: ['chat', 'errors'],
  whiteboard: ['whiteboard', 'library', 'errors'],
  paper2code: ['paper2code', 'chat', 'library', 'settings', 'errors'],
  writing: ['writing', 'library', 'errors'],
  updates: ['updates', 'errors'],
}
