import assert from 'node:assert/strict'
import test from 'node:test'

globalThis.document ??= { createElement: () => ({ innerHTML: '', content: { querySelectorAll: () => [] } }) }
const { default: DOMPurify } = await import('dompurify')
DOMPurify.sanitize ??= html => html

const { formatReasoningDuration, formatReasoningHtml } = await import('../src/aiPanel/chatFormat.js')
const { chatMessageText } = await import('../src/chatCodeBlocks.js')

test('formatReasoningHtml formats paragraphs, line breaks, bold headers, and inline code while escaping raw HTML', () => {
  const raw = '**Step 1**\nCheck <script>alert(1)</script> & `eq_2`.\n\nSecond paragraph.'
  const html = formatReasoningHtml(raw)
  assert.match(html, /<strong>Step 1<\/strong><br>/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; <code>eq_2<\/code>/)
  assert.match(html, /<p>Second paragraph\.<\/p>/)
  assert.doesNotMatch(html, /<script>/)
  assert.equal(formatReasoningHtml('   \n  '), '')
})

test('formatReasoningDuration returns empty for sub-half-second and readable seconds otherwise', () => {
  const t = (key, params = {}) => {
    if (key === 'chat:panel.reasoningSeconds') return `${params.seconds}s`
    return key
  }
  assert.equal(formatReasoningDuration(0, t), '')
  assert.equal(formatReasoningDuration(350, t), '')
  assert.equal(formatReasoningDuration(1240, t), '1.2s')
  assert.equal(formatReasoningDuration(14600, t), '15s')
})

test('chatMessageText excludes reasoning blocks and code headers from copied answer text', () => {
  const removed = []
  const fakeBubble = {
    cloneNode() {
      return {
        textContent: 'Answer body only',
        querySelectorAll(selector) {
          removed.push(selector)
          return [{ remove() { removed.push('removed') } }]
        },
      }
    },
  }
  const text = chatMessageText(fakeBubble)
  assert.equal(text, 'Answer body only')
  assert.ok(removed[0].includes('.chat-reasoning'), `Expected selector to exclude .chat-reasoning, got: ${removed[0]}`)
  assert.ok(removed[0].includes('.chat-code-header'), `Expected selector to exclude .chat-code-header, got: ${removed[0]}`)
})
