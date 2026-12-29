// Why an answer failed: the cause, what to do about it, when a limit lifts, and the provider's own words.
import { copyActionIconHtml, copyTextWithFeedback } from '../citationCopy.js'
import { applyLanguageAttributes, formatDate, formatRelativeTime, t } from '../i18n.js'
import { icon } from '../icons.js'

// Causes with their own advice (`errors:<code>`) and title (`errors:title.<title or code>`).
// `settings`: another model, a key or a login in the model settings can fix it.
export const CAUSES = {
  quota_exceeded: { settings: true },
  insufficient_credits: { settings: true },
  unsupported_model: { settings: true },
  client_outdated: { settings: true },
  authentication_failed: { settings: true },
  api_key_missing: { settings: true },
  cli_not_installed: { settings: true },
  external_processing_blocked: { settings: true },
  network_error: { settings: true },
  network: { title: 'network_error' },
  rate_limited: {},
  app_rate_limited: { title: 'rate_limited' },
  context_too_long: {},
  provider_unavailable: {},
  timeout: {},
  cli_response_timeout: { title: 'timeout' },
  cli_exit_timeout: { title: 'timeout' },
}
// What to run on EasyPaper's own computer (not in Lab Mode, where the CLI runs isolated).
const COMMANDS = {
  client_outdated: { 'Claude Code': 'claude update', Codex: 'codex update', Antigravity: 'agy update' },
  authentication_failed: { 'Claude Code': 'claude auth login', Codex: 'codex login', Antigravity: 'agy login' },
}

function resetTime({ reset_at: at, reset_text: text } = {}) {
  if (!at) return text || ''
  const date = formatDate(at, { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  return `${date} (${formatRelativeTime(at)})`
}

/** `error`: from api.js — `code` and `params` say why, `detail` is the provider's raw text. */
export function describeChatError(error) {
  // EasyPaper's own request limit answers 429 without a code.
  const code = error.code || (error.status === 429 ? 'app_rate_limited' : '')
  const cause = Object.hasOwn(CAUSES, code) ? CAUSES[code] : null
  // The policy check names raw ids ("codex", "chat"); every request from the panel is a chat.
  const params = code === 'external_processing_blocked' ? { operation: t('navigation:tabs.chat') } : error.params || {}
  return {
    title: t(`errors:title.${cause ? cause.title || code : 'generic'}`),
    body: cause ? t(`errors:${code}`, params) : error.detail ? t('errors:generation_failed') : error.message,
    provider: (params.provider || '').replace(/ CLI$/, ''),
    reset: resetTime(params),
    command: params.lab ? '' : COMMANDS[code]?.[params.provider] || '',
    detail: error.detail || '',
    known: Boolean(cause),
    settings: Boolean(cause?.settings),
  }
}

export function chatErrorCard(error, { onRetry = null } = {}) {
  const info = describeChatError(error)
  const make = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text })
  const card = make('div', 'chat-error-card')
  if (error.code) card.dataset.errorCode = error.code

  const head = make('div', 'chat-error-head')
  head.append(make('strong', 'chat-error-title', info.title))
  if (info.provider) head.append(make('span', 'chat-error-provider', info.provider))
  const body = make('div', 'chat-error-text', info.body)
  applyLanguageAttributes(body, null, { autoDir: true })
  card.append(head, body)
  if (info.reset) {
    const row = make('div', 'chat-error-reset')
    row.append(make('span', '', t('chat:panel.errorReset')), make('span', 'chat-error-reset-time', info.reset))
    card.append(row)
  }
  if (info.command) {
    const copy = Object.assign(make('button', 'chat-error-command'), { type: 'button' })
    const copyWrap = make('span', 'chat-error-command-copy')
    copyWrap.innerHTML = copyActionIconHtml('copy', 13)
    const label = make('span', '', t('chat:panel.copy'))
    label.dataset.copyLabel = ''
    copyWrap.append(label)
    copy.append(make('code', '', info.command), copyWrap)
    copy.addEventListener('click', () => copyTextWithFeedback(info.command, { button: copy, copiedLabel: t('chat:code.copied') }))
    card.append(copy)
  }

  const actions = make('div', 'chat-error-actions')
  const button = (className, label, onClick) => {
    const node = Object.assign(make('button', className, label), { type: 'button' })
    node.addEventListener('click', onClick)
    actions.append(node)
    return node
  }
  // The first button is the emphasized one: where settings can fix the cause, asking again comes after.
  if (info.settings) {
    button('chat-error-settings', t('chat:panel.errorSettings'), () => document.dispatchEvent(
      new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-model' } })))
  }
  if (onRetry) button('chat-retry-message-btn', t('chat:retrySameQuestion'), onRetry)

  const raw = info.detail ? make('div', 'chat-error-detail', info.detail) : ''
  if (raw && info.known) {
    raw.hidden = true
    const toggle = button('chat-error-detail-toggle', t('chat:panel.errorDetail'), () => {
      raw.hidden = !raw.hidden
      toggle.setAttribute('aria-expanded', String(!raw.hidden))
    })
    toggle.setAttribute('aria-expanded', 'false')
    toggle.insertAdjacentHTML('beforeend', icon('chevronDown', 14))
    card.append(actions, raw)
  } else {
    card.append(raw, actions)  // with no known cause, the raw text is the only clue
  }
  return card
}
