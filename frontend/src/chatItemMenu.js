// The kebab menu of an AI Chats list item (a conversation or a paper's group of them) and of
// the inline panel header. It looks like the library's context menu and returns the picked action.
import { icon } from './icons.js'
import { t } from './i18n.js'
import { measureFixedMenu } from './uiScale.js'

let active = null

function close() {
  if (!active) return
  const { menu, anchor, resolve, cleanup } = active
  active = null
  cleanup()
  menu.remove()
  anchor.setAttribute('aria-expanded', 'false')
  resolve(null)
}

/**
 * item: { pinned, locked, openLabel } (openLabel '' hides "open").
 * Resolves to 'pin' | 'open' | 'rename' | 'lock' | 'delete', or null when dismissed.
 */
export function openChatItemMenu(anchor, { pinned, locked, openLabel }) {
  const reopening = active?.anchor === anchor
  close()
  if (reopening) return Promise.resolve(null)
  const entry = (action, iconName, label, { danger = false, disabled = false, hint = '' } = {}) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = `library-context-menu-item${danger ? ' danger' : ''}`
    button.setAttribute('role', 'menuitem')
    button.tabIndex = -1
    button.dataset.action = action
    button.disabled = disabled
    if (hint) button.title = hint
    button.innerHTML = icon(iconName, 15)
    button.append(Object.assign(document.createElement('span'), { textContent: label }))
    return button
  }
  const separator = () => Object.assign(document.createElement('div'), { className: 'library-context-menu-separator' })
  const menu = document.createElement('div')
  menu.className = 'library-context-menu chat-item-menu'
  menu.setAttribute('role', 'menu')
  menu.append(
    entry('pin', 'pin', pinned ? t('chat:chats.menu.unpin') : t('chat:chats.menu.pin')),
    ...(openLabel ? [entry('open', 'externalLink', openLabel)] : []),
    entry('rename', 'edit3', t('chat:chats.menu.rename')),
    entry('lock', locked ? 'unlock' : 'lock', locked ? t('chat:chats.menu.unlock') : t('chat:chats.menu.lock')),
    // ponytail: projects do not exist yet; the entry is a placeholder until they do.
    entry('project', 'folder', t('chat:chats.menu.moveToProject'), { disabled: true, hint: t('chat:chats.menu.projectSoon') }),
    separator(),
    entry('delete', 'trash2', t('chat:chats.menu.delete'), { danger: true, disabled: locked, hint: locked ? t('chat:chats.menu.lockedHint') : '' }),
  )
  document.body.append(menu)
  const rect = anchor.getBoundingClientRect()
  const { origin, ratio } = measureFixedMenu(menu)
  const [gap, margin] = [4 * ratio, 8 * ratio]
  const fitsBelow = rect.bottom + gap + origin.height <= window.innerHeight - margin
  const left = Math.max(margin, Math.min(rect.right - origin.width, window.innerWidth - origin.width - margin))
  const top = fitsBelow ? rect.bottom + gap : Math.max(margin, rect.top - origin.height - gap)
  menu.style.left = `${(left - origin.left) / ratio}px`
  menu.style.top = `${(top - origin.top) / ratio}px`
  anchor.setAttribute('aria-expanded', 'true')
  const items = () => [...menu.querySelectorAll('button:not(:disabled)')]
  items()[0]?.focus({ preventScroll: true })

  return new Promise(resolve => {
    const outside = event => { if (!menu.contains(event.target) && !anchor.contains(event.target)) close() }
    const onScroll = event => { if (!menu.contains(event.target)) close() }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    active = {
      menu, anchor, resolve,
      cleanup() {
        document.removeEventListener('pointerdown', outside, true)
        document.removeEventListener('scroll', onScroll, true)
        window.removeEventListener('resize', close)
      },
    }
    menu.addEventListener('click', event => {
      const action = event.target.closest('button:not(:disabled)')?.dataset.action
      if (!action) return
      active.resolve = () => {}
      close()
      anchor.focus({ preventScroll: true })
      resolve(action)
    })
    menu.addEventListener('keydown', event => {
      const buttons = items()
      const index = buttons.indexOf(document.activeElement)
      if (event.key === 'Escape' || event.key === 'Tab') {
        event.preventDefault()
        close()
        anchor.focus({ preventScroll: true })
        return
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      buttons[next]?.focus()
    })
  })
}
