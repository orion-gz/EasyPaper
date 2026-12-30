// 채팅 말풍선 서식. 예전 뷰어 채팅(main.js)에서 옮겨 와 AI 패널과 비교 채팅이 함께 쓴다.
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { t } from '../i18n.js'
import { icon } from '../icons.js'
import { linkPageCitations } from '../textFormat.js'
import { decorateCodeBlocks } from '../chatCodeBlocks.js'

export function escapeHtml(str) {
  if (str === null || str === undefined) return ''
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** Format live/saved model reasoning text into lightweight, XSS-safe HTML paragraphs. */
export function formatReasoningHtml(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').trim()
  if (!text) return ''
  return text
    .split(/\n{2,}/)
    .map(paragraph => {
      const inline = escapeHtml(paragraph)
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*((?:(?!\*\*)[\s\S])+?)\*\*/g, '<strong>$1</strong>')
        .replace(/\n/g, '<br>')
      return `<p>${inline}</p>`
    })
    .join('')
}

/** Compact elapsed reasoning time label (omitted below 500ms to avoid noisy flicker). */
export function formatReasoningDuration(durationMs, translate) {
  const ms = Number(durationMs) || 0
  if (ms < 500) return ''
  const seconds = ms < 10_000 ? (ms / 1000).toFixed(1) : String(Math.round(ms / 1000))
  return translate ? translate('chat:panel.reasoningSeconds', { seconds }) : t('chat:panel.reasoningSeconds', { seconds })
}

// ── 코드 블록 외부의 볼드체를 <strong> 태그로 미리 변환 ──
function replaceBoldOutsideCode(text) {
  const blocks = text.split(/(```[\s\S]*?```)/g)
  const processedBlocks = blocks.map(block => {
    if (block.startsWith('```') && block.endsWith('```')) {
      return block
    }
    const subBlocks = block.split(/(`[^`\n]+?`)/g)
    const processedSubBlocks = subBlocks.map(subBlock => {
      if (subBlock.startsWith('`') && subBlock.endsWith('`')) {
        return subBlock
      }
      let res = subBlock
      res = res.replace(/\*\*((?:(?!\*\*)[\s\S])+?)\*\*/g, '<strong>$1</strong>')
      res = res.replace(/__((?:(?!__)[\s\S])+?)__/g, '<strong>$1</strong>')
      return res
    })
    return processedSubBlocks.join('')
  })
  return processedBlocks.join('')
}

// 프롬프트 인젝션으로 LLM이 <script>/onerror= 같은 태그를 그대로 재생산해
// same-origin XSS로 이어질 수 있다(세션 쿠키는 HttpOnly라 못 훔쳐도, 로그인된
// 사용자 권한으로 API 키 조회·계정 변경 등을 그대로 수행 가능). 이를 막기 위해
// marked 출력은 반드시 DOMPurify로 한 번 걸러낸 뒤에만 innerHTML에 대입한다.
export function sanitizeMarkedHtml(html) {
  return DOMPurify.sanitize(html)
}

const EVIDENCE_MATH_RE = /\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|(?<!\$)\$[^\$\n]+?\$(?!\$)|\\\([\s\S]*?\\\)/g

export function normalizeEvidenceText(raw) {
  if (raw === null || raw === undefined) return ''
  let text = String(raw).trim()
  if (!text) return ''
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && typeof parsed.translation === 'string') {
        text = parsed.translation.trim()
      }
    } catch {
      const match = text.match(/^\{\s*"translation"\s*:\s*"/)
      if (match) {
        const body = text.slice(match[0].length)
        let out = ''
        for (let i = 0; i < body.length; i += 1) {
          const ch = body[i]
          if (ch === '"') break
          if (ch === '\\') {
            if (i + 1 >= body.length) break
            const next = body[i + 1]
            if (next === 'n') { out += '\n'; i += 1 }
            else if (next === 'r') { out += '\r'; i += 1 }
            else if (next === 't') { out += '\t'; i += 1 }
            else if (next === '"' || next === '\\' || next === '/') { out += next; i += 1 }
            else if (next === 'u' && i + 5 < body.length) {
              const code = parseInt(body.slice(i + 2, i + 6), 16)
              if (!Number.isNaN(code)) { out += String.fromCharCode(code); i += 5 }
              else { out += next; i += 1 }
            } else {
              out += next; i += 1
            }
          } else {
            out += ch
          }
        }
        text = out.trim()
      }
    }
  }
  return text.replace(/\[[sS]\d+(?::[A-Za-z]+)?\]/g, '').trim()
}

export function truncatePreservingLatex(text, maxLen = 360) {
  if (!text || text.length <= maxLen) return text || ''
  let cut = maxLen
  EVIDENCE_MATH_RE.lastIndex = 0
  let match
  while ((match = EVIDENCE_MATH_RE.exec(text)) !== null) {
    const start = match.index
    const end = start + match[0].length
    if (start < cut && end > cut) {
      cut = end <= maxLen + 80 ? end : start
      break
    }
    if (start >= cut) break
  }
  return text.slice(0, cut).trimEnd() + (cut < text.length ? '…' : '')
}

export function formatEvidenceHtml(raw, { maxLen = 360, katex } = {}) {
  const text = truncatePreservingLatex(normalizeEvidenceText(raw), maxLen)
  if (!text) return ''

  const mathBlocks = []
  const pushMath = (formula, display) => {
    const id = mathBlocks.push({ formula: formula.trim(), display }) - 1
    return `EASYPAPEREVIDENCEMATH${id}END`
  }

  let working = text
    .replace(/\$\$([\s\S]*?)\$\$/g, (_, f) => pushMath(f, true))
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, f) => pushMath(f, true))
    .replace(/(?<!\$)\$([^\$\n]+?)\$(?!\$)/g, (_, f) => pushMath(f, false))
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, f) => pushMath(f, false))

  working = working
    .replace(/\\+\*\*/g, '**')
    .replace(/\\+__/g, '__')
    .replace(/\n{3,}/g, '\n\n')

  let html = escapeHtml(working)
    .replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\n\n/g, '<br><br>')
    .replace(/\n/g, '<br>')

  const katexEngine = katex === undefined ? globalThis.window?.katex : katex
  html = html.replace(/EASYPAPEREVIDENCEMATH(\d+)END/g, (placeholder, idText) => {
    const item = mathBlocks[Number(idText)]
    if (!item) return placeholder
    const encodedFormula = encodeURIComponent(item.formula)
    if (katexEngine && typeof katexEngine.renderToString === 'function') {
      try {
        const rendered = katexEngine.renderToString(item.formula, {
          displayMode: item.display,
          throwOnError: false,
          output: 'htmlAndMathml',
        })
        const className = item.display ? 'katex-display-wrap' : 'katex-inline-wrap'
        return `<span class="${className}" data-formula="${encodedFormula}" data-display="${item.display}">${rendered}</span>`
      } catch {
        return `<code class="math-error" data-formula="${encodedFormula}" data-display="${item.display}">${escapeHtml(item.formula)}</code>`
      }
    }
    const delimiter = item.display ? '$$' : '$'
    return `<code class="math-pending" data-formula="${encodedFormula}" data-display="${item.display}">${escapeHtml(delimiter + item.formula + delimiter)}</code>`
  })
  return html
}

export function attachEvidenceToBubble(bubble, evidenceItems = []) {
  if (!bubble || !evidenceItems.length) return
  const byId = new Map(evidenceItems.map(item => [item.evidence_id, item]))
  const byPage = new Map()
  evidenceItems.forEach(item => {
    const page = Number(item.page_num)
    if (!byPage.has(page)) byPage.set(page, [])
    byPage.get(page).push(item)
  })
  const hasExplicitLinks = Boolean(bubble.querySelector("[data-evidence-id]"))
  bubble.querySelectorAll("[data-page-citation]").forEach(button => {
    const page = Number(button.dataset.pageCitation)
    const candidates = byPage.get(page)
    const item = button.dataset.evidenceId ? byId.get(button.dataset.evidenceId)
      : !hasExplicitLinks && candidates?.length === 1 ? candidates[0] : null
    if (!item) return
    button.dataset.evidenceId = item.evidence_id
    if (item.doc_id) button.dataset.docId = item.doc_id
    button.dataset.evidenceQuote = item.quote || ""
    button.dataset.evidenceOccurrence = String(item.occurrence || 1)
    const card = document.createElement("span")
    card.className = "chat-evidence-card"
    const heading = document.createElement("strong")
    heading.className = "chat-evidence-heading"
    heading.textContent = item.section || t("chat:evidence.source")
    const quote = document.createElement("span")
    quote.className = "chat-evidence-text"
    quote.innerHTML = formatEvidenceHtml(item.quote || "")
    card.append(heading, quote)
    if (item.translation_quote) {
      const translationHeading = document.createElement("strong")
      translationHeading.className = "chat-evidence-heading chat-evidence-translation-heading"
      translationHeading.textContent = t("chat:evidence.translation")
      const translation = document.createElement("span")
      translation.className = "chat-evidence-text"
      translation.innerHTML = formatEvidenceHtml(item.translation_quote)
      card.append(translationHeading, translation)
    }
    button.appendChild(card)
  })
}

export function resetEvidenceCardPosition(card) {
  if (!card) return
  card.classList.remove('is-fixed-floating')
  card.style.left = ''
  card.style.top = ''
  card.style.maxWidth = ''
  card.style.maxHeight = ''
}

export function positionEvidenceCard(citation, card) {
  if (!citation || !card) return
  const anchorRect = citation.getBoundingClientRect()
  if (!anchorRect.width && !anchorRect.height) return

  card.classList.add('is-fixed-floating')
  card.style.left = '0px'
  card.style.top = '0px'
  card.style.maxWidth = ''
  card.style.maxHeight = ''

  const origin = card.getBoundingClientRect()
  if (!origin.width && !origin.height) {
    resetEvidenceCardPosition(card)
    return
  }
  card.style.left = '100px'
  const ratio = (card.getBoundingClientRect().left - origin.left) / 100 || 1
  card.style.left = '0px'

  const margin = 8 * ratio
  const gap = 8 * ratio
  const maxViewportWidth = Math.max(180 * ratio, window.innerWidth - margin * 2)
  card.style.maxWidth = `${Math.floor(maxViewportWidth / ratio)}px`

  const cardRect = card.getBoundingClientRect()
  const cardWidth = Math.min(cardRect.width, maxViewportWidth)

  let minLeft = margin
  let maxLeft = Math.max(margin, window.innerWidth - cardWidth - margin)
  const panel = citation.closest('.ai-panel')
  if (panel) {
    const panelRect = panel.getBoundingClientRect()
    if (panelRect.width >= cardWidth + margin * 2) {
      const panelMin = Math.max(margin, panelRect.left + margin)
      const panelMax = Math.min(window.innerWidth - cardWidth - margin, panelRect.right - cardWidth - margin)
      if (panelMin <= panelMax) {
        minLeft = panelMin
        maxLeft = panelMax
      }
    }
  }
  const anchorCenter = anchorRect.left + anchorRect.width / 2
  const left = Math.max(minLeft, Math.min(anchorCenter - cardWidth / 2, maxLeft))

  const topbar = document.querySelector('#tab-workspace .workspace-topnav')
  const topSafe = topbar ? Math.max(margin, topbar.getBoundingClientRect().bottom + margin / 2) : margin
  const spaceAbove = anchorRect.top - gap - topSafe
  const spaceBelow = window.innerHeight - anchorRect.bottom - gap - margin
  const openBelow = spaceAbove < cardRect.height && spaceBelow > spaceAbove
  const availableHeight = Math.max(120 * ratio, openBelow ? spaceBelow : spaceAbove)
  card.style.maxHeight = `${Math.floor(availableHeight / ratio)}px`

  const finalHeight = card.getBoundingClientRect().height
  const top = openBelow
    ? Math.min(window.innerHeight - finalHeight - margin, anchorRect.bottom + gap)
    : Math.max(topSafe, anchorRect.top - gap - finalHeight)

  card.style.left = `${(left - origin.left) / ratio}px`
  card.style.top = `${(top - origin.top) / ratio}px`
}

export function bindEvidenceCardPositioning(messagesEl) {
  if (!messagesEl) return () => {}
  let activeCitation = null

  const update = citation => {
    const card = citation?.querySelector('.chat-evidence-card')
    if (!citation || !card) return
    activeCitation = citation
    positionEvidenceCard(citation, card)
  }

  const onEnter = event => {
    const citation = event.target?.closest?.('.chat-page-citation')
    if (citation && messagesEl.contains(citation)) update(citation)
  }

  const onLeave = event => {
    if (!activeCitation) return
    const next = event.relatedTarget
    if (next && activeCitation.contains(next)) return
    activeCitation = null
  }

  const onReposition = () => {
    if (!activeCitation) return
    if (!activeCitation.isConnected || !activeCitation.matches(':hover, :focus-visible')) {
      activeCitation = null
      return
    }
    const card = activeCitation.querySelector('.chat-evidence-card')
    if (card) positionEvidenceCard(activeCitation, card)
  }

  messagesEl.addEventListener('mouseover', onEnter)
  messagesEl.addEventListener('focusin', onEnter)
  messagesEl.addEventListener('mouseout', onLeave)
  messagesEl.addEventListener('focusout', onLeave)
  messagesEl.addEventListener('scroll', onReposition, { passive: true })
  window.addEventListener('resize', onReposition)

  return () => {
    messagesEl.removeEventListener('mouseover', onEnter)
    messagesEl.removeEventListener('focusin', onEnter)
    messagesEl.removeEventListener('mouseout', onLeave)
    messagesEl.removeEventListener('focusout', onLeave)
    messagesEl.removeEventListener('scroll', onReposition)
    window.removeEventListener('resize', onReposition)
    activeCitation = null
  }
}

export function renderVerificationBadge(messageElement, verification) {
  if (!messageElement || !verification) return
  const badge = document.createElement("div")
  const hasRisk = Array.isArray(verification.risks) && verification.risks.length > 0
  const linked = messageElement.querySelector('.chat-page-citation[data-evidence-quote]:not([data-evidence-quote=""])')
  if (!hasRisk && !linked) return
  badge.className = "chat-verification-badge " + (hasRisk ? "risk" : "verified")
  badge.textContent = hasRisk
    ? t("chat:evidence.risk", { count: verification.risks.length })
    : t("chat:evidence.verified")
  messageElement.appendChild(badge)
}

const MEMORY_KINDS = {
  brief: () => t('chat:memory.brief'),
  summary: () => t('chat:memory.summary'),
  code: () => t('chat:memory.code'),
  whiteboard: () => t('chat:memory.whiteboard'),
  memo: () => t('chat:memory.memo'),
  question: () => t('chat:memory.question'),
}

/** What the AI looked up for this answer: papers and boards as links, each with the kinds of what was found there. */
export function renderMemorySources(messageElement, sources) {
  if (!sources?.length) return
  const line = document.createElement('div')
  line.className = 'chat-memory-sources'
  line.append(`${t('chat:memory.sources')} `)
  sources.forEach(({ id, kind, title, found }, index) => {
    if (index) line.append(', ')
    if (kind === 'other') { line.append(t('chat:memory.otherChats')); return }
    const link = document.createElement('a')
    link.className = 'chat-memory-link'  // without a class it gets the theme's link color, too dim at this size
    link.href = (kind === 'board' ? '#whiteboard?board=' : '#viewer?id=') + encodeURIComponent(id)
    link.textContent = title
    line.append(link, ` (${found.map(name => MEMORY_KINDS[name]?.() || name).join(', ')})`)
  })
  messageElement.append(line)
}

/** Without `totalPages` (an answer about several documents) only citations backed by `evidence` become links. */
export function formatChatHtml(text, { totalPages = 0, verification = null, evidence = [] } = {}) {
  if (!text) return ''

  // 0. 문장 정렬용 태그([S0], [S1] 등) 제거
  let marker = 'EASYPAPERCITATION'
  while (text.includes(marker)) marker += 'X'
  const linkedCitations = []
  if (verification?.citation_links) {
    const chars = Array.from(text)
    for (const [offset, id] of Object.entries(verification.citation_links)) {
      const start = Number(offset)
      const citation = chars.slice(start, start + 24).join('').match(/^\[p\.\d+\]/)?.[0]
      if (!citation || !/^[A-Za-z0-9_-]+$/.test(id)) continue
      const index = linkedCitations.push({ citation, id }) - 1
      chars[start] = `${marker}${index}END`
      chars.fill('', start + 1, start + citation.length)
    }
    text = chars.join('')
  }
  let t = text.replace(/\[[sS]\d+\]/g, '')

  const mathBlocks = []

  // 1. 블록 수식: $$...$$
  t = t.replace(/\$\$([\s\S]*?)\$\$/g, (_, f) => {
    const id = mathBlocks.length; mathBlocks.push({ formula: f.trim(), display: true })
    return `MATHBLOCK${id}`
  })
  // 2. 블록 수식: \[...\]
  t = t.replace(/\\\[([\s\S]*?)\\\]/g, (_, f) => {
    const id = mathBlocks.length; mathBlocks.push({ formula: f.trim(), display: true })
    return `MATHBLOCK${id}`
  })
  // 3. 인라인: $...$
  t = t.replace(/(?<!\$)\$([^\$\n]+?)\$(?!\$)/g, (_, f) => {
    const id = mathBlocks.length; mathBlocks.push({ formula: f.trim(), display: false })
    return `MATHBLOCK${id}`
  })
  // 4. 인라인: \(...\)
  t = t.replace(/\\\(([\s\S]*?)\\\)/g, (_, f) => {
    const id = mathBlocks.length; mathBlocks.push({ formula: f.trim(), display: false })
    return `MATHBLOCK${id}`
  })

  // 4.3. 이스케이프된 볼드체 기호(\**, \__) 복원
  t = t.replace(/\\+\*\*/g, '**')
  t = t.replace(/\\+__/g, '__')

  // 4.5. 볼드체 기호(**, __) 내부의 불필요한 앞뒤 공백 제거
  t = t.replace(/\*\*\s*([\s\S]*?)\s*\*\*/g, '**$1**')
  t = t.replace(/__\s*([\s\S]*?)\s*__/g, '__$1__')

  // 4.7. 코드 블록 외부의 볼드체를 <strong> 태그로 미리 변환 (문장 부호 경계 파싱 버그 극복)
  t = replaceBoldOutsideCode(t)

  // 5. 마크다운 렌더링 (marked 사용)
  let html = ''
  if (marked && typeof marked.parse === 'function') {
    html = marked.parse(t)
  } else {
    html = t.replace(/\n\n/g, '<br><br>').replace(/\n/g, '<br>')
  }

  // 5.5. AI가 생성한(신뢰할 수 없는) 텍스트이므로 innerHTML에 꽂기 전에 반드시 살균
  html = sanitizeMarkedHtml(html)

  // 6. 수식 플레이스홀더 복원
  html = html.replace(/MATHBLOCK(\d+)/g, (_, idStr) => {
    const item = mathBlocks[parseInt(idStr)]
    if (!item) return _
    if (window.katex) {
      try {
        const r = window.katex.renderToString(item.formula, { displayMode: item.display, throwOnError: false, output: 'htmlAndMathml' })
        if (item.display) {
          return `<div class="katex-display-wrap" data-formula="${encodeURIComponent(item.formula)}" data-display="true">${r}</div>`
        } else {
          return `<span class="katex-inline-wrap" data-formula="${encodeURIComponent(item.formula)}" data-display="false">${r}</span>`
        }
      } catch (e) {
        return `<code class="math-error" data-formula="${encodeURIComponent(item.formula)}" data-display="${item.display}">${escapeHtml(item.formula)}</code>`
      }
    }
    const delim = item.display ? '$$' : '$'
    return `<code class="math-pending" data-formula="${encodeURIComponent(item.formula)}" data-display="${item.display}">${escapeHtml(delim + item.formula + delim)}</code>`
  })

  // sanitizer를 통과한 뒤 숫자로 검증한 단일·범위 페이지 근거만 링크한다.
  html = linkPageCitations(html, totalPages)
  if (linkedCitations.length) {
    html = html.replace(new RegExp(`${marker}(\\d+)END`, 'g'), (_, index) => {
      const { citation, id } = linkedCitations[Number(index)]
      const known = evidence.some(item => item.evidence_id === id)
      return linkPageCitations(citation, totalPages || (known ? Number.MAX_SAFE_INTEGER : 0), id)
    })
  }
  return decorateCodeBlocks(html)
}

/** imageSrc(quoteId)는 인용 이미지 URL을 돌려준다(로컬 보관본 또는 서버 경로). */
export function formatUserChatHtml(content, { imageSrc } = {}) {
  if (!content) return ''

  const quotedTextPayload = parseQuotedTextChatPayload(content)
  if (quotedTextPayload) {
    return `<div class="message-quote"><span class="quote-symbol">❝</span><span class="quote-body">${escapeHtml(quotedTextPayload.quote)}</span></div><div class="message-text">${escapeHtml(quotedTextPayload.question)}</div>`
  }

  if (content.startsWith('[인용된 이미지')) {
    const marker = ']\n\n질문:\n'
    const markerIdx = content.indexOf(marker)
    if (markerIdx !== -1) {
      let pageInfo = content.substring(1, markerIdx)
      const questionText = content.substring(markerIdx + marker.length)

      // "(Page N)|quoteId" 형태면 quoteId로 먼저 로컬(같은 브라우저)에 저장해둔
      // 실제 이미지를 복원하고, 없으면(다른 기기/브라우저에서 열람 중) 서버
      // (문서별 디렉터리)에 저장된 이미지를 대신 요청한다 - 그마저도 없으면
      // (옛 형식이거나 저장에 실패했던 경우) onerror가 기존과 동일한 텍스트
      // placeholder로 자연스럽게 대체한다.
      let imgSrc = null
      const sepIdx = pageInfo.lastIndexOf('|')
      if (sepIdx !== -1) {
        const quoteId = pageInfo.substring(sepIdx + 1)
        pageInfo = pageInfo.substring(0, sepIdx)
        imgSrc = imageSrc?.(quoteId) || null
      }

      const pageMatch = pageInfo.match(/\(Page (\d+)\)/)
      const fallbackLabel = pageMatch
        ? t('chat:quote.imageFallback', { page: pageMatch[1], fallback: `Quoted image (Page ${pageMatch[1]})` })
        : t('chat:quote.imageFallbackNoPage', { fallback: 'Quoted image' })

      const quoteBodyHtml = imgSrc
        ? `<img class="message-quote-img" src="${imgSrc}" alt="${escapeHtml(fallbackLabel)}" onerror="${escapeHtml(`window.__quoteImgFallback(this, ${JSON.stringify(fallbackLabel)})`)}" />`
        : `<span class="quote-body" style="font-size: 11px; opacity: 0.85;">${icon('image', 12, 'style="vertical-align:-2px;margin-right:2px"')}${escapeHtml(fallbackLabel)}</span>`
      return `<div class="message-quote"><span class="quote-symbol">❝</span>${quoteBodyHtml}</div><div class="message-text">${escapeHtml(questionText)}</div>`
    }
  }

  return escapeHtml(content)
}

// 새 형식은 메모를 원래 본문 선택 범위에 다시 연결할 수 있도록 페이지와 VTM
// 문자 범위를 함께 저장한다. 메타데이터가 없는 기존 채팅도 계속 렌더링한다.
export function parseQuotedTextChatPayload(content) {
  if (!content || !content.startsWith('[인용된 본문 내용')) return null
  const marker = '\n\n[질문]:\n'
  const markerIdx = content.indexOf(marker)
  if (markerIdx === -1) return null
  const headerEnd = content.indexOf('\n')
  if (headerEnd === -1 || headerEnd > markerIdx) return null
  const header = content.substring(0, headerEnd)
  const locationMatch = header.match(/\(Page (\d+), chars (\d+)-(\d+)\)/)
  const quoteSection = content.substring(headerEnd + 1, markerIdx)
  const quote = quoteSection.startsWith('"') && quoteSection.endsWith('"')
    ? quoteSection.slice(1, -1)
    : quoteSection
  return {
    quote,
    question: content.substring(markerIdx + marker.length),
    pageNum: locationMatch ? Number(locationMatch[1]) : null,
    charStart: locationMatch ? Number(locationMatch[2]) : null,
    charEnd: locationMatch ? Number(locationMatch[3]) : null,
  }
}

/** 서버가 저장하고 parseQuotedTextChatPayload가 다시 읽는 본문 인용 형식. */
export function buildQuotedTextPayload({ quote, question, pageNum, charStart, charEnd }) {
  const hasLocation = Number.isInteger(pageNum) && pageNum > 0
    && Number.isInteger(charStart) && Number.isInteger(charEnd) && charStart < charEnd
  const location = hasLocation ? ` (Page ${pageNum}, chars ${charStart}-${charEnd})` : ''
  return `[인용된 본문 내용${location}]:\n"${quote}"\n\n[질문]:\n${question}`
}

export function buildQuotedImagePayload({ page, quoteId, question }) {
  return `[인용된 이미지 (Page ${page})|${quoteId}]\n\n질문:\n${question}`
}

// PDF 원문/번역문/AI 답변에서 마우스로 드래그 선택한 텍스트를 추출한다.
// selection.toString()을 그대로 쓰면, 선택 영역에 KaTeX 수식이 포함될 때
// 문제가 있다 - KaTeX는 렌더링용 시각 트리(.katex-html)와 스크린리더용
// MathML 트리(.katex-mathml)를 함께 렌더링하는데(output: 'htmlAndMathml'),
// .katex-mathml은 화면에는 안 보이도록 클립 처리만 되어 있을 뿐 실제로는
// 선택 영역에 그대로 포함된다. 그 결과 selection.toString()이 두 트리의
// 텍스트를 이어 붙여 "3\n×\n3\n×\n33×3×3"처럼 수식이 중복되고, 게다가
// KaTeX 시각 트리 자체가 여러 개의 인접한 inline-block 상자로 이루어져
// 있어서 토큰 사이에 줄바꿈까지 끼어든다. 선택 영역을 복제한 뒤
// .katex-mathml만 제거하고 textContent로 읽으면 두 문제 모두 없어진다
// (실측 확인됨). pdf.js 텍스트 레이어는 단어 사이에 실제 공백 문자를
// 넣어두므로 일반 텍스트 선택에는 영향이 없다.
export function extractSelectionText(selection) {
  if (!selection || selection.rangeCount === 0) return ''
  const parts = []
  for (let i = 0; i < selection.rangeCount; i++) {
    const frag = selection.getRangeAt(i).cloneContents()
    frag.querySelectorAll('.katex-mathml').forEach(el => el.remove())
    parts.push(frag.textContent)
  }
  return parts.join('')
}
