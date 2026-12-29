import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatCiteCommand,
  extractDownloadFilename,
  extractCitekeyFromBibtex,
  extractCitekeysFromBibtex,
  buildFallbackReferenceCitation,
  copyActionIconHtml,
  copyTextWithFeedback,
} from '../src/citationCopy.js'

test('formatCiteCommand formats single key, multi-key comma-joined, deduplicates, and returns empty string on empty input', () => {
  assert.equal(formatCiteCommand(['vaswani2017attention']), '\\cite{vaswani2017attention}')
  assert.equal(
    formatCiteCommand(['vaswani2017attention', 'devlin2019bert']),
    '\\cite{vaswani2017attention,devlin2019bert}',
  )
  assert.equal(
    formatCiteCommand(['vaswani2017attention', 'devlin2019bert', 'vaswani2017attention', 'he2016deep']),
    '\\cite{vaswani2017attention,devlin2019bert,he2016deep}',
  )
  assert.equal(
    formatCiteCommand(['  ', '', null, undefined, '  vaswani2017attention  ', '\t']),
    '\\cite{vaswani2017attention}',
  )
  assert.equal(formatCiteCommand([]), '')
  assert.equal(formatCiteCommand(['', '   ', null, undefined]), '')
  assert.equal(formatCiteCommand(null), '')
  assert.equal(formatCiteCommand(undefined), '')
  assert.equal(formatCiteCommand('solo2025paper'), '\\cite{solo2025paper}')
})

test('extractDownloadFilename decodes UTF-8 RFC 5987 and quoted/unquoted ASCII filenames safely', () => {
  assert.equal(
    extractDownloadFilename('attachment; filename="fallback.bib"; filename*=UTF-8\'\'%EB%85%BC%EB%AC%B8-2025.bib', 'default.bib'),
    '논문-2025.bib',
  )
  assert.equal(
    extractDownloadFilename('attachment; filename*=utf-8\'en\'Attention%20Is%20All%20You%20Need.bib', 'default.bib'),
    'Attention Is All You Need.bib',
  )
  assert.equal(
    extractDownloadFilename('attachment; filename="easypaper-citations.ris"', 'default.ris'),
    'easypaper-citations.ris',
  )
  assert.equal(
    extractDownloadFilename('attachment; filename=references.bib', 'default.bib'),
    'references.bib',
  )
  assert.equal(
    extractDownloadFilename('attachment; filename="my \\"quoted\\" file.json"', 'default.json'),
    'my "quoted" file.json',
  )
  // Malformed percent encoding falls back to ASCII filename or fallback
  assert.equal(
    extractDownloadFilename('attachment; filename="safe.bib"; filename*=UTF-8\'\'%E0%A4%A', 'default.bib'),
    'safe.bib',
  )
  assert.equal(
    extractDownloadFilename('attachment; filename*=UTF-8\'\'%E0%A4%A', 'default.bib'),
    'default.bib',
  )
  // Path traversal and slashes are stripped safely
  assert.equal(
    extractDownloadFilename('attachment; filename="../../etc/passwd.bib"', 'default.bib'),
    'passwd.bib',
  )
  assert.equal(
    extractDownloadFilename('attachment; filename*=UTF-8\'\'..%2F..%2Fnested%2Fpapers.bib', 'default.bib'),
    'papers.bib',
  )
  assert.equal(extractDownloadFilename('attachment; filename=".."', 'default.bib'), 'default.bib')
  assert.equal(extractDownloadFilename(null, 'fallback.bib'), 'fallback.bib')
  assert.equal(extractDownloadFilename('', 'fallback.bib'), 'fallback.bib')
  assert.equal(extractDownloadFilename('inline', 'fallback.bib'), 'fallback.bib')
})

test('extractCitekeyFromBibtex and extractCitekeysFromBibtex parse keys while skipping meta entries', () => {
  const bib = [
    '@string{neurips = "NeurIPS"}',
    '@comment{ignored entry}',
    '@inproceedings{vaswani2017attention,',
    '  title = {Attention Is All You Need},',
    '  year = {2017}',
    '}',
    '@article{devlin2019bert,',
    '  title = {BERT},',
    '  year = {2019}',
    '}',
    '@inproceedings{vaswani2017attention,',
    '  title = {Duplicate key}',
    '}',
  ].join('\n')

  assert.equal(extractCitekeyFromBibtex(bib), 'vaswani2017attention')
  assert.deepEqual(extractCitekeysFromBibtex(bib), ['vaswani2017attention', 'devlin2019bert'])
  assert.equal(extractCitekeyFromBibtex(''), '')
  assert.deepEqual(extractCitekeysFromBibtex('not bibtex'), [])
})

test('buildFallbackReferenceCitation creates deterministic citekey and BibTeX from reference text', () => {
  const citation = buildFallbackReferenceCitation({
    key: '1',
    text: 'A. Vaswani, N. Shazeer, et al. "Attention Is All You Need," NeurIPS, 2017. doi:10.48550/arXiv.1706.03762',
    title: 'Attention Is All You Need',
    authors: 'A. Vaswani, N. Shazeer',
    year: '2017',
    url: 'https://arxiv.org/abs/1706.03762',
  })

  assert.equal(citation.citekey, 'vaswani2017attention')
  assert.match(citation.bibtex, /@misc\{vaswani2017attention,/)
  assert.match(citation.bibtex, /title = \{\{Attention Is All You Need\}\}/)
  assert.match(citation.bibtex, /year = \{2017\}/)
  assert.match(citation.bibtex, /doi = \{10\.48550\/arXiv\.1706\.03762\}/)
  assert.match(citation.bibtex, /url = \{https:\/\/arxiv\.org\/abs\/1706\.03762\}/)

  const minimal = buildFallbackReferenceCitation({ key: '12', text: 'Anonymous technical note' })
  assert.ok(minimal.citekey.length > 0)
  assert.match(minimal.bibtex, new RegExp(`@misc\\{${minimal.citekey},`))
})

test('copyActionIconHtml renders layered original and check icons for copy animation', () => {
  const html = copyActionIconHtml('clipboard', 13)
  assert.match(html, /^<span class="copy-action-icon" aria-hidden="true">/)
  assert.match(html, /class="copy-action-check"/)
  assert.match(html, /width="13"/)
})

test('copyTextWithFeedback toggles is-copied, swaps label safely, and reverts after 1500ms', async () => {
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const timers = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => {} } },
  })
  globalThis.setTimeout = (fn, ms) => {
    const id = timers.length + 1
    timers.push({ id, fn, ms })
    return id
  }
  globalThis.clearTimeout = () => {}

  try {
    const labelEl = { textContent: 'Copy' }
    const classes = new Set()
    const button = {
      dataset: {},
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
        contains: c => classes.has(c),
      },
      querySelector: sel => (sel === '[data-copy-label]' ? labelEl : null),
    }

    const ok = await copyTextWithFeedback('hello', { button, copiedLabel: 'Copied' })
    assert.equal(ok, true)
    assert.equal(classes.has('is-copied'), true)
    assert.equal(labelEl.textContent, 'Copied')
    assert.equal(timers[0].ms, 1500)

    timers[0].fn()
    assert.equal(classes.has('is-copied'), false)
    assert.equal(labelEl.textContent, 'Copy')
  } finally {
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav)
    else delete globalThis.navigator
    globalThis.setTimeout = origSetTimeout
    globalThis.clearTimeout = origClearTimeout
  }
})

test('copyTextWithFeedback toggles is-copied on icon-only buttons without overwriting content', async () => {
  const origNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const origSetTimeout = globalThis.setTimeout
  const origClearTimeout = globalThis.clearTimeout
  const timers = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => {} } },
  })
  globalThis.setTimeout = (fn, ms) => {
    const id = timers.length + 1
    timers.push({ id, fn, ms })
    return id
  }
  globalThis.clearTimeout = () => {}

  try {
    const classes = new Set()
    const svg = { tagName: 'svg' }
    const button = {
      dataset: {},
      textContent: '',
      classList: {
        add: c => classes.add(c),
        remove: c => classes.delete(c),
      },
      querySelector: sel => (sel === 'svg' ? svg : null),
    }

    const ok = await copyTextWithFeedback('ssh host', { button, copiedLabel: 'Copied' })
    assert.equal(ok, true)
    assert.equal(classes.has('is-copied'), true)
    assert.equal(button.textContent, '')
    timers[0].fn()
    assert.equal(classes.has('is-copied'), false)
  } finally {
    if (origNav) Object.defineProperty(globalThis, 'navigator', origNav)
    else delete globalThis.navigator
    globalThis.setTimeout = origSetTimeout
    globalThis.clearTimeout = origClearTimeout
  }
})
