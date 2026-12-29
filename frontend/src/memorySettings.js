// Settings tab "memory": whether the AI chats may look up other chats and results, and how much there is.
import { t } from './i18n.js'

const STORAGE_KEY = 'easypaper_chat_memory'

/** On unless this browser turned it off. Every chat request says so (streamChat in api.js). */
export function memoryEnabled() {
  try { return localStorage.getItem(STORAGE_KEY) !== 'off' } catch { return true }
}

export function setMemoryEnabled(on) {
  try { localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off') } catch { /* blocked storage: it stays on */ }
}

/** load() resolves to { counts }, what the AI can look up. */
export function createMemorySettings(root, { load }) {
  const toggle = root.querySelector('input')
  const counts = root.querySelector('output')
  toggle.addEventListener('change', () => {
    setMemoryEnabled(toggle.checked)
    toggle.checked = memoryEnabled()
  })

  async function refresh() {
    toggle.checked = memoryEnabled()
    try {
      counts.textContent = t('settings:memory.counts', (await load()).counts)
    } catch (error) {
      counts.textContent = error.message
    }
  }

  return { refresh }
}
