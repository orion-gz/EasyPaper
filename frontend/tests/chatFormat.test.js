import assert from 'node:assert/strict'
import test from 'node:test'

// No DOM in node: decorateCodeBlocks gets a bare template (inputs carry no <pre>)
// and DOMPurify, which needs a window, passes text through.
globalThis.document ??= { createElement: () => ({ innerHTML: '', content: { querySelectorAll: () => [] } }) }
const { default: DOMPurify } = await import('dompurify')
DOMPurify.sanitize ??= html => html

const {
  buildQuotedImagePayload, buildQuotedTextPayload, formatChatHtml, formatEvidenceHtml,
  formatUserChatHtml, normalizeEvidenceText, parseQuotedTextChatPayload, truncatePreservingLatex,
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

test('without a page count only citations with known evidence become links', () => {
  const verification = { citation_links: { 2: 'lib_a', 9: 'lib_gone' } }
  const html = formatChatHtml('A [p.12] [p.3] [p.4]', { verification, evidence: [{ evidence_id: 'lib_a', page_num: 12 }] })
  assert.equal(html.match(/<button/g).length, 1)
  assert.match(html, /data-page-citation="12" data-evidence-id="lib_a"/)
  assert.match(html, /\[p\.3\] \[p\.4\]/)
})

test('user image quote uses the caller-provided source and localizes fallback label', () => {
  const html = formatUserChatHtml('[인용된 이미지 (Page 3)|q1]\n\n질문:\nwhat', { imageSrc: id => `/x/${id}` })
  assert.match(html, /src="\/x\/q1"/)
  assert.match(html, /<div class="message-text">what<\/div>/)
  assert.doesNotMatch(html, /인용된 이미지/)
  assert.match(html, /Quoted image \(Page 3\)/)

  const fallbackHtml = formatUserChatHtml('[인용된 이미지 (Page 3)|q1]\n\n질문:\nwhat')
  assert.doesNotMatch(fallbackHtml, /인용된 이미지/)
  assert.match(fallbackHtml, /Quoted image \(Page 3\)/)

  const noPageFallbackHtml = formatUserChatHtml('[인용된 이미지|q1]\n\n질문:\nwhat')
  assert.doesNotMatch(noPageFallbackHtml, /인용된 이미지/)
  assert.match(noPageFallbackHtml, /Quoted image/)
})

test('user text is escaped', () => {
  assert.equal(formatUserChatHtml('<b>hi</b>'), '&lt;b&gt;hi&lt;/b&gt;')
})

test('normalizeEvidenceText unwraps full and truncated translation JSON wrappers and strips alignment tags', () => {
  const full = JSON.stringify({ translation: '[S0] Chae Lynn $\\mathbf{Kim}^{1}$\n\n초록', sentences: [] })
  assert.equal(normalizeEvidenceText(full), 'Chae Lynn $\\mathbf{Kim}^{1}$\n\n초록')

  const truncated = '{"translation": "BIT-LLM\\n\\nChae Lynn $\\\\mathbf { K i m } ^ { 1 }$ Ji Yun Park\\n\\n초록 (pre-trained language pri'
  assert.equal(
    normalizeEvidenceText(truncated),
    'BIT-LLM\n\nChae Lynn $\\mathbf { K i m } ^ { 1 }$ Ji Yun Park\n\n초록 (pre-trained language pri',
  )
})

test('truncatePreservingLatex avoids splitting inside a LaTeX expression', () => {
  const prefix = 'a'.repeat(350) + ' '
  const formula = '$\\mathbf{Kim}^{1} + \\alpha$'
  const text = `${prefix}${formula} trailing words`
  const truncated = truncatePreservingLatex(text, 360)
  assert.ok(truncated.includes(formula), 'should keep formula intact when close to limit')
  assert.ok(truncated.endsWith('…'))

  const longFormula = '$\\mathbf{' + 'x'.repeat(120) + '}$'
  const cutBefore = truncatePreservingLatex(`${prefix}${longFormula} end`, 360)
  assert.ok(!cutBefore.includes('$'), 'should cut before oversized formula instead of leaving unclosed $')
})

test('formatEvidenceHtml renders LaTeX via KaTeX and escapes HTML safely', () => {
  const rendered = []
  const fakeKatex = {
    renderToString(formula, opts) {
      rendered.push({ formula, displayMode: opts.displayMode })
      return `<span class="katex">${formula}</span>`
    },
  }
  const truncatedJson = '{"translation": "<b>unsafe</b>\\n\\nChae Lynn $\\\\mathbf { K i m } ^ { 1 }$\\n$$E = mc^2$$'
  const html = formatEvidenceHtml(truncatedJson, { katex: fakeKatex })
  assert.match(html, /&lt;b&gt;unsafe&lt;\/b&gt;/)
  assert.match(html, /<br><br>/)
  assert.match(html, /class="katex-inline-wrap"/)
  assert.match(html, /class="katex-display-wrap"/)
  assert.doesNotMatch(html, /"translation"/)
  assert.deepEqual(rendered, [
    { formula: '\\mathbf { K i m } ^ { 1 }', displayMode: false },
    { formula: 'E = mc^2', displayMode: true },
  ])
})
