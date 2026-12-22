// Why an answer failed: the cause, what to do about it, when a limit lifts, and the provider's own words.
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
  return `${formatDate(at, { dateStyle: 'medium', timeStyle: 'short' })} (${formatRelativeTime(at)})`
}

/** `error`: from api.js — `code` and `params` say why, `detail` is the provider's raw text. */
export function describeChatError(error) {
  // EasyPaper's own request limit answers 429 without a code.
  const code = error.code || (error.status === 429 ? 'app_rate_limited' : '')
  const cause = Object.hasOwn(CAUSES, code) ? CAUSES[code] : null
  const params = error.params || {}
  return {
    title: t(`errors:title.${cause ? cause.title || code : 'generic'}`),
    body: cause ? t(`errors:${code}`, params) : error.detail ? t('errors:generation_failed') : error.message,
    provider: params.provider || '',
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
  head.innerHTML = icon('alertTriangle', 15)
  head.append(make('strong', 'chat-error-title', info.title))
  if (info.provider) head.append(make('span', 'chat-error-provider', info.provider))
  const body = make('p', 'chat-error-text', info.body)
  applyLanguageAttributes(body, null, { autoDir: true })
  card.append(head, body)
  if (info.reset) card.append(make('p', 'chat-error-reset', t('chat:panel.errorReset', { time: info.reset })))
  if (info.command) card.append(make('code', 'chat-error-command', info.command))

  const actions = make('div', 'chat-error-actions')
  const button = (className, label, onClick) => {
    const node = Object.assign(make('button', className, label), { type: 'button' })
    node.addEventListener('click', onClick)
    actions.append(node)
  }
  if (onRetry) button('chat-retry-message-btn', t('chat:retrySameQuestion'), onRetry)
  if (info.settings) {
    button('chat-retry-message-btn chat-error-settings', t('chat:panel.errorSettings'), () => document.dispatchEvent(
      new CustomEvent('easypaper:open-settings', { detail: { category: 'tab-model' } })))
  }
  if (actions.childElementCount) card.append(actions)

  if (info.detail) {
    const details = make('details', 'chat-error-detail')
    details.open = !info.known  // with no known cause, the raw text is the only clue
    details.append(make('summary', '', t('chat:panel.errorDetail')), make('pre', '', info.detail))
    card.append(details)
  }
  return card
}
