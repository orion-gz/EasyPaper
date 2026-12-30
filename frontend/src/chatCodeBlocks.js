import { copyActionIconHtml, copyTextWithFeedback } from './citationCopy.js'
import { t } from './i18n.js'
import { pulseActionFeedback } from './interactiveUi.js'
// Called only after Markdown sanitization. Text is never interpolated into HTML.
export function decorateCodeBlocks(html) {
  const template = document.createElement('template'); template.innerHTML = html
  template.content.querySelectorAll('pre').forEach(pre => {
    const code = pre.querySelector('code')
    if (!code) return
    const wrapper = document.createElement('div'); wrapper.className = 'chat-code-block'
    const header = document.createElement('div'); header.className = 'chat-code-header'
    const language = document.createElement('span')
    language.textContent = [...code.classList].find(name => name.startsWith('language-'))?.slice(9) || t('chat:code.label')
    language.title = language.textContent
    const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'chat-code-copy'
    copy.innerHTML = copyActionIconHtml('copy', 12)
    const label = document.createElement('span'); label.dataset.copyLabel = ''; label.textContent = t('chat:code.copy')
    copy.append(label)
    header.append(language, copy); pre.replaceWith(wrapper); wrapper.append(header, pre)
  })
  return template.innerHTML
}
export function installCodeCopy(root) {
  root.addEventListener('click', async event => {
    const button = event.target.closest('.chat-code-copy')
    if (!button) return
    const code = button.closest('.chat-code-block')?.querySelector('pre code')
    if (!code) return
    button.disabled = true
    try {
      await copyTextWithFeedback(code.textContent, {
        button,
        copiedLabel: t('chat:code.copied'),
        onCopied: () => pulseActionFeedback(button),
        onError: () => {
          const labelEl = button.querySelector('[data-copy-label]') || button
          labelEl.textContent = t('chat:code.failed')
        },
      })
    } finally { button.disabled = false }
  })
}

// Whole-message copy must not include code-toolbar labels or reasoning traces.
export function chatMessageText(bubble) {
  const copy = bubble.cloneNode(true)
  copy.querySelectorAll('.chat-code-header, .chat-reasoning').forEach(node => node.remove())
  return copy.textContent
}
