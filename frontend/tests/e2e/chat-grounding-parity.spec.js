import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

const documentRecord = {
  id: 'grounded-chat-doc', filename: 'grounded.pdf', total_pages: 1,
  created_at: '2026-01-01T00:00:00Z', metadata: { title: 'Grounded Paper' },
  translated_pages: [], document_mode: 'research', document_type: 'research_paper',
  source_language: 'en', detected_source_language: 'en', preferred_target_language: 'ko',
  processing_policy: 'inherit', content_revision: 1,
}

function sse(frames) {
  return frames.map(([name, payload]) =>
    'event: ' + name + '\ndata: ' + JSON.stringify(payload) + '\n\n'
  ).join('')
}

test('standalone chat renders evidence and retries one failed question without duplication', async ({ page }) => {
  await mockBaseRoutes(page, { documents: [documentRecord] })
  await page.route('**/api/library/grounded-chat-doc/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  const conversation = { id: 'conv-g', kind: 'document', target: documentRecord.id, target_label: 'Grounded Paper', title: 'Saved', legacy: 0, created_at: documentRecord.created_at }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { conversation, messages: [
      { id: 1, role: 'user', content: 'saved question', stale: false },
      {
        id: 2, role: 'assistant', content: 'Saved answer [p.1]', stale: false,
        evidence: [{ evidence_id: 'ev_saved', page_num: 1, section: 'Saved', quote: 'Saved source.', occurrence: 1 }],
        verification: { status: 'verified_structure', risks: [] },
      },
    ] } })
    : route.fulfill({ json: { conversations: [conversation] } }))

  const requests = []
  let failedOnce = false
  await page.route('**/api/chat/stream', async route => {
    const body = route.request().postDataJSON()
    requests.push(body)
    const question = body.messages.at(-1)?.content
    if (question === 'fail once' && !failedOnce) {
      failedOnce = true
      return route.fulfill({
        status: 200, contentType: 'text/event-stream',
        body: sse([
          ['context', { mode: 'standalone', page_num: null, visual_included: false }],
          ['error', { code: 'chat_stream_failed', message: 'temporary failure' }],
          ['done', { failed: true }],
        ]),
      })
    }
    const answer = question === 'fail once' ? 'Recovered answer [p.1]' : 'Grounded answer [p.1]'
    return route.fulfill({
      status: 200, contentType: 'text/event-stream',
      body: sse([
        ['context', { mode: 'standalone', page_num: null, visual_included: false }],
        ['answer', { delta: answer }],
        ['evidence', { items: [{
          evidence_id: 'ev_grounded', page_num: 1, section: 'Results',
          quote: 'Grounded source quote.', translation_quote: '근거 원문 번역.', occurrence: 1,
        }] }],
        ['verification', { status: 'verified_structure', risks: [] }],
        ['done', { answer_message_id: 7 }],
      ]),
    })
  })

  await gotoApp(page)
  await page.click('.sidebar-nav-item[data-page="chats"]')
  await page.click('#page-chats .aic-row')
  await expect(page.locator('#ai-panel-inline')).toBeVisible()
  await expect(page.locator('#ai-panel-inline-messages [data-evidence-id="ev_saved"]')).toBeVisible()
  await expect(page.locator('#ai-panel-inline-messages .chat-verification-badge').first()).toBeVisible()

  await page.fill('#ai-panel-inline-input', 'ground this')
  await page.click('#ai-panel-inline-send')
  const citation = page.locator('#ai-panel-inline-messages [data-page-citation="1"]').last()
  await expect(citation).toBeVisible()
  await expect(citation.locator('.chat-evidence-card')).toHaveCount(1)
  await expect(page.locator('#ai-panel-inline-messages .chat-verification-badge').last()).toBeVisible()
  expect(requests[0].screen_context).toEqual({ mode: 'standalone', include_visual: false })
  expect(requests[0].current_page).toBeUndefined()
  expect(requests[0].selected_text).toBeUndefined()

  await page.locator('#ai-panel-inline-messages .chat-message.assistant .msg-action-btn', { hasText: '근거 검증' }).last().click()
  await expect.poll(() => requests.length).toBe(2)
  expect(requests[1].verify_evidence).toBe(true)
  expect(requests[1].messages.at(-1).content).toContain('Grounded answer [p.1]')
  expect(requests[1].messages.at(-1).content).not.toBe('직전 답변의 근거를 검증해줘.')

  await page.fill('#ai-panel-inline-input', 'fail once')
  await page.click('#ai-panel-inline-send')
  const retry = page.locator('#ai-panel-inline-messages .chat-retry-message-btn')
  await expect(retry).toBeVisible()
  await retry.click()
  await expect(page.locator('#ai-panel-inline-messages .message-bubble').filter({ hasText: 'Recovered answer' })).toBeVisible()
  const retriedBody = requests.at(-1)
  expect(retriedBody.messages.filter(message => message.role === 'user' && message.content === 'fail once')).toHaveLength(1)

  await citation.click()
  await expect.poll(() => new URL(page.url()).hash).toContain('#viewer?id=grounded-chat-doc&page=1')
  expect(new URL(page.url()).hash).toContain('quote=Grounded+source+quote.')
})

test('global AI panel evidence hover card stays unclipped at left, right, top, and narrow widths', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockBaseRoutes(page, { documents: [documentRecord] })
  await page.route('**/api/library/grounded-chat-doc/pdf', route => route.fulfill({
    status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A,
  }))
  const conversation = {
    id: 'conv-ev-clip', kind: 'document', target: documentRecord.id,
    target_label: 'Grounded Paper', title: 'Evidence hover test', legacy: 0,
    created_at: documentRecord.created_at,
  }
  const evidenceItem = {
    evidence_id: 'ev_clip',
    page_num: 1,
    section: 'Page 1',
    quote: 'Decoding human brain activity into natural language from functional MRI (fMRI) scales as $O(TL)$ in cross-attention layers.',
    translation_quote: '{"translation": "BIT-LLM: 기능적 자기공명영상\\n\\nChae Lynn $\\\\mathbf { K i m } ^ { 1 }$ Ji Yun Park\\n\\n강력한 사전 학습된 언어 사전 (pre-trained language pri',
    occurrence: 1,
  }
  await page.route('**/api/conversations**', route => new URL(route.request().url()).pathname.endsWith('/messages')
    ? route.fulfill({ json: { conversation, messages: [
      { id: 1, role: 'user', content: '이건 약간 캐시처럼 사용한다는 말인가?', stale: false },
      {
        id: 2, role: 'assistant', stale: false,
        content: '[p.1] 왼쪽 시작 근거입니다.\n\n- 아주 긴 설명 문장의 오른쪽 끝부분에도 근거 인용이 위치할 수 있으며 화면 밖으로 잘리면 안 됩니다 [p.1]\n\n- 아래쪽 중간 문장의 근거입니다 [p.1]',
        evidence: [evidenceItem],
        verification: { status: 'verified_structure', risks: [] },
      },
    ] } })
    : route.fulfill({ json: { conversations: [conversation] } }))

  await gotoApp(page)
  await page.evaluate(() => { location.hash = '#viewer?id=grounded-chat-doc' })
  await expect(page.locator('.workspace-document-frame:not([hidden])').contentFrame().locator('#document-find')).toBeVisible({ timeout: 20000 })
  await page.locator('#ai-panel-toggle').click()
  await expect(page.locator('#ai-panel')).toBeVisible()

  const citations = page.locator('#ai-panel-messages .chat-page-citation')
  await expect(citations).toHaveCount(3)

  const measureHovered = async (locator) => {
    await locator.hover()
    return locator.evaluate(btn => {
      const card = btn.querySelector('.chat-evidence-card')
      const panel = btn.closest('.ai-panel')
      const msg = btn.closest('.chat-message')
      const cardRect = card.getBoundingClientRect()
      const panelRect = panel.getBoundingClientRect()
      return {
        position: getComputedStyle(card).position,
        msgTransform: getComputedStyle(msg).transform,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        panelRect: { left: panelRect.left, right: panelRect.right, width: panelRect.width },
        cardRect: { left: cardRect.left, right: cardRect.right, top: cardRect.top, bottom: cardRect.bottom, width: cardRect.width, height: cardRect.height },
      }
    })
  }

  for (let i = 0; i < 3; i++) {
    const g = await measureHovered(citations.nth(i))
    expect(g.position).toBe('fixed')
    expect(g.msgTransform).toBe('none')
    expect(g.cardRect.width).toBeGreaterThan(250)
    expect(g.cardRect.left).toBeGreaterThanOrEqual(g.panelRect.left)
    expect(g.cardRect.right).toBeLessThanOrEqual(g.panelRect.right)
    expect(g.cardRect.top).toBeGreaterThanOrEqual(0)
    expect(g.cardRect.bottom).toBeLessThanOrEqual(g.viewport.height)
  }

  // Leaving a citation must not replay the message entrance animation, which looks like a refresh.
  const message = page.locator('#ai-panel-messages .chat-message.assistant')
  await message.evaluate(async el => {
    await Promise.all(el.getAnimations().map(animation => animation.finished))
    el.dataset.replays = '0'
    el.addEventListener('animationstart', event => {
      if (event.target === el) el.dataset.replays = String(Number(el.dataset.replays) + 1)
    })
  })
  for (let i = 0; i < 2; i++) {
    await citations.first().hover()
    await expect(citations.first().locator('.chat-evidence-card')).toBeVisible()
    await page.mouse.move(5, 5)
    await expect(citations.first().locator('.chat-evidence-card')).toBeHidden()
    await message.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  await expect(message).toHaveAttribute('data-replays', '0')
  await citations.first().hover()

  // Verify LaTeX formulas render properly via KaTeX inside the evidence card
  // and legacy truncated JSON translation wrappers are unwrapped cleanly.
  const latexState = await citations.first().evaluate(btn => {
    const card = btn.querySelector('.chat-evidence-card')
    const katexNodes = [...card.querySelectorAll('.katex')]
    const baseDisplay = card.querySelector('.katex .base')
      ? getComputedStyle(card.querySelector('.katex .base')).display
      : null
    const clone = card.cloneNode(true)
    clone.querySelectorAll('.katex-mathml').forEach(el => el.remove())
    return {
      katexCount: katexNodes.length,
      baseDisplay,
      text: clone.textContent || '',
    }
  })
  expect(latexState.katexCount).toBeGreaterThanOrEqual(2)
  expect(latexState.baseDisplay).not.toBe('block')
  expect(latexState.text).not.toContain('"translation"')
  expect(latexState.text).not.toContain('\\mathbf')
  expect(latexState.text).not.toContain('\\n')

  // Narrower AI panel (280px < 320px card): card floats over viewport without clipping.
  await page.evaluate(() => { document.body.style.setProperty('--ai-panel-width', '280px') })
  const narrow = await measureHovered(citations.first())
  expect(narrow.position).toBe('fixed')
  expect(narrow.cardRect.width).toBeGreaterThan(300)
  expect(narrow.cardRect.left).toBeGreaterThanOrEqual(0)
  expect(narrow.cardRect.right).toBeLessThanOrEqual(narrow.viewport.width)
  expect(narrow.cardRect.top).toBeGreaterThanOrEqual(0)
  expect(narrow.cardRect.bottom).toBeLessThanOrEqual(narrow.viewport.height)
})
