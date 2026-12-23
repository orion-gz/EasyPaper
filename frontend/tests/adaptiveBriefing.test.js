import test from 'node:test'
import assert from 'node:assert/strict'

import { adaptiveBriefingSummary, hasAdaptiveBriefing, renderAdaptiveBriefingHtml } from '../src/adaptiveBriefing.js'

const render = (data, options = {}) => renderAdaptiveBriefingHtml({ schema_version: 3, ...data }, { t: key => key.split('.').at(-1), ...options })

test('renders server section titles and supported kinds', () => {
  const data = {
    schema_version: 3,
    headline: 'Overview',
    sections: [
      { id: 'taxonomy', title: '분류 체계', kind: 'bullets', content: '', items: ['A', 'B'] },
      { id: 'terms', title: '용어', kind: 'glossary', content: '', items: [{ term: 'API', definition: 'Interface' }] },
    ],
    suggested_questions: ['왜 그런가?'],
  }
  const html = render(data)
  assert.equal(hasAdaptiveBriefing(data), true)
  assert.match(html, /분류 체계/)
  assert.match(html, /API/)
  assert.match(html, /suggestedQuestions/)
  assert.equal(adaptiveBriefingSummary(data), 'Overview')
})

test('escapes section content and labels', () => {
  const html = renderAdaptiveBriefingHtml({
    schema_version: 3,
    sections: [{ id: 'x', title: '<img>', kind: 'prose', content: '<script>x</script>', items: [] }],
  })
  assert.doesNotMatch(html, /<script>/)
  assert.match(html, /&lt;script&gt;/)
})


test('renders academic book roadmap as title, pages, and focus without raw field labels', () => {
  const html = renderAdaptiveBriefingHtml({
    schema_version: 3,
    sections: [{
      id: 'chapter_roadmap', title: '장별 안내', kind: 'bullets', content: '',
      items: [{ title: 'Chapter 1: Foundations', pages: '1–32', focus: '인터넷의 기본 구조' }],
    }],
  })
  assert.match(html, /Chapter 1: Foundations/)
  assert.match(html, /1–32/)
  assert.match(html, /인터넷의 기본 구조/)
  assert.doesNotMatch(html, />title</)
  assert.doesNotMatch(html, />focus</)
})

test('renders markdown bold and LaTeX in section content instead of raw text', () => {
  const html = renderAdaptiveBriefingHtml({
    schema_version: 3,
    sections: [{ id: 'x', title: 'T', kind: 'prose', content: '**핵심** $x^2$', items: [] }],
  })
  assert.match(html, /<strong>핵심<\/strong>/)
  assert.match(html, /data-formula="x%5E2"/)
  assert.doesNotMatch(html, /\$x\^2\$<\/div>/)
})

test('page references become links only for pages the document has', () => {
  const html = render({ sections: [
    { id: 'x', kind: 'prose', content: 'Fast [p.4], small [pp.2-3], wrong [p.99].' },
    { id: 'y', kind: 'triples', items: [{ hypothesis: 'H [p.1]', method: 'M', result: 'R' }] },
  ] }, { totalPages: 9 })
  assert.match(html, /<button[^>]*data-page-citation="4"/)
  assert.match(html, /data-page-citation="2" data-page-citation-end="3"/)
  assert.match(html, /data-page-citation="1"/)
  assert.doesNotMatch(html, /data-page-citation="99"/)
  assert.match(html, /\[p\.99\]/)
})

test('the steps of a reading path link the pages the briefing was written from', () => {
  const steps = { id: 'reading_path', kind: 'bullets', items: [{ title: 'Table 1', pages: '1, 5-6', focus: 'speed' }] }
  const html = render({ sampled_pages: [1, 2, 5, 6], sections: [steps] }, { totalPages: 9 })
  assert.match(html, /data-page-citation="1"/)
  assert.match(html, /data-page-citation="5" data-page-citation-end="6"/)
  // The printed page numbers of a book are not the pages of its PDF.
  assert.doesNotMatch(render({ sampled_pages: [2, 40], sections: [steps] }, { totalPages: 90 }), /data-page-citation/)
  assert.doesNotMatch(render({ sections: [steps] }, { totalPages: 90 }), /data-page-citation/)
})

test('field names of the model stay off the screen', () => {
  const html = render({ sections: [
    { id: 'flow', kind: 'triples', items: [{ hypothesis: 'H1', method: 'M1', result: 'R1' }] },
    { id: 'other', kind: 'bullets', items: [{ metric_name: 'Latency', value: '3 ms' }, { '용도': '검색' }] },
  ] })
  for (const key of ['hypothesis', 'method', 'result']) assert.match(html, new RegExp(`<strong>${key}</strong>`)) // from t()
  assert.doesNotMatch(html, /metric_name|>value</)
  assert.match(html, /Latency/)
  assert.match(html, /<strong>용도<\/strong> 검색/)
})

test('related papers offer the library first, a lookup second and nothing without a target', () => {
  const html = render({ sections: [{ id: 'related_papers', kind: 'citation_graph', items: [
    { name: 'Mip-NeRF 360', cite: '[12]', relation: 'Quality to beat [p.2]', links: [{ key: '12', doc_id: 'mip' }] },
    { name: 'Points', cite: '', relation: '', links: [{ key: 'kim2021' }, { key: 'lee"2020' }] },
    { name: 'Unknown <b>', cite: '', relation: '', links: [] },
  ] }] }, { totalPages: 9 })
  assert.match(html, /data-brief-doc="mip"[^>]*>inLibrary</)
  assert.doesNotMatch(html, /data-brief-ref="12"/)
  assert.match(html, /data-brief-ref="kim2021"[^>]*>findPaper kim2021</)
  assert.match(html, /data-brief-ref="lee&quot;2020"/)
  assert.match(html, /Unknown &lt;b&gt;/)
  assert.match(html, /data-page-citation="2"/)
  assert.equal(html.match(/<button[^>]*data-brief-/g).length, 3)
})

test('review answers stay folded, last before reading and first after it', () => {
  const data = { headline: 'Top', sections: [
    { id: 'idea', kind: 'prose', content: 'Idea' },
    { id: 'review', kind: 'quiz', title: 'Review', items: [{ question: 'Why?', answer: 'Because [p.3]' }] },
  ] }
  const before = render(data, { totalPages: 9 })
  assert.match(before, /<details[^>]*>\s*<summary[^>]*>Why\?<\/summary>/)
  assert.doesNotMatch(before, /<details[^>]*open/)
  assert.match(before, /reviewHint/)
  assert.ok(before.indexOf('Idea') < before.indexOf('Why?'))
  const after = render(data, { totalPages: 9, finished: true })
  assert.ok(after.indexOf('Why?') < after.indexOf('Idea') && after.indexOf('Top') < after.indexOf('Why?'))
})

test('the reading path comes first until the paper is read', () => {
  const data = { headline: 'Top', sections: [
    { id: 'idea', kind: 'prose', content: 'Idea' },
    { id: 'reading_path', kind: 'bullets', title: 'Path', items: [{ title: 'Table 1', pages: '3', focus: 'speed' }] },
    { id: 'review', kind: 'quiz', title: 'Review', items: [{ question: 'Why?', answer: 'Because' }] },
  ] }
  const order = options => ['Top', 'Idea', 'Table 1', 'Why?']
    .map(text => [render(data, options).indexOf(text), text]).sort(([a], [b]) => a - b).map(([, text]) => text)
  assert.deepEqual(order(), ['Top', 'Table 1', 'Idea', 'Why?'])
  assert.deepEqual(order({ finished: true }), ['Top', 'Why?', 'Idea', 'Table 1'])
})

test('suggested questions are buttons only where they can be asked', () => {
  const data = { sections: [], suggested_questions: ['Is a < b "always"?'] }
  assert.match(render(data, { askable: true }), /<button[^>]*data-brief-question="Is a &lt; b &quot;always&quot;\?"/)
  assert.doesNotMatch(render(data), /<button/)
})
