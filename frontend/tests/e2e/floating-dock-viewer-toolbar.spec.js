import { test, expect } from '@playwright/test'
import { activeReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A } from './helpers.js'

const docFixture = {
  id: 'doc-dock-toolbar',
  filename: 'DockToolbar.pdf',
  total_pages: 1,
  metadata: { title: 'Floating Dock Toolbar Verification' },
  translated_pages: [],
  document_mode: 'research',
  document_type: 'research_paper',
}

async function openViewerInLayout(page, uiLayout = 'dock') {
  await mockBaseRoutes(page, { documents: [docFixture], uiLayout })
  await page.route('**/api/library/doc-dock-toolbar/pdf', route => {
    route.fulfill({ status: 200, contentType: 'application/pdf', body: SAMPLE_PDF_A })
  })
  await gotoApp(page, { navigateToLibrary: false })
  await page.locator('#page-dashboard.active').waitFor({ state: 'visible', timeout: 20000 })
  await page.evaluate(() => {
    localStorage.setItem('easypaper_hydrated_doc-dock-toolbar', '1')
    location.hash = '#viewer?id=doc-dock-toolbar'
  })
  const reader = activeReader(page)
  await expect(reader.locator('#viewer-screen.active')).toBeVisible({ timeout: 20000 })
  await expect(reader.locator('.pdf-page-wrapper[data-page="1"]')).toBeVisible({ timeout: 20000 })
  return reader
}

test('Floating Dock 뷰어 우측 툴바: 세로→가로 케밥 토글, 상태 유지, 모든 버튼 플로팅 원형 통일, 아래 화살표 케밥 메뉴', async ({ page }) => {
  const reader = await openViewerInLayout(page, 'dock')
  const toggleBtn = reader.locator('#dock-tools-toggle-btn')
  const kebabBtn = reader.locator('#toolbar-kebab-btn')
  const kebabMenu = reader.locator('#toolbar-kebab-menu')
  const topbarRight = reader.locator('#viewer-topbar .topbar-right')

  // 1. 초기 접힘 상태: 세로 케밥(0deg)만 표시되고 왼쪽 버튼들은 접혀 있음
  await expect(toggleBtn).toBeVisible()
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false')
  await expect(topbarRight).not.toHaveClass(/dock-tools-open/)

  const initialIconTransform = await toggleBtn.locator('svg').evaluate(el => getComputedStyle(el).transform)
  expect(initialIconTransform).toBe('none')

  for (const id of ['#image-extract-indicator', '#viewer-refresh-btn', '#capture-area-btn', '#chat-toggle-btn', '#document-find', '#toolbar-kebab-btn']) {
    const vis = await reader.locator(id).evaluate(el => getComputedStyle(el).visibility)
    expect(vis, `${id} should be hidden when collapsed`).toBe('hidden')
  }

  // 2. 첫 번째 클릭: 가로 케밥(90deg)으로 전환되며 왼쪽에 모든 버튼이 나열됨
  await toggleBtn.click()
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(topbarRight).toHaveClass(/dock-tools-open/)
  await expect.poll(async () => {
    const matrix = await toggleBtn.locator('svg').evaluate(el => getComputedStyle(el).transform)
    return matrix
  }).toMatch(/^matrix\(0,\s*1,\s*-1,\s*0,/)

  // 모든 나열 버튼이 동일한 34x34 원형 플로팅 버튼 스타일을 갖는지 검증 (#capture-area-btn, #chat-toggle-btn 포함)
  const expectedOrder = [
    '#image-extract-indicator',
    '#viewer-refresh-btn',
    '#capture-area-btn',
    '#chat-toggle-btn',
    '#document-find',
    '#toolbar-kebab-btn',
    '#dock-tools-toggle-btn',
  ]
  await expect.poll(async () => {
    const opacities = await Promise.all(
      expectedOrder.map(sel => reader.locator(sel).evaluate(el => Number(getComputedStyle(el).opacity))),
    )
    return opacities.every(v => v === 1)
  }).toBe(true)

  const metrics = await Promise.all(expectedOrder.map(sel =>
    reader.locator(sel).evaluate(el => {
      const s = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      return {
        id: el.id,
        left: r.left,
        width: Math.round(r.width),
        height: Math.round(r.height),
        borderRadius: s.borderRadius,
        backgroundColor: s.backgroundColor,
        borderTopWidth: s.borderTopWidth,
        borderTopStyle: s.borderTopStyle,
        boxShadow: s.boxShadow,
        visibility: s.visibility,
      }
    }),
  ))

  for (let i = 1; i < metrics.length; i += 1) {
    expect(metrics[i].left, `${metrics[i - 1].id} should be left of ${metrics[i].id}`).toBeGreaterThan(metrics[i - 1].left)
  }

  const refStyle = metrics.find(m => m.id === 'viewer-refresh-btn')
  for (const id of ['image-extract-indicator', 'viewer-refresh-btn', 'capture-area-btn', 'chat-toggle-btn', 'document-find', 'toolbar-kebab-btn']) {
    const item = metrics.find(m => m.id === id)
    expect(item.visibility, `${id} visibility`).toBe('visible')
    expect(item.width, `${id} width`).toBe(34)
    expect(item.height, `${id} height`).toBe(34)
    expect(item.borderRadius, `${id} borderRadius`).toBe('999px')
    expect(item.borderTopWidth, `${id} borderWidth`).toBe('1px')
    expect(item.borderTopStyle, `${id} borderStyle`).toBe('solid')
    expect(item.boxShadow, `${id} boxShadow`).toBe(refStyle.boxShadow)
    expect(item.boxShadow, `${id} non-empty boxShadow`).not.toBe('none')
    expect(item.backgroundColor, `${id} backgroundColor`).toBe(refStyle.backgroundColor)
    expect(item.backgroundColor, `${id} non-transparent`).not.toBe('rgba(0, 0, 0, 0)')
  }

  // 기존 케밥 메뉴 버튼은 아래 방향 화살표(< 아래방향 / chevronDown) 아이콘을 표시
  const iconVis = await kebabBtn.evaluate(el => ({
    defaultDisplay: getComputedStyle(el.querySelector('.toolbar-kebab-icon-default')).display,
    dockDisplay: getComputedStyle(el.querySelector('.toolbar-kebab-icon-dock')).display,
  }))
  expect(iconVis.defaultDisplay).toBe('none')
  expect(iconVis.dockDisplay).toBe('block')

  // 3. 상태 유지 검증: 바깥 영역 클릭 / 다른 도구 버튼 클릭 / 케밥 메뉴 열고 닫기 후에도 나열 상태가 유지됨
  await reader.locator('.pdf-page-wrapper[data-page="1"]').click({ position: { x: 40, y: 40 } })
  await expect(topbarRight).toHaveClass(/dock-tools-open/)
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true')

  // 케밥 메뉴 버튼 클릭 -> 기존 케밥 메뉴 열림 + 툴바 나열 유지
  await kebabBtn.click()
  await expect(kebabMenu).toBeVisible()
  await expect(kebabBtn).toHaveAttribute('aria-expanded', 'true')
  await expect(topbarRight).toHaveClass(/dock-tools-open/)

  // 바깥 클릭 -> 케밥 메뉴만 닫히고, 툴바 나열은 계속 유지
  await reader.locator('.pdf-page-wrapper[data-page="1"]').click({ position: { x: 40, y: 40 } })
  await expect(kebabMenu).toBeHidden()
  await expect(topbarRight).toHaveClass(/dock-tools-open/)

  // 도구 패널 버튼 클릭 -> 패널 열리고 툴바 나열 유지 + 활성 스타일 적용
  await reader.locator('#chat-toggle-btn').click()
  await expect(reader.locator('#chat-sidebar')).toBeVisible()
  await expect(topbarRight).toHaveClass(/dock-tools-open/)
  await reader.locator('#chat-toggle-btn').click()
  await expect(reader.locator('#chat-sidebar')).toBeHidden()

  // 4. 두 번째 클릭: 버튼 나열 해제 + 열려 있던 케밥 메뉴도 함께 닫힘 + 세로 케밥 복귀
  await kebabBtn.click()
  await expect(kebabMenu).toBeVisible()
  await toggleBtn.click()
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false')
  await expect(topbarRight).not.toHaveClass(/dock-tools-open/)
  await expect(kebabMenu).toBeHidden()
  await expect.poll(async () => toggleBtn.locator('svg').evaluate(el => getComputedStyle(el).transform)).toBe('none')
})

test('Classic 레이아웃에서는 dock 전용 토글이 숨겨지고 기존 세로 케밥 버튼이 유지된다', async ({ page }) => {
  const reader = await openViewerInLayout(page, 'classic')
  const toggleBtn = reader.locator('#dock-tools-toggle-btn')
  const kebabBtn = reader.locator('#toolbar-kebab-btn')

  await expect(toggleBtn).toBeHidden()
  await expect(kebabBtn).toBeVisible()
  const iconVis = await kebabBtn.evaluate(el => ({
    defaultDisplay: getComputedStyle(el.querySelector('.toolbar-kebab-icon-default')).display,
    dockDisplay: getComputedStyle(el.querySelector('.toolbar-kebab-icon-dock')).display,
  }))
  expect(iconVis.defaultDisplay).not.toBe('none')
  expect(iconVis.dockDisplay).toBe('none')

  await kebabBtn.click()
  await expect(reader.locator('#toolbar-kebab-menu')).toBeVisible()
})
