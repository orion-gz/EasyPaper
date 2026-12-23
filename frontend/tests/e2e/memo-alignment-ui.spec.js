import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp, multipagePdf, SAMPLE_PDF_A } from './helpers.js'

async function openViewerWithMemo(page, memoOverrides = {}, extraMemos = [], uiLocale = 'ko') {
  const doc = {
    id: 'doc-memo',
    filename: 'Memo.pdf',
    total_pages: 1,
    metadata: { title: 'Memo document' },
    translated_pages: [1],
  }

  await mockBaseRoutes(page, { documents: [doc], languageSettings: { ui_locale: uiLocale, default_source_language: 'auto', target_language: 'ko' } })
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

  // Wait for the asynchronous parallel fit before measuring or editing cards.
  await expect.poll(() => activeReader(page).locator('#viewer-scroll-container').evaluate(el => {
    const paper = el.querySelector('.pdf-page-wrapper')
    return Boolean(paper?.querySelector('.textLayer') && paper.offsetWidth * 2 < el.clientWidth)
  }), { timeout: 15000 }).toBe(true)
  await expect(activeReader(page).locator('.floating-memo[data-id="memo-regression"]')).toBeVisible({ timeout: 15000 })
  await expect(activeReader(page).locator('#trans-content-1 .trans-text')).toContainText('Cached translation')
}


for (const locale of ['ko', 'en']) {
  test(`메모 정렬 도구와 설정이 최소 너비 및 밝은 테마에서도 명확하게 표시된다 (${locale})`, async ({ page }) => {
    await openViewerWithMemo(page, { autoSize: false, width: 220, height: 240 }, [], locale)
    const reader = activeReader(page)
    const memo = reader.locator('.floating-memo[data-id="memo-regression"]')
    const alignment = memo.locator('.floating-memo-alignment')
    await expect(alignment).toHaveAttribute('aria-label', locale === 'ko' ? '메모 정렬' : 'Memo alignment')
    await expect(alignment.locator('[data-memo-align="left"] span')).toHaveText(locale === 'ko' ? '왼쪽' : 'Left')
    const right = alignment.locator('[data-memo-align="right"]')
    await expect(memo.locator('.floating-memo-heading button')).toHaveCount(4)
    expect(await memo.locator('.floating-memo-heading button').evaluateAll(buttons => buttons.map(button => button.dataset.memoAlign || (button.classList.contains('delete-btn') ? 'delete' : 'collapse')))).toEqual(['delete', 'left', 'right', 'collapse'])
    await expect(alignment).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await right.click()
    await expect(right).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(() => right.evaluate(button => getComputedStyle(button).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
    await expect(alignment.locator('[data-memo-align="left"]')).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press('Tab')
    await right.focus()
    await expect(right).toHaveCSS('outline-style', 'solid')

    const controlsFit = () => memo.locator('.floating-memo-header').evaluate(header => {
      const bounds = header.getBoundingClientRect()
      const controls = [...header.querySelectorAll('button')].map(button => button.getBoundingClientRect())
      const inside = controls.every(rect => rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top && rect.bottom <= bounds.bottom)
      const overlaps = controls.some((a, i) => controls.slice(i + 1).some(b => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1))
      return inside && !overlaps
    })
    await expect.poll(controlsFit).toBe(true)
    await memo.locator('.collapse-btn').click()
    await expect(memo).toHaveClass(/collapsed/)
    await expect(right).toBeVisible()
    await expect.poll(controlsFit).toBe(true)

    await page.locator('#sidebar-theme-toggle-btn').click()
    await expect(reader.locator('body')).toHaveClass(/light-theme/)
    await expect(right).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(controlsFit).toBe(true)

    await page.locator('#sidebar-settings-btn').click()
    await page.locator('#settings-nav-viewer').click()
    await expect(page.locator('.memo-layout-preferences legend')).toHaveText(locale === 'ko' ? '메모 배치' : 'Memo placement')
    for (const name of ['memoRightPosition', 'memoOverflow']) {
      const select = page.locator(`#setting-reader-${name}`)
      const button = select.locator('..').locator('.provider-picker-btn')
      await expect(button).toHaveAttribute('aria-describedby', `setting-reader-${name}-help`)
      await expect(page.locator(`#setting-reader-${name}-help`)).toBeVisible()
    }
    await page.setViewportSize({ width: 500, height: 800 })
    await expect.poll(() => page.locator('.memo-layout-setting').evaluateAll(rows => rows.every(row => {
      const copy = row.querySelector('.memo-layout-setting-copy').getBoundingClientRect()
      const picker = row.querySelector('.custom-select-picker').getBoundingClientRect()
      return picker.top >= copy.bottom && picker.right <= row.getBoundingClientRect().right + 1
    }))).toBe(true)
  })
}

for (const locale of ['ko', 'en']) {
  test(`memo footer formats selections and counts words (${locale})`, async ({ page }) => {
    await openViewerWithMemo(page, { content: 'hello world', autoSize: false, width: 220, height: 240 }, [], locale)
    const memo = activeReader(page).locator('.floating-memo[data-id="memo-regression"]')
    const count = memo.locator('.floating-memo-word-count')
    await expect(count).toHaveText(locale === 'ko' ? '2단어' : '2 words')
    await memo.locator('.floating-memo-body').click()
    const editor = memo.locator('textarea')
    await editor.evaluate(el => el.setSelectionRange(0, 5))
    await memo.locator('[data-memo-format="bold"]').click()
    await expect(editor).toHaveValue('**hello** world')
    await expect(count).toHaveText(locale === 'ko' ? '2단어' : '2 words')
    await memo.locator('[data-memo-format="bold"]').click()
    await expect(editor).toHaveValue('hello world')
    await editor.fill('안녕 세상 hello')
    await expect(count).toHaveText(locale === 'ko' ? '3단어' : '3 words')
    await memo.locator('[data-memo-format="italic"]').focus()
    await page.waitForTimeout(200)
    await page.keyboard.press('Enter')
    await expect(editor).toBeVisible()
    await editor.fill('')
    await expect(count).toHaveText(locale === 'ko' ? '0단어' : '0 words')
    await editor.fill('saved content')
    await editor.press('Control+Enter')
    await expect(memo.locator('.floating-memo-render')).toHaveText('saved content')
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('easypaper_memos_doc-memo')).page_1[0].content)).toBe('saved content')
    await expect(memo.locator('.floating-memo-footer')).toBeVisible()
    const narrowFooterLayout = await memo.locator('.floating-memo-footer').evaluate(footer => {
      const f = footer.getBoundingClientRect()
      const bar = footer.querySelector('.floating-memo-format-bar').getBoundingClientRect()
      const countRect = footer.querySelector('.floating-memo-word-count').getBoundingClientRect()
      return {
        sideBySide: countRect.left >= bar.right - 1 && countRect.right <= f.right + 1,
        sameVerticalBand: countRect.top < bar.bottom && countRect.bottom > bar.top,
      }
    })
    expect(narrowFooterLayout).toEqual({ sideBySide: true, sameVerticalBand: true })
    await memo.locator('.auto-size-btn').click()
    await expect(memo).toHaveClass(/auto-size/)
    const autoSizeFooterLayout = await memo.locator('.floating-memo-footer').evaluate(footer => {
      const f = footer.getBoundingClientRect()
      const bar = footer.querySelector('.floating-memo-format-bar')
      const countRect = footer.querySelector('.floating-memo-word-count').getBoundingClientRect()
      const controls = [...bar.querySelectorAll('button')].map(el => el.getBoundingClientRect())
      const countMidY = (countRect.top + countRect.bottom) / 2
      const singleRow = controls.every(r => Math.abs((r.top + r.bottom) / 2 - countMidY) <= 2)
      const rightOfToolbar = controls.every(r => countRect.left >= r.right - 1)
      const insideFooter = countRect.right <= f.right + 1 && controls.every(r => r.left >= f.left - 1 && r.right <= f.right + 1)
      return { singleRow, rightOfToolbar, insideFooter }
    })
    expect(autoSizeFooterLayout).toEqual({ singleRow: true, rightOfToolbar: true, insideFooter: true })
    await memo.locator('.collapse-btn').click()
    await expect(memo.locator('.floating-memo-footer')).toBeHidden()
  })
}

for (const position of ['outside', 'between']) {
  test(`memo alignment preserves fitted paper size (${position})`, async ({ page }) => {
    await openViewerWithMemo(page, { autoSize: false, width: 320, height: 240 })
    const reader = activeReader(page)
    const paperWidth = () => reader.locator('.pdf-page-wrapper').first().evaluate(el => el.offsetWidth)
    await reader.locator('#document-fit-width').click()
    await page.waitForTimeout(400)
    const originalWidth = await paperWidth()
    await reader.locator('body').evaluate((_, position) => {
      localStorage.setItem('easypaper_reader_memoRightPosition', position)
      window.dispatchEvent(new Event('easypaper:reader-preferences'))
    }, position)
    const memo = reader.locator('.floating-memo[data-id="memo-regression"]')
    for (const side of ['left', 'right']) {
      await memo.locator(`[data-memo-align="${side}"]`).click()
      await expect(reader.locator('.page-pair').first()).toHaveClass(/has-aligned-memos/)
      await reader.locator('#document-fit-width').click()
      await page.waitForTimeout(400)
      expect(await paperWidth()).toBeCloseTo(originalWidth, 0)
    }
  })
}

for (const side of ['left', 'right']) {
  test(`cache deletion restores expanded ${side} memo lane when parsing fails`, async ({ page }) => {
    test.setTimeout(60000)
    await openViewerWithMemo(page, { alignment: side })
    const reader = activeReader(page)
    const memo = reader.locator('.floating-memo[data-id="memo-regression"]')
    await memo.locator('.collapse-btn').click()
    await expect(memo).toHaveClass(/collapsed/)
    await page.route('**/api/library/doc-memo/clear-cache', route => route.fulfill({ json: { cleared_files: 1 } }))
    await page.route('**/api/pdf-text/doc-memo/1?nonblocking=true', route => route.fulfill({ status: 500, json: { detail: 'Parser unavailable' } }))
    await reader.locator('#viewer-clear-cache-btn').evaluate(button => button.click())
    await reader.locator('.custom-confirm-btn.confirm-btn').click()
    await expect(memo).not.toHaveClass(/collapsed/, { timeout: 15000 })
    await expect(reader.locator(`.memo-margin-${side} .floating-memo`)).toBeVisible()
    const text = reader.locator('.textLayer[data-recovery-error="parser_unavailable"] span').first()
    await expect(text).toBeVisible()
    await text.scrollIntoViewIfNeeded()
    await expect.poll(async () => {
      await text.hover({ position: { x: 5, y: 5 } })
      return reader.locator('.sentence-hover-box, .sentence-equation-box').count()
    }).toBeGreaterThan(0)
    const bounds = await text.boundingBox()
    await page.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width - 1, bounds.y + bounds.height / 2, { steps: 10 })
    await page.mouse.up()
    expect(await text.evaluate(() => getSelection().toString())).not.toBe('')
  })
}

for (const side of ['left', 'right']) {
  test(`${side} memo alignment keeps the original and translation centered`, async ({ page }) => {
    await openViewerWithMemo(page, { alignment: side })
    const reader = activeReader(page)
    await expect(reader.locator(`.memo-margin-${side} .floating-memo`)).toBeVisible()
    await expect.poll(() => reader.locator('#viewer-scroll-container').evaluate(scroll => {
      const pair = scroll.querySelector('.page-pair')
      const paper = pair.querySelector('.pdf-page-wrapper').getBoundingClientRect()
      const translation = pair.querySelector('.trans-page-block').getBoundingClientRect()
      const box = pair.getBoundingClientRect()
      return Math.round((paper.left - box.left) - (box.right - translation.right))
    })).toBe(0)
  })
}

async function openMultipageViewerWithMemos(page, memosByPage, { rightPosition = 'outside', viewport = { width: 1600, height: 900 } } = {}) {
  await page.setViewportSize(viewport)
  const doc = {
    id: 'doc-multi-memo',
    filename: 'MultipageMemo.pdf',
    total_pages: 3,
    metadata: { title: 'Multipage memo document' },
    translated_pages: [1, 2, 3],
  }
  await mockBaseRoutes(page, { documents: [doc] })
  await page.route('**/api/library/doc-multi-memo/pdf', route => {
    route.fulfill({ status: 200, contentType: 'application/pdf', body: multipagePdf(3) })
  })
  await page.route('**/api/library/doc-multi-memo/translation/**', route => {
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ translation: 'Cached translation.', sentences: [] }),
    })
  })
  await page.route('**/api/pdf-text/**', route => route.fulfill({ json: { recovery: null } }))
  await gotoApp(page)
  await page.evaluate(({ memosByPage, rightPosition }) => {
    localStorage.setItem('easypaper_hydrated_doc-multi-memo', '1')
    localStorage.setItem('easypaper_reader_memoRightPosition', rightPosition)
    localStorage.setItem('easypaper_memos_doc-multi-memo', JSON.stringify(memosByPage))
    location.hash = '#viewer?id=doc-multi-memo'
  }, { memosByPage, rightPosition })
  await expect.poll(() => activeReader(page).locator('#viewer-scroll-container').evaluate(el => {
    const p1 = el.querySelector('.pdf-page-wrapper[data-page="1"]')
    const p2 = el.querySelector('.pdf-page-wrapper[data-page="2"]')
    return Boolean(p1?.querySelector('.textLayer') && p2?.offsetWidth && p1.offsetWidth * 2 < el.clientWidth)
  }), { timeout: 15000 }).toBe(true)
}

for (const mode of [
  { label: 'left', side: 'left', rightPosition: 'outside' },
  { label: 'right-outside', side: 'right', rightPosition: 'outside' },
  { label: 'right-between', side: 'right', rightPosition: 'between' },
]) {
  test(`pages with and without aligned memos stay horizontally aligned (${mode.label})`, async ({ page }) => {
    test.setTimeout(60000)
    await openMultipageViewerWithMemos(page, {
      page_1: [{
        id: 'memo-p1',
        pageNum: 1,
        sentenceIdx: 0,
        sentenceText: 'Page 1 anchor',
        content: 'Page 1 memo',
        x: 10,
        y: 10,
        alignment: mode.side,
        autoSize: false,
        width: 260,
        height: 180,
      }],
    }, { rightPosition: mode.rightPosition })

    const reader = activeReader(page)
    await expect(reader.locator(`.page-pair[data-page="1"] .memo-margin-${mode.side} .floating-memo`)).toBeVisible()

    const measure = () => reader.locator('#viewer-scroll-container').evaluate(scroll => {
      const s = scroll.getBoundingClientRect()
      const pair1 = scroll.querySelector('.page-pair[data-page="1"]')
      const pair2 = scroll.querySelector('.page-pair[data-page="2"]')
      const p1 = pair1.querySelector('.pdf-page-wrapper').getBoundingClientRect()
      const p2 = pair2.querySelector('.pdf-page-wrapper').getBoundingClientRect()
      const t1 = pair1.querySelector('.trans-page-block').getBoundingClientRect()
      const t2 = pair2.querySelector('.trans-page-block').getBoundingClientRect()
      const tb1 = pair1.querySelector('.page-memo-toolbar')?.getBoundingClientRect()
      const tb2 = pair2.querySelector('.page-memo-toolbar')?.getBoundingClientRect()
      return {
        pdfLeftDiff: Math.abs(p1.left - p2.left),
        pdfWidthDiff: Math.abs(p1.width - p2.width),
        transLeftDiff: Math.abs(t1.left - t2.left),
        transWidthDiff: Math.abs(t1.width - t2.width),
        toolbarLeftDiff: tb1 && tb2 ? Math.abs(tb1.left - tb2.left) : 0,
        toolbarOverPaper: tb1 ? tb1.left >= p1.left - 1 : true,
        paperInsideViewport: p1.left >= s.left - 1,
        transInsideViewport: t1.right <= s.right + 1,
      }
    })

    await expect.poll(measure).toEqual({
      pdfLeftDiff: 0,
      pdfWidthDiff: 0,
      transLeftDiff: 0,
      transWidthDiff: 0,
      toolbarLeftDiff: 0,
      toolbarOverPaper: true,
      paperInsideViewport: true,
      transInsideViewport: mode.rightPosition === 'outside' ? true : expect.any(Boolean),
    })

    // Deleting the last aligned memo removes shared margin space cleanly while keeping pages aligned.
    await reader.locator('.floating-memo[data-id="memo-p1"] .delete-btn').click()
    await reader.locator('.custom-confirm-modal .confirm-btn').click()
    await expect(reader.locator('.floating-memo[data-id="memo-p1"]')).toHaveCount(0)
    await expect(reader.locator('#viewer-scroll-container')).not.toHaveClass(/has-aligned-memos/)
    await expect.poll(() => reader.locator('#viewer-scroll-container').evaluate(scroll => {
      const p1 = scroll.querySelector('.pdf-page-wrapper[data-page="1"]').getBoundingClientRect()
      const p2 = scroll.querySelector('.pdf-page-wrapper[data-page="2"]').getBoundingClientRect()
      return Math.round(Math.abs(p1.left - p2.left))
    })).toBe(0)
  })
}

test('fit-width preserves paper width when only a later page has aligned memos', async ({ page }) => {
  test.setTimeout(60000)
  await openMultipageViewerWithMemos(page, {
    page_2: [{
      id: 'memo-p2',
      pageNum: 2,
      sentenceIdx: 0,
      sentenceText: 'Page 2 anchor',
      content: 'Page 2 memo',
      x: 10,
      y: 10,
      autoSize: false,
      width: 280,
      height: 180,
    }],
  })
  const reader = activeReader(page)
  const paperWidth = () => reader.locator('.pdf-page-wrapper[data-page="1"]').evaluate(el => el.offsetWidth)
  await reader.locator('#document-fit-width').click()
  await page.waitForTimeout(300)
  const beforeWidth = await paperWidth()

  await reader.locator('.page-pair[data-page="2"]').scrollIntoViewIfNeeded()
  const memo2 = reader.locator('.floating-memo[data-id="memo-p2"]')
  await expect(memo2).toBeVisible({ timeout: 15000 })
  await memo2.locator('[data-memo-align="left"]').click()
  await expect(reader.locator('#viewer-scroll-container')).toHaveClass(/has-aligned-memos/)
  await reader.locator('#document-fit-width').click()
  await page.waitForTimeout(300)

  expect(await paperWidth()).toBeCloseTo(beforeWidth, 0)
  const diff = await reader.locator('#viewer-scroll-container').evaluate(scroll => {
    const p1 = scroll.querySelector('.pdf-page-wrapper[data-page="1"]').getBoundingClientRect()
    const p2 = scroll.querySelector('.pdf-page-wrapper[data-page="2"]').getBoundingClientRect()
    const t1 = scroll.querySelector('.page-pair[data-page="1"] .trans-page-block').getBoundingClientRect()
    const t2 = scroll.querySelector('.page-pair[data-page="2"] .trans-page-block').getBoundingClientRect()
    return {
      pdfLeftDiff: Math.round(Math.abs(p1.left - p2.left)),
      transLeftDiff: Math.round(Math.abs(t1.left - t2.left)),
    }
  })
  expect(diff).toEqual({ pdfLeftDiff: 0, transLeftDiff: 0 })
})
