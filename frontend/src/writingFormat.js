import { formatCiteCommand } from './citationCopy.js'

const LATEX_ESCAPES = {
  '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', '$': '\\$', '&': '\\&', '%': '\\%', '#': '\\#', '_': '\\_',
  '~': '\\textasciitilde{}', '^': '\\textasciicircum{}',
}
export const escapeLatex = text => String(text).replace(/[\\{}$&%#_~^]/g, ch => LATEX_ESCAPES[ch])

const FORMATS = {
  latex: { text: escapeLatex, cite: keys => `~${formatCiteCommand(keys)}` },
  markdown: { text: text => text.replace(/([\\`*_[\]<>])/g, '\\$1'), cite: keys => ` [${keys.map(key => `@${key}`).join('; ')}]` },
}

/** The distinct papers behind a sentence, in the order of its evidence. */
const citedDocs = sentence => [...new Set(sentence.evidence.map(source => source.doc_id))]

/** Sentences of a draft grouped into its paragraphs. */
export function draftParagraphs(sentences) {
  const paragraphs = new Map()
  for (const sentence of sentences) {
    if (!paragraphs.has(sentence.paragraph)) paragraphs.set(sentence.paragraph, [])
    paragraphs.get(sentence.paragraph).push(sentence)
  }
  return [...paragraphs.values()]
}

/** A sentence with its citation in front of the closing punctuation. */
export function formatSentence(sentence, citekeys, { text, cite }) {
  const [, body, end] = sentence.text.match(/^(.*?)([.!?。！？]*)$/s)
  const keys = citedDocs(sentence).map(id => citekeys[id]).filter(Boolean)
  return text(body) + (keys.length ? cite(keys) : '') + end
}

/** A draft as text to paste. */
export const formatDraft = (sentences, citekeys, format) => draftParagraphs(sentences)
  .map(paragraph => paragraph.map(sentence => formatSentence(sentence, citekeys, FORMATS[format])).join(' ')).join('\n\n')
