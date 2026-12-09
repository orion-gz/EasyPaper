import { test, expect } from '@playwright/test'
import { activeReader, evaluateReader, mockBaseRoutes, gotoApp, openAiPanel, askAiPanel, aiPanelAnswer, SAMPLE_PDF_A } from './helpers.js'

// Saved history belongs to a conversation; the panel reopens the one last shown for the paper.
async function seedConversation(page, messages) {
  const conversation = { id: 'conv-a', kind: 'document', target: 'doc-A', target_label: 'Document A', title: 'Saved', legacy: 0, created_at: '2026-12-01T00:00:00Z' }
  await page.route('**/api/conversations**', route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/messages')) return route.fulfill({ json: { conversation, messages } })
    return route.fulfill({ json: { conversations: [conversation] } })
  })
  await page.addInitScript(() => localStorage.setItem('easypaper_ai_panel_last', JSON.stringify({ 'document:doc-A': 'conv-a' })))
}


// AI 채팅 답변에서 텍스트를 선택하면 "Ask AI"로 후속 질문을 인용할 수 있어야 한다
// (PDF/번역본 인용 기능을 채팅 답변에도 확장한 기능의 회귀 테스트)
test('AI 채팅 답변 텍스트를 선택하면 Ask AI로 인용할 수 있다', async ({ page }) => {
  const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docA] })
  const chatRequests = []

  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/chat/stream', async route => {
    chatRequests.push(await route.request().postDataJSON())
    return route.fulfill({ status: 200, contentType: 'text/plain', body: '트랜스포머 아키텍처는 셀프 어텐션 메커니즘을 핵심으로 사용하는 딥러닝 모델입니다.' })
  })

  await gotoApp(page)
  await openAiPanel(page, 'doc-A')
  await askAiPanel(page, '트랜스포머 아키텍처가 뭐야?')
  const bubble = aiPanelAnswer(page)
  await expect(bubble).toContainText('셀프 어텐션')

  const selected = await bubble.evaluate(node => {
    const target = '셀프 어텐션'
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let text
    while ((text = walker.nextNode())) {
      const start = text.textContent.indexOf(target)
      if (start === -1) continue
      const range = document.createRange()
      range.setStart(text, start)
      range.setEnd(text, start + target.length)
      window.getSelection().removeAllRanges()
      window.getSelection().addRange(range)
      return window.getSelection().toString()
    }
    return null
  })
  expect(selected).toBe('셀프 어텐션')
  await bubble.dispatchEvent('mouseup', { bubbles: true })

  await page.locator('.ai-panel-ask-selection').click()
  await expect(page.locator('#ai-panel-chips .ai-panel-quote')).toHaveText('셀프 어텐션')

  await askAiPanel(page, '이 부분을 더 설명해줘')
  await expect.poll(() => chatRequests.length).toBe(2)

  expect(chatRequests[1].selected_text).toBeUndefined()
  expect(chatRequests[1].messages.at(-1).content).toContain('셀프 어텐션')
})

// 사용자 자신이 보낸 메시지는 인용 대상에서 제외되어야 한다
test('사용자 자신의 채팅 메시지는 Ask AI 인용 대상이 아니다', async ({ page }) => {
  const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/chat/stream', route =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: '답변입니다.' }))

  await gotoApp(page)
  await openAiPanel(page, 'doc-A')
  await askAiPanel(page, '이것은 사용자 질문 텍스트')
  await expect(aiPanelAnswer(page)).toContainText('답변입니다.')

  const userBubble = page.locator('#ai-panel-messages .chat-message.user .message-bubble')
  await userBubble.evaluate(bubble => {
    const range = document.createRange()
    range.selectNodeContents(bubble)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
  })
  await userBubble.dispatchEvent('mouseup', { bubbles: true })
  await page.waitForTimeout(300)

  // 사용자 메시지 선택으로는 Ask AI 버튼이 뜨지 않아야 한다
  await expect(page.locator('.ai-panel-ask-selection')).toBeHidden()
  await expect(page.locator('#selection-menu:not(.hidden)')).toHaveCount(0)
})

// 발생하던 회귀 테스트
test('수식이 포함된 답변을 인용하면 중복이나 줄바꿈 없이 깨끗한 텍스트로 인용된다', async ({ page }) => {
  const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/chat/stream', route =>
    route.fulfill({ status: 200, contentType: 'text/plain', body: '이 값은 $3 \\times 3 \\times 3$ 크기입니다.' }))

  await gotoApp(page)
  await openAiPanel(page, 'doc-A')
  await askAiPanel(page, '크기가 뭐야?')
  const bubble = aiPanelAnswer(page)
  // 수식이 실제로 KaTeX로 렌더링됐는지(katex-mathml이 존재하는지) 확인 -
  // 렌더링 자체가 안 됐다면 이 테스트는 애초에 버그를 재현하지 못한다
  await expect(bubble.locator('.katex-mathml').first()).toBeAttached()

  await bubble.evaluate(node => {
    const range = document.createRange()
    range.selectNodeContents(node)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
  })
  await bubble.dispatchEvent('mouseup', { bubbles: true })
  await page.locator('.ai-panel-ask-selection').click()

  await expect(page.locator('#ai-panel-chips .ai-panel-quote')).toHaveText('이 값은 3×3×3 크기입니다.')
})

// 이미지 인용 메시지는 채팅 히스토리(백엔드 DB)에 텍스트 placeholder만
// 저장되고 실제 이미지는 저장되지 않는다 - 새로고침/재접속 후 히스토리를
// 다시 불러오면 인용했던 이미지가 사라지고 placeholder 텍스트만 남던 회귀 테스트.
// 실제 이미지는 로컬 스토리지에 별도 보관되므로, 같은 브라우저에서 이전에
// 저장해둔 이미지가 있으면 히스토리 렌더링 시 복원되어야 한다.
test('새로고침 후에도 로컬에 저장된 인용 이미지가 채팅 히스토리에 복원된다', async ({ page }) => {
  const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))

  const fakeImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const quoteId = 'qimg_1700000000000_ab12cd'
  await seedConversation(page, [
    { id: 1, role: 'user', content: `[인용된 이미지 (Page 2)|${quoteId}]\n\n질문:\n이 그림이 뭐야?` },
    { id: 2, role: 'assistant', content: '이 그림은 실험 결과 그래프입니다.' },
  ])

  await gotoApp(page)
  // 이전 세션에서 이미 이 브라우저에 저장해둔 인용 이미지를 시뮬레이션
  await page.evaluate(({ quoteId, fakeImg }) => {
    localStorage.setItem('easypaper_chat_quote_images_doc-A', JSON.stringify({ [quoteId]: fakeImg }))
  }, { quoteId, fakeImg })
  await openAiPanel(page, 'doc-A')

  const quoteImg = page.locator('#ai-panel-messages .chat-message.user .message-quote-img')
  await expect(quoteImg).toHaveCount(1)
  await expect(quoteImg).toHaveAttribute('src', fakeImg)
})

// 반대로 로컬 스토리지에 해당 이미지가 없으면(다른 기기/브라우저 등) 기존과
// 동일하게 텍스트 placeholder로 안전하게 대체되어야 한다(깨지지 않아야 함)
test('로컬에 저장된 인용 이미지가 없으면 텍스트 placeholder로 대체된다', async ({ page }) => {
  const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await page.route('**/api/library/doc-A/chat-image/**', route => route.fulfill({ status: 404, body: '' }))
  await seedConversation(page, [
    { id: 1, role: 'user', content: '[인용된 이미지 (Page 2)|qimg_missing]\n\n질문:\n이 그림이 뭐야?' },
    { id: 2, role: 'assistant', content: '답변입니다.' },
  ])

  await gotoApp(page)
  await openAiPanel(page, 'doc-A')

  await expect(page.locator('#ai-panel-messages .chat-message.user .message-quote-img')).toHaveCount(0)
  await expect(page.locator('#ai-panel-messages .chat-message.user .quote-body')).toContainText('Page 2')
})

test('본문 인용 질문의 AI 답변을 원래 선택 범위의 메모로 생성한다', async ({ page }) => {
  const docA = { id: 'doc-A', filename: 'DocA.pdf', total_pages: 1, metadata: { title: 'Document A' }, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [docA] })
  await page.route('**/api/library/doc-A/pdf', route =>
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  await seedConversation(page, [
    { id: 1, role: 'user', content: '[인용된 본문 내용 (Page 1, chars 0-12)]:\n"Attention is"\n\n[질문]:\n왜 중요한가요?' },
    { id: 2, role: 'assistant', content: '문맥의 핵심 관계를 직접 학습하기 때문입니다.' },
  ])

  await gotoApp(page)
  await page.evaluate(() => localStorage.setItem('easypaper_hydrated_doc-A', '1'))
  await openAiPanel(page, 'doc-A')
  await expect(page.locator('#ai-panel-messages .create-answer-memo-btn')).toHaveText('메모 생성')

  await page.locator('#ai-panel-messages .create-answer-memo-btn').click()

  await expect(activeReader(page).locator('.floating-memo')).toHaveCount(1)
  await expect(activeReader(page).locator('.floating-memo')).toContainText('왜 중요한가요?')
  await expect(activeReader(page).locator('.floating-memo')).toContainText('문맥의 핵심 관계를 직접 학습하기 때문입니다.')
  const memo = await evaluateReader(page, () => {
    const saved = JSON.parse(localStorage.getItem('easypaper_memos_doc-A') || '{}')
    return saved.page_1?.[0]
  })
  expect(memo).toMatchObject({
    pageNum: 1,
    charStart: 0,
    charEnd: 12,
    source: 'chat-answer',
    sourceQuestion: '왜 중요한가요?',
  })
})
