import assert from 'node:assert/strict'
import test from 'node:test'

// No DOM in node: decorateCodeBlocks gets a bare template (inputs carry no <pre>)
// and DOMPurify, which needs a window, passes text through.
globalThis.document ??= { createElement: () => ({ innerHTML: '', content: { querySelectorAll: () => [] } }) }
const { default: DOMPurify } = await import('dompurify')
DOMPurify.sanitize ??= html => html

const {
  buildQuotedImagePayload, buildQuotedTextPayload, formatChatHtml, formatUserChatHtml, parseQuotedTextChatPayload,
} = await import('../src/aiPanel/chatFormat.js')

test('quoted text payload round-trips through the parser', () => {
  const payload = buildQuotedTextPayload({ quote: 'abc', question: 'why?', pageNum: 2, charStart: 1, charEnd: 4 })
  assert.equal(payload, '[인용된 본문 내용 (Page 2, chars 1-4)]:\n"abc"\n\n[질문]:\nwhy?')
  assert.deepEqual(parseQuotedTextChatPayload(payload), { quote: 'abc', question: 'why?', pageNum: 2, charStart: 1, charEnd: 4 })
})

test('quoted text payload without a location keeps the old header', () => {
  assert.equal(buildQuotedTextPayload({ quote: 'abc', question: 'why?' }), '[인용된 본문 내용]:\n"abc"\n\n[질문]:\nwhy?')
})

test('quoted image payload uses the quote id', () => {
  assert.equal(buildQuotedImagePayload({ page: 3, quoteId: 'q1', question: 'what' }), '[인용된 이미지 (Page 3)|q1]\n\n질문:\nwhat')
})

test('page citations link only inside the document range', () => {
  const html = formatChatHtml('See [p.2] and [p.9].', { totalPages: 3 })
  assert.match(html, /data-page-citation="2"/)
  assert.doesNotMatch(html, /data-page-citation="9"/)
})

test('verification citation_links attach evidence ids', () => {
  const html = formatChatHtml('Claim [p.1].', { totalPages: 1, verification: { citation_links: { 6: 'ev_abc' } } })
  assert.match(html, /data-evidence-id="ev_abc"/)
})

test('user image quote uses the caller-provided source', () => {
  const html = formatUserChatHtml('[인용된 이미지 (Page 3)|q1]\n\n질문:\nwhat', { imageSrc: id => `/x/${id}` })
  assert.match(html, /src="\/x\/q1"/)
  assert.match(html, /<div class="message-text">what<\/div>/)
})

test('user text is escaped', () => {
  assert.equal(formatUserChatHtml('<b>hi</b>'), '&lt;b&gt;hi&lt;/b&gt;')
})
