import { test, expect } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { activeReader, evaluateReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A, waitForReaderReady } from './helpers.js'

async function openViewerWithMemo(page, memoOverrides = {}, extraMemos = []) {
  const doc = {
    id: 'doc-memo',
    filename: 'Memo.pdf',
    total_pages: 1,
    metadata: { title: 'Memo document' },
    translated_pages: [1],
  }

  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-memo/pdf', route => {
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A })
  })
  await page.route('**/api/library/doc-memo/translation/1**', route => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        translation: 'Cached translation for the memo regression test.',
        sentences: [],
      }),
    })
  })

  await gotoApp(page)
  await page.evaluate(({ overrides, extraMemos }) => {
    localStorage.setItem('easypaper_hydrated_doc-memo', '1')
    localStorage.setItem('easypaper_memos_doc-memo', JSON.stringify({
      page_1: [{
        id: 'memo-regression',
        pageNum: 1,
        sentenceIdx: 0,
        sentenceText: 'memo anchor',
        content: '메모 내용',
        x: 10,
        y: 10,
        ...overrides,
      }, ...extraMemos],
    }))
    location.hash = '#viewer?id=doc-memo'
  }, { overrides: memoOverrides, extraMemos })

  await waitForReaderReady(page)

  // Wait for the asynchronous parallel fit before measuring or editing cards.
  await expect.poll(() => activeReader(page).locator('#viewer-scroll-container').evaluate(el => {
    const paper = el.querySelector('.pdf-page-wrapper')
    return Boolean(paper?.querySelector('.textLayer') && paper.offsetWidth * 2 < el.clientWidth)
  }), { timeout: 15000 }).toBe(true)
  await expect(activeReader(page).locator('.floating-memo[data-id="memo-regression"]')).toBeVisible({ timeout: 15000 })
  await expect(activeReader(page).locator('#trans-content-1 .trans-text')).toContainText('Cached translation')
}

test('원격 메모와 채팅 기록 대기 중에도 PDF 원본을 읽을 수 있다', async ({ page }) => {
  const doc = { id: 'slow-attachments', filename: 'Memo.pdf', total_pages: 1, metadata: {}, translated_pages: [] }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/slow-attachments/pdf', route => route.fulfill({ contentType: 'application/pdf', body: SAMPLE_PDF_A }))
  let release
  const gate = new Promise(resolve => { release = resolve })
  await page.route('**/api/chat/slow-attachments/history', async route => {
    await gate
    await route.fulfill({ json: { history: [] } }).catch(() => {})
  })
  await page.route('**/api/library/slow-attachments/memos', async route => {
    await gate
    await route.fulfill({ json: { data: {}, revision: 1 } }).catch(() => {})
  })
  try {
    await gotoApp(page)
    await page.evaluate(() => { location.hash = '#viewer?id=slow-attachments' })
    await waitForReaderReady(page, { text: false })
    await expect(activeReader(page).locator('.pdf-page-inner canvas[data-rendered]')).toBeVisible()
  } finally { release() }
})

test('메모 도구를 서식 바에 표시하고 본문 클릭으로 편집한다', async ({ page }) => {
  await openViewerWithMemo(page)
  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  const header = memo.locator('.floating-memo-header')
  const formatBar = memo.locator('.floating-memo-format-bar')
  await expect(memo.locator('.edit-btn')).toHaveCount(0)
  await expect(header.locator('.color-dot, .auto-size-btn, .hide-btn')).toHaveCount(0)
  await expect(header.locator('.collapse-btn')).toBeVisible()
  await expect(header.locator('.delete-btn')).toBeVisible()
  await expect(formatBar.locator('.color-dot')).toHaveCount(5)
  await expect(formatBar.locator('.auto-size-btn')).toBeVisible()
  await expect(formatBar.locator('.hide-btn')).toBeVisible()
  await formatBar.locator('.color-dot.yellow').click()
  await expect(memo).toHaveClass(/color-yellow/)
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')
  await expect(textarea).toBeFocused()
  await textarea.fill('클릭으로 수정한 메모')
  await formatBar.locator('.auto-size-btn').click()
  await expect(textarea).toBeFocused()
  await expect(textarea).toHaveValue('클릭으로 수정한 메모')
  await header.locator('.collapse-btn').click()
  await expect(formatBar).toBeHidden()
  await expect(header.locator('.delete-btn')).toBeVisible()
  await header.locator('.collapse-btn').click()
  await formatBar.locator('.hide-btn').click()
  await expect(memo).toHaveCount(0)
})

test('스크롤 가시성 갱신 시 이미 렌더링된 메모 DOM을 유지한다', async ({ page }) => {
  await openViewerWithMemo(page)

  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.evaluate(el => { el.dataset.instanceMarker = 'original' })

  await page.setViewportSize({ width: 1280, height: 500 })
  await page.waitForTimeout(200)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.waitForTimeout(300)


  await expect(memo).toHaveAttribute('data-instance-marker', 'original')
})

test('사용자가 조절한 메모 크기를 저장하고 다시 복원한다', async ({ page }) => {
  await openViewerWithMemo(page)

  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.auto-size-btn').click()
  await expect(activeReader(page).locator('.floating-memo')).toHaveCount(1)
  await memo.evaluate(el => {
    el.style.width = '360px'
    el.style.height = '900px'
  })

  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('easypaper_memos_doc-memo') || '{}')
    const memoData = saved.page_1?.[0]
    return { width: memoData?.width, height: memoData?.height }
  })).toEqual({ width: 360, height: 900 })

  await page.reload()
  await waitForReaderReady(page)
  await expect(memo).toBeVisible()
  await expect(memo).toHaveCSS('width', '360px')
  await expect(memo).toHaveCSS('height', '900px')
})

test('뷰어 메모 입력창에 포커스 테두리를 표시하지 않는다', async ({ page }) => {
  await openViewerWithMemo(page)

  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()

  const textarea = memo.locator('.floating-memo-textarea')
  await expect(textarea).toBeFocused()
  await textarea.fill('굵게')
  await textarea.selectText()
  await textarea.press('ControlOrMeta+b')
  await expect(textarea).toHaveValue('**굵게**')
  await textarea.evaluate(element => element.setSelectionRange(4, 4))
  await textarea.press('ControlOrMeta+b')
  await expect(textarea).toHaveValue('굵게')

  await textarea.selectText()
  await textarea.press('ControlOrMeta+i')
  await expect(textarea).toHaveValue('*굵게*')
  await textarea.evaluate(element => element.setSelectionRange(3, 3))
  await textarea.press('ControlOrMeta+i')
  await expect(textarea).toHaveValue('굵게')
  await expect.poll(() => textarea.evaluate(element => getComputedStyle(element).outlineStyle)).toBe('none')
})

test('메모 편집 중 목차가 메모를 덮고 포커스를 빼앗지 않는다', async ({ page }) => {
  await openViewerWithMemo(page)

  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')
  await expect(textarea).toBeFocused()

  await activeReader(page).locator('#outline-toggle-btn').click()
  const outline = activeReader(page).locator('#outline-sidebar')
  await expect(outline).not.toHaveClass(/hidden/)
  await page.waitForTimeout(200)
  await expect(textarea).toBeFocused()
  await expect(memo.locator('.floating-memo-render')).toHaveCount(0)

  const layers = await evaluateReader(page, () => ({
    outline: Number(getComputedStyle(document.querySelector('#outline-sidebar')).zIndex),
    memo: Number(getComputedStyle(document.querySelector('.floating-memo')).zIndex),
  }))
  expect(layers.outline).toBeGreaterThan(layers.memo)
})


test('메모 편집 중 원격 snapshot은 입력 DOM 교체를 편집 종료까지 미룬다', async ({ page }) => {
  await openViewerWithMemo(page)
  await page.route('**/api/library/doc-memo/annotations', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ data: {}, updated_at: null, revision: 0, item_versions: {}, tombstones: {} }),
  }))
  await page.route('**/api/library/doc-memo/memos', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      data: { page_1: [{
        id: 'memo-regression', pageNum: 1, sentenceIdx: 0, sentenceText: 'memo anchor',
        content: '다른 기기 메모', x: 10, y: 10,
      }] },
      updated_at: '2026-08-27T00:00:00Z', revision: 2,
      item_versions: { 'memo-regression': 2 }, tombstones: {},
    }),
  }))

  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')
  await expect(textarea).toBeFocused()
  await evaluateReader(page, () => window.dispatchEvent(new Event('online')))
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('easypaper_memos_doc-memo') || '{}')
    return saved.page_1?.[0]?.content
  })).toBe('다른 기기 메모')
  await expect(textarea).toBeVisible()
  await expect(textarea).toHaveValue('메모 내용')

  await textarea.blur()
  await expect(memo.locator('.floating-memo-render')).toContainText('다른 기기 메모')
})


test("키보드로 메모를 이동하고 크기를 조절하면 변경 사항을 알린다", async ({ page }) => {
  await openViewerWithMemo(page)

  const memo = activeReader(page).locator(`.floating-memo[data-id="memo-regression"]`)
  const header = memo.locator(".floating-memo-header")
  const resizeHandle = memo.locator(".floating-memo-resize-handle")
  const beforeMove = await memo.boundingBox()

  await memo.evaluate(el => { el.dataset.instanceMarker = 'before-move' })
  await header.focus()
  await header.press("ArrowRight")
  await expect.poll(async () => (await memo.boundingBox()).x).toBeGreaterThan(beforeMove.x + 3)
  await expect(activeReader(page).locator("#a11y-live-region")).toContainText("메모 위치")
  await page.waitForTimeout(1500)
  await expect(memo).toHaveAttribute('data-instance-marker', 'before-move')

  const beforeResize = await memo.boundingBox()
  await resizeHandle.focus()
  await resizeHandle.press("Shift+ArrowRight")
  await expect.poll(async () => (await memo.boundingBox()).width).toBeGreaterThan(beforeResize.width + 15)
  await expect(activeReader(page).locator("#a11y-live-region")).toContainText("메모 크기")
})

test('자동 크기 모드에서 입력 내용에 맞춰 높이를 늘리고 줄인다', async ({ page }) => {
  await openViewerWithMemo(page, { content: '짧은 메모' })

  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await expect(memo).toHaveClass(/auto-size/)
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')
  const initialBox = await memo.boundingBox()
  const initialHeight = initialBox.height
  await memo.evaluate(el => { el.style.left = '150%' })
  await expect.poll(async () => (await memo.boundingBox()).width).toBe(initialBox.width)

  await textarea.fill(Array.from({ length: 12 }, (_, index) => `길이가 긴 자동 크기 메모 ${index + 1}`).join('\n'))
  await expect.poll(async () => (await memo.boundingBox()).height).toBeGreaterThan(initialHeight + 80)
  await expect.poll(async () => (await memo.boundingBox()).width).toBeLessThanOrEqual(422)

  const expandedHeight = (await memo.boundingBox()).height
  await textarea.fill('다시 짧게')
  await expect.poll(async () => (await memo.boundingBox()).height).toBeLessThan(expandedHeight - 80)
})

test('메모 Markdown 서식과 줄 단축키를 토글한다', async ({ page }) => {
  await openViewerWithMemo(page)
  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')

  await textarea.fill('서식')
  await textarea.selectText()
  await textarea.press('ControlOrMeta+Shift+x')
  await expect(textarea).toHaveValue('~~서식~~')
  await textarea.press('ControlOrMeta+Shift+x')
  await expect(textarea).toHaveValue('서식')

  await textarea.fill('첫째\n둘째')
  await textarea.selectText()
  await textarea.press('ControlOrMeta+Shift+8')
  await expect(textarea).toHaveValue('- 첫째\n- 둘째')
  await textarea.press('ControlOrMeta+Shift+8')
  await expect(textarea).toHaveValue('첫째\n둘째')

  await textarea.selectText()
  await textarea.press('ControlOrMeta+Shift+7')
  await expect(textarea).toHaveValue('1. 첫째\n2. 둘째')
  await textarea.press('ControlOrMeta+Shift+7')
  await expect(textarea).toHaveValue('첫째\n둘째')

  await textarea.fill('할 일')
  await textarea.selectText()
  await textarea.press('ControlOrMeta+Shift+l')
  await expect(textarea).toHaveValue('- [ ] 할 일')
  await textarea.press('ControlOrMeta+Shift+l')
  await expect(textarea).toHaveValue('할 일')

  await textarea.fill('인용')
  await textarea.selectText()
  await textarea.press('ControlOrMeta+Shift+.')
  await expect(textarea).toHaveValue('> 인용')
  await textarea.press('ControlOrMeta+Shift+.')
  await expect(textarea).toHaveValue('인용')

  await textarea.fill('코드')
  await textarea.selectText()
  await textarea.press('ControlOrMeta+Shift+c')
  await expect(textarea).toHaveValue('```\n코드\n```')
  await textarea.evaluate(element => element.setSelectionRange(6, 6))
  await textarea.press('ControlOrMeta+Shift+c')
  await expect(textarea).toHaveValue('코드')

  for (const [shortcut, formatted] of [
    ['ControlOrMeta+k', '[링크](url)'],
    ['ControlOrMeta+e', '`링크`'],
  ]) {
    await textarea.fill('링크')
    await textarea.selectText()
    await textarea.press(shortcut)
    await expect(textarea).toHaveValue(formatted)
    const caret = formatted.indexOf('링크') + '링크'.length
    await textarea.evaluate((element, position) => element.setSelectionRange(position, position), caret)
    await textarea.press(shortcut)
    await expect(textarea).toHaveValue('링크')
  }

  await textarea.fill('[')
  await textarea.press('[')
  await expect(textarea).toHaveValue('[[]]')
})

test('메모 서식 단축키를 서로 다른 선택 영역에 독립적으로 적용한다', async ({ page }) => {
  await openViewerWithMemo(page)
  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')

  for (const { shortcut, prefix, suffix } of [
    { shortcut: 'ControlOrMeta+b', prefix: '**', suffix: '**' },
    { shortcut: 'ControlOrMeta+i', prefix: '*', suffix: '*' },
    { shortcut: 'ControlOrMeta+k', prefix: '[', suffix: '](url)' },
    { shortcut: 'ControlOrMeta+e', prefix: '`', suffix: '`' },
    { shortcut: 'ControlOrMeta+Shift+x', prefix: '~~', suffix: '~~' },
    { shortcut: 'ControlOrMeta+Shift+c', prefix: '```\n', suffix: '\n```' },
  ]) {
    await textarea.fill('첫째 둘째')
    await textarea.evaluate(element => element.setSelectionRange(0, 2))
    await textarea.press(shortcut)

    const firstFormatted = `${prefix}첫째${suffix} 둘째`
    await expect(textarea).toHaveValue(firstFormatted)

    const secondStart = firstFormatted.lastIndexOf('둘째')
    await textarea.evaluate((element, start) => element.setSelectionRange(start, start + 2), secondStart)
    await textarea.press(shortcut)

    await expect(textarea).toHaveValue(`${prefix}첫째${suffix} ${prefix}둘째${suffix}`)
  }
})

test('메모 편집 중 Control/Cmd+Z는 브라우저 기본 실행 취소를 유지한다', async ({ page }) => {
  await openViewerWithMemo(page)
  // Native undo groups typed characters differently in Chromium and WebKit.
  await evaluateReader(page, () => {
    const reference = document.createElement('textarea')
    reference.id = 'native-undo-reference'
    reference.style.cssText = 'position:fixed;top:0;left:0;z-index:99999'
    reference.defaultValue = '메모 내용'
    document.body.append(reference)
  })
  const reference = activeReader(page).locator('#native-undo-reference')
  await reference.fill('실행 취소 전')
  await reference.press('End')
  await reference.type(' 추가')
  await reference.press('ControlOrMeta+z')
  const nativeValue = await reference.inputValue()
  expect(nativeValue).not.toBe('실행 취소 전 추가')
  await reference.evaluate(el => el.remove())
  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')

  await textarea.fill('실행 취소 전')
  await textarea.press('End')
  await textarea.type(' 추가')
  await expect(textarea).toHaveValue('실행 취소 전 추가')
  await textarea.press('ControlOrMeta+z')
  await expect(textarea).toHaveValue(nativeValue)
})

test('메모 목록 자동 편집과 완료 및 취소를 지원한다', async ({ page }) => {
  await openViewerWithMemo(page)
  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()
  const textarea = memo.locator('.floating-memo-textarea')

  await textarea.fill('- 첫 항목')
  await textarea.press('End')
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('- 첫 항목\n- ')
  await textarea.press('Enter')
  await expect(textarea).toHaveValue('- 첫 항목\n')

  await textarea.fill('- [ ] 확인')
  await textarea.press('Home')
  await textarea.press('Tab')
  await expect(textarea).toHaveValue('  - [ ] 확인')
  await textarea.press('Shift+Tab')
  await expect(textarea).toHaveValue('- [ ] 확인')
  await textarea.press('ControlOrMeta+Enter')
  await expect(textarea).toHaveValue('- [x] 확인')
  await textarea.press('ControlOrMeta+Enter')
  await expect(textarea).toHaveValue('- [ ] 확인')

  await textarea.fill('OpenAI')
  await textarea.selectText()
  await textarea.evaluate(element => {
    const data = new DataTransfer()
    data.setData('text/plain', 'https://openai.com')
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }))
  })
  await expect(textarea).toHaveValue('[OpenAI](https://openai.com)')
  await textarea.press('ControlOrMeta+Enter')
  await expect(memo.locator('.floating-memo-render a')).toHaveAttribute('href', 'https://openai.com')

  await memo.locator('.floating-memo-body').click()
  await textarea.fill('취소할 변경')
  await textarea.press('Escape')
  await expect(memo.locator('.floating-memo-render')).toContainText('OpenAI')
  await expect(memo.locator('.floating-memo-render')).not.toContainText('취소할 변경')
})

test('코드블록, 콜아웃, 중첩 목록과 표를 메모에서 렌더링한다', async ({ page }) => {
  await openViewerWithMemo(page, {
    content: [
      '> [!WARNING] 확인 필요',
      '> 중요한 내용입니다.',
      '',
      '```js',
      'const answer = 42',
      '```',
      '',
      '- 상위 항목',
      '  - 하위 항목',
      '1. 첫 단계',
      '   1. 하위 단계',
      '',
      '| 항목 | 값 |',
      '| --- | --- |',
      '| 정답 | 42 |',
    ].join('\n'),
  })

  const rendered = activeReader(page).locator('.floating-memo .floating-memo-render')
  await expect(rendered.locator('pre code')).toContainText('const answer = 42')
  await expect(rendered.locator('blockquote .memo-callout-marker')).toContainText('확인 필요')
  await expect(rendered.locator('ul ul')).toContainText('하위 항목')
  await expect(rendered.locator('ol ol')).toContainText('하위 단계')
  await expect(rendered.locator('table')).toContainText('정답')
})

for (const rightPosition of ['outside', 'between']) {
  for (const overflow of ['expand', 'scroll']) {
    test(`memo margin alignment: ${rightPosition}, ${overflow}`, async ({ page }) => {
      await openViewerWithMemo(page, { charStart: 90, autoSize: false, width: 260, height: 400 }, [
        { id: 'earlier', pageNum: 1, sentenceIdx: 0, charStart: 10, content: 'Earlier', x: 20, y: 25, autoSize: false, width: 280, height: 400 },
        { id: 'free', pageNum: 1, sentenceIdx: 0, charStart: 50, content: 'Free', x: 45, y: 60 },
      ])
      await evaluateReader(page, ({ rightPosition, overflow }) => {
        localStorage.setItem('easypaper_reader_memoRightPosition', rightPosition)
        localStorage.setItem('easypaper_reader_memoOverflow', overflow)
        window.dispatchEvent(new CustomEvent('easypaper:reader-preferences'))
      }, { rightPosition, overflow })
      const reader = activeReader(page)
      const late = reader.locator('.floating-memo[data-id="memo-regression"]')
      const early = reader.locator('.floating-memo[data-id="earlier"]')
      await late.locator('[data-memo-align="right"]').click()
      await early.locator('[data-memo-align="right"]').click()
      await expect.poll(() => evaluateReader(page, () => {
        const lane = document.querySelector('.memo-margin-right')
        const cards = [...lane.querySelectorAll('.floating-memo')].sort((a, b) => a.offsetTop - b.offsetTop)
        return cards.map(card => card.dataset.id)
      })).toEqual(['earlier', 'memo-regression'])
      const geometry = await evaluateReader(page, () => {
        const lane = document.querySelector('.memo-margin-right')
        const early = lane.querySelector('[data-id="earlier"]')
        const late = lane.querySelector('[data-id="memo-regression"]')
        const pair = lane.closest('.page-pair')
        const pdf = pair.querySelector('.pdf-page-wrapper').getBoundingClientRect()
        const trans = pair.querySelector('.trans-page-block').getBoundingClientRect()
        return {
          gap: late.offsetTop - early.offsetTop - early.offsetHeight,
          laneLeft: lane.getBoundingClientRect().left,
          laneRight: lane.getBoundingClientRect().right,
          pdfRight: pdf.right,
          transLeft: trans.left,
          transRight: trans.right,
          laneHeight: lane.clientHeight,
          contentHeight: lane.scrollHeight,
          pairBottom: pair.getBoundingClientRect().bottom,
          lateBottom: late.getBoundingClientRect().bottom,
          freeParent: document.querySelector('[data-id="free"]').parentElement.className,
        }
      })
      expect(geometry.gap).toBeGreaterThanOrEqual(12)
      expect(geometry.freeParent).toContain('pdf-page-wrapper')
      if (rightPosition === 'outside') expect(geometry.laneLeft).toBeGreaterThanOrEqual(geometry.transRight)
      else {
        expect(geometry.laneLeft).toBeGreaterThanOrEqual(geometry.pdfRight)
        expect(geometry.laneRight).toBeLessThanOrEqual(geometry.transLeft)
      }
      if (overflow === 'expand') expect(geometry.pairBottom).toBeGreaterThan(geometry.lateBottom)
      else expect(geometry.contentHeight).toBeGreaterThan(geometry.laneHeight)
      await early.locator('[data-memo-align="left"]').click()
      await expect(reader.locator('.memo-margin-left [data-id="earlier"]')).toHaveCount(1)
      await early.locator('.floating-memo-header').focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(() => early.evaluate(el => el.parentElement.className)).toContain('pdf-page-wrapper')
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_memos_doc-memo')).page_1.find(m => m.id === 'earlier').alignment || 'free')).toBe('free')
    })
  }
}

test('aligned memo layout follows collapse, resize, settings, zoom and reopen', async ({ page }) => {
  test.setTimeout(60000) // Two reader boots plus editing, layout and zoom transitions.
  await openViewerWithMemo(page, { charStart: 90, alignment: 'left', autoSize: false, width: 260, height: 250 }, [
    { id: 'earlier', pageNum: 1, sentenceIdx: 0, charStart: 10, content: 'Earlier', x: 20, y: 25, alignment: 'left', autoSize: false, width: 280, height: 300 },
  ])
  const reader = activeReader(page)
  const early = reader.locator('.floating-memo[data-id="earlier"]')
  const late = reader.locator('.floating-memo[data-id="memo-regression"]')
  const gap = () => evaluateReader(page, () => {
    const a = document.querySelector('.floating-memo[data-id="earlier"]')
    const b = document.querySelector('.floating-memo[data-id="memo-regression"]')
    return b.offsetTop - a.offsetTop - a.offsetHeight
  })
  await expect.poll(gap).toBe(12)
  await early.locator('.collapse-btn').click()
  await expect.poll(gap).toBe(12)
  await early.locator('.collapse-btn').click()
  await early.evaluate(el => { el.style.height = '450px' })
  await expect.poll(gap).toBe(12)
  await early.locator('.floating-memo-body').click()
  const editor = early.locator('textarea')
  await editor.fill('Preserved draft')
  await early.evaluate(el => { el.dataset.identity = 'preserved' })
  await evaluateReader(page, () => {
    localStorage.setItem('easypaper_reader_memoOverflow', 'scroll')
    window.dispatchEvent(new CustomEvent('easypaper:reader-preferences'))
  })
  await expect(editor).toHaveValue('Preserved draft')
  // Trigger zoom without intentionally moving keyboard focus out of the editor.
  await reader.locator('#zoom-in-btn').evaluate(button => button.click())
  await expect(early).toHaveAttribute('data-identity', 'preserved')
  await expect(editor).toHaveValue('Preserved draft')
  await expect.poll(gap).toBe(12)
  await late.locator('[data-memo-align="right"]').click()
  await expect(reader.locator('.memo-margin-right [data-id="memo-regression"]')).toHaveCount(1)
  await page.reload()
  await waitForReaderReady(page)
  await expect(activeReader(page).locator('.memo-margin-right [data-id="memo-regression"]')).toBeVisible()
  await expect(activeReader(page).locator('.memo-margin-left [data-id="earlier"]')).toHaveCount(1)
})

test('aligned memo deletion and undo restore order, with reachable margins on narrow screens', async ({ page }) => {
  await openViewerWithMemo(page, { charStart: 90, alignment: 'left' }, [
    { id: 'earlier', pageNum: 1, sentenceIdx: 0, charStart: 10, content: 'Earlier', x: 20, y: 25, alignment: 'left' },
  ])
  const reader = activeReader(page)
  const early = reader.locator('.floating-memo[data-id="earlier"]')
  await early.locator('.delete-btn').click()
  await reader.locator('.custom-confirm-modal .confirm-btn').click()
  await expect(early).toHaveCount(0)
  await expect.poll(() => reader.locator('.floating-memo[data-id="memo-regression"]').evaluate(el => el.offsetTop)).toBe(0)
  await reader.locator('#viewer-scroll-container').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('ControlOrMeta+z')
  await expect(reader.locator('.memo-margin-left [data-id="earlier"]')).toHaveCount(1)
  await early.locator('.hide-btn').click()
  await expect(early).toHaveCount(0)
  await expect.poll(() => reader.locator('.floating-memo[data-id="memo-regression"]').evaluate(el => el.offsetTop)).toBe(0)
  await page.setViewportSize({ width: 650, height: 800 })
  const leftLane = reader.locator('.memo-margin-left')
  await expect(leftLane).toBeVisible()
  await expect.poll(() => evaluateReader(page, () => {
    const scroll = document.querySelector('#viewer-scroll-container')
    scroll.scrollLeft = 0
    const lane = document.querySelector('.memo-margin-left')
    return Boolean(lane && lane.getBoundingClientRect().left >= scroll.getBoundingClientRect().left)
  })).toBe(true)
})

function alignedMoveMemo(id, charStart, alignment) {
  return { id, pageNum: 1, sentenceIdx: 0, charStart, content: id, alignment, x: 10, y: 10, autoSize: false, width: 520, height: 400 }
}

async function memoPagePosition(memo) {
  return memo.evaluate(async el => {
    // Attaching the card to another parent replays its scale-in animation, which shifts the measured box.
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished))
    const wrapper = el.closest('.pdf-page-wrapper')
    const card = el.getBoundingClientRect()
    const origin = wrapper.getBoundingClientRect()
    return { x: card.left - origin.left, y: card.top - origin.top, width: origin.width, height: origin.height }
  })
}

for (const side of ['left', 'right']) {
  test(`정렬 해제 후 좌표와 연속 키보드 이동 포커스를 유지한다 (${side})`, async ({ page }) => {
    test.setTimeout(60000) // Includes saving and a second complete reader boot.
    await openViewerWithMemo(page, alignedMoveMemo('memo-regression', 999, side),
      Array.from({ length: 6 }, (_, i) => alignedMoveMemo(`before-${i}`, i, side)))
    const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
    const header = memo.locator('.floating-memo-header')
    await header.focus()
    await expect.poll(async () => {
      const position = await memoPagePosition(memo)
      return position.y / position.height
    }).toBeGreaterThan(2.5)
    const before = await memoPagePosition(memo)
    expect(before.y).toBeGreaterThan(before.height * 2.5)
    if (side === 'right') expect(before.x).toBeGreaterThan(before.width)
    else expect(before.x).toBeLessThan(0)

    await page.keyboard.press('ArrowRight')
    await expect(header).toBeFocused()
    await expect.poll(() => memo.evaluate(el => el.parentElement.className)).toContain('pdf-page-wrapper')
    let position = await memoPagePosition(memo)
    expect(position.x).toBeCloseTo(before.x + 4, 0)
    expect(position.y).toBeCloseTo(before.y, 0)

    // Use the keyboard directly: locator.press() would hide a lost-focus bug by refocusing.
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Shift+ArrowLeft')
    await expect(header).toBeFocused()
    position = await memoPagePosition(memo)
    expect(position.x).toBeCloseTo(before.x - 12, 0)
    expect(position.y).toBeCloseTo(before.y + 4, 0)
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_memos_doc-memo')).page_1.find(item => item.id === 'memo-regression'))
    expect(saved.alignment).toBeUndefined()
    expect(saved.x * position.width / 100).toBeCloseTo(position.x, 0)
    expect(saved.y * position.height / 100).toBeCloseTo(position.y, 0)

    await page.reload()
  await waitForReaderReady(page)
    await expect(activeReader(page).locator('.floating-memo[data-id="memo-regression"]')).toBeVisible()
    // Reopening may restore a different zoom; persisted coordinates are page percentages.
    await expect.poll(async () => {
      const restored = await memoPagePosition(activeReader(page).locator('.floating-memo[data-id="memo-regression"]'))
      return Math.abs(restored.x / restored.width * 100 - saved.x) + Math.abs(restored.y / restored.height * 100 - saved.y)
    }).toBeLessThan(0.05)
  })
}

test('긴 정렬 목록에서 마우스 이동을 시작해도 현재 좌표를 유지한다', async ({ page }) => {
  await openViewerWithMemo(page, alignedMoveMemo('memo-regression', 999, 'right'),
    Array.from({ length: 6 }, (_, i) => alignedMoveMemo(`before-${i}`, i, 'right')))
  const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
  const header = memo.locator('.floating-memo-header')
  await header.scrollIntoViewIfNeeded()
  const before = await memoPagePosition(memo)
  const box = await header.boundingBox()
  await page.mouse.move(box.x + 8, box.y + 8)
  await page.mouse.down()
  await page.mouse.move(box.x + 20, box.y + 18, { steps: 3 })
  await page.mouse.up()
  const after = await memoPagePosition(memo)
  expect(after.x).toBeCloseTo(before.x + 12, 0)
  expect(after.y).toBeCloseTo(before.y + 10, 0)
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_memos_doc-memo')).page_1.find(item => item.id === 'memo-regression'))
  expect(saved.alignment).toBeUndefined()
  expect(saved.x * after.width / 100).toBeCloseTo(after.x, 0)
  expect(saved.y * after.height / 100).toBeCloseTo(after.y, 0)
})

test('페이지 메모 전체 정렬은 숨김 상태와 다른 페이지를 보존하고 저장한다', async ({ page }) => {
  await openViewerWithMemo(page, {}, [
    { id: 'memo-second', pageNum: 1, sentenceIdx: 1, content: 'Second', x: 20, y: 20 },
    { id: 'memo-hidden', pageNum: 1, sentenceIdx: 2, content: 'Hidden', hidden: true, x: 30, y: 30 },
  ])
  await evaluateReader(page, () => {
    const key = 'easypaper_memos_doc-memo'
    const memos = JSON.parse(localStorage.getItem(key))
    memos.page_2 = [{ id: 'other-page', pageNum: 2, alignment: 'left', content: 'Unchanged' }]
    localStorage.setItem(key, JSON.stringify(memos))
  })
  const reader = activeReader(page)
  const toolbar = reader.locator('.page-pair[data-page="1"] .page-memo-toolbar')
  const toolbarBox = await toolbar.boundingBox()
  const paperBox = await reader.locator('.pdf-page-wrapper[data-page="1"]').boundingBox()
  expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual(paperBox.y)
  for (const side of ['left', 'right']) {
    await toolbar.locator(`[data-page-memo-align="${side}"]`).click()
    await expect(reader.locator(`.memo-margin-${side} .floating-memo`)).toHaveCount(2)
    await expect(reader.locator('.floating-memo[data-id="memo-hidden"]')).toHaveCount(0)
    const saved = await evaluateReader(page, () => JSON.parse(localStorage.getItem('easypaper_memos_doc-memo')))
    expect(saved.page_1.every(memo => memo.alignment === side)).toBe(true)
    expect(saved.page_1.find(memo => memo.id === 'memo-hidden').hidden).toBe(true)
    expect(saved.page_2[0].alignment).toBe('left')
  }
  // Editing afterward must not restore the pre-bulk alignment from stale card data.
  const memo = reader.locator('.floating-memo[data-id="memo-regression"]')
  await memo.locator('.floating-memo-body').click()
  await memo.locator('textarea').fill('Edited after alignment')
  const saved = await evaluateReader(page, () => JSON.parse(localStorage.getItem('easypaper_memos_doc-memo')))
  expect(saved.page_1.every(memo => memo.alignment === 'right')).toBe(true)
})

test('AI 어시스턴트 패널 메모 탭에서 Markdown과 각 메모의 실제 색상을 렌더링하고 실시간 반영한다', async ({ page }) => {
  await openViewerWithMemo(
    page,
    {
      color: 'yellow',
      content: [
        '## 핵심 메모',
        '',
        '> [!TIP] 재확인',
        '> - **중요** 항목과 `코드`',
        '',
        '[참고 링크](https://example.com)',
      ].join('\n'),
    },
    [
      {
        id: 'memo-green',
        pageNum: 1,
        sentenceIdx: 1,
        sentenceText: 'second anchor',
        color: 'green',
        content: '| 항목 | 값 |\n| --- | --- |\n| 정확도 | 99% |',
        x: 55,
        y: 10,
      },
      {
        id: 'memo-default',
        pageNum: 1,
        sentenceIdx: 2,
        sentenceText: 'third anchor',
        content: '기본 색상 *기울임* 메모',
        x: 55,
        y: 65,
      },
    ],
  )

  const reader = activeReader(page)
  await reader.locator('#chat-toggle-btn').click()
  await expect(reader.locator('#chat-sidebar')).toBeVisible()
  await reader.locator('#document-tool-notes').click()

  const list = reader.locator('#document-resource-list')
  await expect(list).toBeVisible()
  await expect(list.locator('.document-resource-memo')).toHaveCount(3)

  const yellowCard = list.locator('.document-resource-memo[data-memo-id="memo-regression"]')
  const greenCard = list.locator('.document-resource-memo[data-memo-id="memo-green"]')
  const defaultCard = list.locator('.document-resource-memo[data-memo-id="memo-default"]')

  await expect(yellowCard).toHaveClass(/color-yellow/)
  await expect(yellowCard.locator('.document-resource-color-dot')).toHaveClass(/color-yellow/)
  await expect(yellowCard.locator('h2')).toHaveText('핵심 메모')
  await expect(yellowCard.locator('blockquote .memo-callout-marker')).toHaveText('재확인')
  await expect(yellowCard.locator('strong')).toHaveText('중요')
  await expect(yellowCard.locator('code')).toHaveText('코드')
  await expect(yellowCard.locator('a')).toHaveAttribute('href', 'https://example.com')
  await expect(yellowCard.locator('a')).toHaveAttribute('target', '_blank')

  await expect(greenCard).toHaveClass(/color-green/)
  await expect(greenCard.locator('.document-resource-color-dot')).toHaveClass(/color-green/)
  await expect(greenCard.locator('table')).toContainText('정확도')

  await expect(defaultCard).toHaveClass(/color-default/)
  await expect(defaultCard.locator('em')).toHaveText('기울임')

  const colorsDiffer = await list.evaluate(el => {
    const y = getComputedStyle(el.querySelector('[data-memo-id="memo-regression"]'))
    const g = getComputedStyle(el.querySelector('[data-memo-id="memo-green"]'))
    const d = getComputedStyle(el.querySelector('[data-memo-id="memo-default"]'))
    return y.backgroundColor !== g.backgroundColor && y.backgroundColor !== d.backgroundColor && y.borderColor !== g.borderColor
  })
  expect(colorsDiffer).toBe(true)

  // 플로팅 메모에서 색상을 바꾸면 사이드바 메모 리스트에도 즉시 반영된다.
  const floatingMemo = reader.locator('.floating-memo[data-id="memo-default"]')
  await floatingMemo.locator('.floating-memo-format-bar .color-dot.red').click()
  await expect(defaultCard).toHaveClass(/color-red/)
  await expect(defaultCard.locator('.document-resource-color-dot')).toHaveClass(/color-red/)

  const darkA11y = await new AxeBuilder({ page })
    .include(['.workspace-document-frame:not([hidden])', '#chat-sidebar'])
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(darkA11y.violations).toEqual([])

  // 라이트 테마에서도 각 메모 색상과 대비가 정상 반영된다.
  await page.locator('#sidebar-theme-toggle-btn').click()
  await expect(reader.locator('body')).toHaveClass(/light-theme/)

  const lightA11y = await new AxeBuilder({ page })
    .include(['.workspace-document-frame:not([hidden])', '#chat-sidebar'])
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  expect(lightA11y.violations).toEqual([])
})
