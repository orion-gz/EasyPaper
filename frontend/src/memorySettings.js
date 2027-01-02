// Settings tab "memory": whether the AI chats may look up other chats and results, what there is, and what they
// noted about the reader.
import { formatDate, formatNumber, t } from './i18n.js'

const STORAGE_KEY = 'easypaper_chat_memory'
const NOTE_LENGTH = 200  // same limit as the server

/** On unless this browser turned it off. Every chat request says so (streamChat in api.js). */
export function memoryEnabled() {
  try { return localStorage.getItem(STORAGE_KEY) !== 'off' } catch { return true }
}

export function setMemoryEnabled(on) {
  try { localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off') } catch { /* blocked storage: it stays on */ }
}

function element(tag, properties, ...children) {
  const node = Object.assign(document.createElement(tag), properties)
  node.append(...children)
  return node
}

const button = (label, properties) => element('button', { type: 'button', className: 'btn btn-secondary', ...properties }, label)

/**
 * load() resolves to { counts, notes, used, limit }: what the AI can look up, and the notes about the reader.
 * add(text), change(id, text) and remove(id) change the notes; confirm(message) asks before one is deleted.
 */
export function createMemorySettings(root, { load, add, change, remove, confirm }) {
  const toggle = root.querySelector('#setting-chat-memory')
  const counts = root.querySelector('#memory-counts')
  const used = root.querySelector('#memory-used')
  const list = root.querySelector('#memory-notes')
  const input = root.querySelector('#memory-new-note')
  const problem = root.querySelector('#memory-note-error')
  toggle.addEventListener('change', () => {
    setMemoryEnabled(toggle.checked)
    toggle.checked = memoryEnabled()
  })

  /** Send a change and show the notes the server has then. The focus goes to the changed note, or to the empty line. */
  async function send(request, id) {
    problem.textContent = ''
    try {
      await request
    } catch (error) {
      problem.textContent = error.message
      return false
    }
    await refresh()
    ;(list.querySelector(`[aria-describedby="memory-note-${id}"]`) || input).focus()
    return true
  }

  function noteRow(note) {
    const origin = [note.source === 'ai' ? 'AI' : t('settings:memory.byReader'), note.about, formatDate(note.updated_at, { dateStyle: 'medium' })]
    const text = element('span', { id: `memory-note-${note.id}` }, note.text)
    const edit = button(t('settings:memory.edit'), { onclick: () => {
      const editor = noteEditor(note, () => { editor.replaceWith(row); edit.focus() })
      row.replaceWith(editor)
      editor.querySelector('input').focus()
    } })
    const drop = button(t('settings:memory.delete'), { onclick: async () => {
      if (await confirm(t('settings:memory.deleteConfirm', { text: note.text }))) await send(remove(note.id))
    } })
    for (const each of [edit, drop]) each.setAttribute('aria-describedby', text.id)
    const row = element('li', {}, element('p', {}, text, element('small', {}, origin.filter(Boolean).join(' · '))), element('div', {}, edit, drop))
    return row
  }

  function noteEditor(note, cancel) {
    const text = element('input', { value: note.text, maxLength: NOTE_LENGTH })
    text.setAttribute('aria-label', t('settings:memory.edit'))
    text.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.isComposing) cancel() })
    const form = element('form', {}, text, element('div', {},
      button(t('settings:memory.save'), { type: 'submit' }), button(t('settings:memory.cancel'), { onclick: cancel })))
    form.addEventListener('submit', event => {
      event.preventDefault()
      if (text.value.trim()) void send(change(note.id, text.value.trim()), note.id)
    })
    return element('li', {}, form)
  }

  root.querySelector('#memory-note-form').addEventListener('submit', async event => {
    event.preventDefault()
    if (input.value.trim() && await send(add(input.value.trim()))) input.value = ''
  })

  async function refresh() {
    toggle.checked = memoryEnabled()
    try {
      const memory = await load()
      counts.textContent = t('settings:memory.counts', memory.counts)
      used.textContent = t('settings:memory.used', { used: formatNumber(memory.used), limit: formatNumber(memory.limit) })
      list.replaceChildren(...memory.notes.map(noteRow))
    } catch (error) {
      counts.textContent = error.message
    }
  }

  return { refresh }
}
