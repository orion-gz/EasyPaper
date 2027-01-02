import { test, expect } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"
import { activeReader, evaluateReader, mockBaseRoutes, gotoApp, SAMPLE_PDF_A, SAMPLE_PDF_CITATION, waitForReaderReady } from "./helpers.js"

const documentFixture = {
  id: "doc-accessibility",
  filename: "Accessible.pdf",
  total_pages: 1,
  metadata: { title: "Accessible document" },
  translated_pages: [],
  document_mode: "research",
  document_type: "research_paper",
  processing: {
    badge: "external_transfer",
    transfer_items: ["document_text"],
  },
}

async function openViewer(page) {
  await mockBaseRoutes(page, { documents: [documentFixture] })
  await page.route("**/api/library/doc-accessibility/pdf", route => {
    route.fulfill({ status: 200, contentType: "application/pdf", body: SAMPLE_PDF_A })
  })
  await gotoApp(page)
  await page.evaluate(() => {
    localStorage.setItem("easypaper_hydrated_doc-accessibility", "1")
    location.hash = "#viewer?id=doc-accessibility"
  })
  await expect(activeReader(page).locator("#viewer-screen.active")).toBeVisible()
  await expect(activeReader(page).locator(`.pdf-page-wrapper[data-page="1"]`)).toBeVisible()
  await waitForReaderReady(page)
}

test("뷰어 핵심 화면이 WCAG 2.2 AA 자동 검사를 통과한다", async ({ page }) => {
  await openViewer(page)

  const results = await new AxeBuilder({ page })
    .include([".workspace-document-frame:not([hidden])", "#viewer-screen"])
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze()

  expect(results.violations).toEqual([])
})

test("뷰어 툴바를 Tab만으로 논리적인 순서로 이동하고 포커스를 식별한다", async ({ page }) => {
  await openViewer(page)

  const tabOrder = [
    "#outline-toggle-btn",
    "#doc-title-edit-btn",
    "#image-extract-indicator",
    "#viewer-refresh-btn",
    "#capture-area-btn",
    "#chat-toggle-btn",
    "#toolbar-kebab-btn",
  ]

  await activeReader(page).locator(tabOrder[0]).focus()
  for (let index = 0; index < tabOrder.length; index += 1) {
    const control = activeReader(page).locator(tabOrder[index])
    await expect(control).toBeFocused()
    if (index < tabOrder.length - 1) await page.keyboard.press("Tab")
  }

  const focusStyle = await activeReader(page).locator("#toolbar-kebab-btn").evaluate(element => {
    const style = getComputedStyle(element)
    return { style: style.outlineStyle, width: style.outlineWidth }
  })
  expect(focusStyle.style).not.toBe("none")
  expect(focusStyle.width).not.toBe("0px")
})

test("하단 캡처 버튼은 페이지 이동 버튼 앞에서 키보드로 접근한다", async ({ page }) => {
  await openViewer(page)
  const button = activeReader(page).locator('#floating-scroll-nav #pin-capture-btn')
  await button.focus()
  await page.keyboard.press('Tab')
  await expect(activeReader(page).locator('#scroll-page-up-btn')).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(button).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(activeReader(page).locator('.pdf-crop-overlay')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(button).toBeFocused()
})

test("열린 채팅 패널과 메뉴도 WCAG 2.2 AA 자동 검사를 통과한다", async ({ page }) => {
  await openViewer(page)

  await expect(activeReader(page).locator("#chat-sidebar")).toBeHidden()
  await activeReader(page).locator("#chat-toggle-btn").press("Enter")
  await expect(activeReader(page).locator("#chat-sidebar")).toBeVisible()
  await activeReader(page).locator("#toolbar-kebab-btn").press("Space")
  await expect(activeReader(page).locator("#toolbar-kebab-menu")).toBeVisible()
  await expect(activeReader(page).locator("#toolbar-kebab-btn")).toHaveAttribute("aria-haspopup", "dialog")
  await expect(activeReader(page).locator("#toolbar-kebab-menu")).toHaveAttribute("role", "dialog")

  const results = await new AxeBuilder({ page })
    .include([".workspace-document-frame:not([hidden])", "#viewer-screen"])
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze()

  expect(results.violations).toEqual([])
})

test("메뉴와 개요를 키보드로 열고 Escape로 원래 트리거에 복귀한다", async ({ page }) => {
  await openViewer(page)

  const menuButton = activeReader(page).locator("#toolbar-kebab-btn")
  await menuButton.focus()
  await menuButton.press("Enter")
  await expect(menuButton).toHaveAttribute("aria-expanded", "true")
  await expect(activeReader(page).locator("#viewer-reading-mode-btn")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(menuButton).toBeFocused()
  await expect(menuButton).toHaveAttribute("aria-expanded", "false")

  const outlineButton = activeReader(page).locator("#outline-toggle-btn")
  await outlineButton.focus()
  await outlineButton.press("Enter")
  await expect(outlineButton).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Escape")
  await expect(outlineButton).toBeFocused()
  await expect(outlineButton).toHaveAttribute("aria-expanded", "false")
})

test("케밥 메뉴의 정보 항목이 문서 정보 다이얼로그를 연다", async ({ page }) => {
  await openViewer(page)

  const menuButton = activeReader(page).locator("#toolbar-kebab-btn")
  await menuButton.click()
  await activeReader(page).locator("#viewer-document-info-btn").click()

  const modal = activeReader(page).locator("#viewer-document-info-modal")
  await expect(modal).toBeVisible()
  await expect(modal).toHaveAttribute("role", "dialog")
  await expect(activeReader(page).locator("#viewer-document-info-name")).toHaveText("Accessible document")
  await expect(activeReader(page).locator("#viewer-document-info-filename")).toHaveText("Accessible.pdf")
  await expect(activeReader(page).locator("#viewer-document-type-chip")).not.toBeEmpty()
  await expect(activeReader(page).locator("#viewer-processing-badge")).toHaveText("외부 전송")
  await expect(activeReader(page).locator("#toolbar-kebab-menu")).toBeHidden()

  await page.keyboard.press("Escape")
  await expect(modal).toBeHidden()
  await expect(menuButton).toBeFocused()
})

test("채팅 패널과 리사이저를 키보드로 조작하고 닫을 때 포커스를 복귀한다", async ({ page }) => {
  await openViewer(page)

  const toggle = activeReader(page).locator("#chat-toggle-btn")
  await expect(activeReader(page).locator("#chat-sidebar")).toBeHidden()
  await toggle.click()
  await expect(activeReader(page).locator("#chat-sidebar")).toBeVisible()

  const resizer = activeReader(page).locator("#chat-resizer")
  await resizer.focus()
  const initial = Number(await resizer.getAttribute("aria-valuenow"))
  await resizer.press("ArrowLeft")
  await expect(resizer).toHaveAttribute("aria-valuenow", String(initial + 10))
  await resizer.press("Shift+ArrowRight")
  await expect(resizer).toHaveAttribute("aria-valuenow", String(initial - 30))
  await resizer.press("Home")
  await expect(resizer).toHaveAttribute("aria-valuenow", "360")

  await activeReader(page).locator("#document-tool-notes").press("Escape")
  await expect(activeReader(page).locator("#chat-sidebar")).toBeHidden()
  await expect(toggle).toBeFocused()
})

test("인용 오버레이를 키보드로 열고 Escape로 트리거에 복귀한다", async ({ page }) => {
  const citationDocument = {
    id: "doc-C",
    filename: "Citation.pdf",
    total_pages: 1,
    metadata: { title: "Citation Sample Paper" },
    translated_pages: [],
  }
  await mockBaseRoutes(page, { documents: [citationDocument] })
  await page.route("**/api/library/doc-C/pdf", route => {
    route.fulfill({ status: 200, contentType: "application/pdf", body: SAMPLE_PDF_CITATION })
  })
  await page.route("**/api/library/doc-C/references", route => {
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ references: { "1": "Vaswani et al. Attention Is All You Need. 2017." } }),
    })
  })

  await gotoApp(page)
  await page.evaluate(() => { location.hash = "#viewer?id=doc-C" })
  const trigger = activeReader(page).locator(".citation-marker-box").first()
  await expect(trigger).toBeVisible()
  await trigger.focus()
  await trigger.press("Space")

  const tooltip = activeReader(page).locator(".citation-tooltip")
  await expect(tooltip).toBeVisible()
  await expect(trigger).toHaveAttribute("aria-expanded", "true")
  await expect(tooltip.locator(".citation-tooltip-resolve-btn")).toBeFocused()

  await page.keyboard.press("Escape")
  await expect(tooltip).toBeHidden()
  await expect(trigger).toHaveAttribute("aria-expanded", "false")
  await expect(trigger).toBeFocused()
})
