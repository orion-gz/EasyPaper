// Keys of the library page. Windows and Linux follow Explorer, macOS follows Finder.
export const isMac = /Mac|iPhone|iPad/i.test(globalThis.navigator?.platform || '')

const MOVE_KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
const MOD_LETTERS = { z: 'undo', x: 'cut', c: 'copy', v: 'paste', a: 'select-all', i: 'info' }
const MAC_MOD_KEYS = { ArrowUp: 'parent', ArrowDown: 'open', Backspace: 'delete', Delete: 'delete' }
const ALT_KEYS = { ArrowLeft: 'back', ArrowRight: 'forward', ArrowUp: 'parent', Enter: 'info' }
const PLAIN_KEYS = { F2: 'rename', ' ': 'preview' }

/** The library action of a keydown event, or null. */
export function libraryShortcut(event, mac = isMac) {
  const { key, altKey: alt, shiftKey: shift } = event
  if (key === 'Escape') return 'clear'
  if (event.ctrlKey || event.metaKey) {
    if (alt) return null
    // A Korean input source can report a jamo instead of the letter.
    const letter = /^[a-z]$/i.test(key) ? key.toLowerCase() : /^Key([A-Z])$/.exec(event.code)?.[1].toLowerCase()
    if (shift) return letter === 'n' ? 'new-folder' : null
    if (key === '[') return 'back'
    if (key === ']') return 'forward'
    if (mac && letter === 'o') return 'open'
    return MOD_LETTERS[letter] || (mac && MAC_MOD_KEYS[key]) || null
  }
  if (alt) return (!shift && ALT_KEYS[key]) || null
  if (key === 'Delete') return 'delete'
  if (shift) return null
  if (key === 'Enter') return mac ? 'rename' : 'open'
  if (key === 'Backspace') return mac ? 'delete' : 'previous-folder'
  return MOVE_KEYS.includes(key) ? 'move' : PLAIN_KEYS[key] || null
}

/** Index of the item an arrow, Home or End key leads to. index is -1 when no item has the focus. */
export function nextItemIndex(key, index, count, columns) {
  if (!count) return -1
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (index < 0) return 0
  if (key === 'ArrowUp') return index >= columns ? index - columns : index
  if (key === 'ArrowDown') {
    const inLastRow = Math.floor(index / columns) === Math.floor((count - 1) / columns)
    return inLastRow ? index : Math.min(index + columns, count - 1)
  }
  if (columns === 1) return index
  return Math.max(0, Math.min(count - 1, index + (key === 'ArrowLeft' ? -1 : 1)))
}

/** "New folder", then "New folder (2)" like the file explorers do. */
export function uniqueFolderName(base, takenNames) {
  const taken = new Set(takenNames)
  if (!taken.has(base)) return base
  let number = 2
  while (taken.has(`${base} (${number})`)) number++
  return `${base} (${number})`
}
