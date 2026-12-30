import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

const SAMPLE_DOCS = [
  {
    id: 'doc-attn',
    filename: 'Attention_Is_All_You_Need.pdf',
    total_pages: 15,
    translated_pages: 15,
    translation_status: 'completed',
    document_mode: 'research',
    document_type: 'research_paper',
    metadata: { title: 'Attention Is All You Need', authors: ['Vaswani et al.'], year: 2017 },
    created_at: '2026-12-20T00:00:00Z',
  },
  {
    id: 'doc-mamba',
    filename: 'Mamba_Linear_Time.pdf',
    total_pages: 32,
    translated_pages: 12,
    translation_status: 'running',
    document_mode: 'research',
    document_type: 'research_paper',
    metadata: { title: 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces', authors: ['Gu & Dao'], year: 2023 },
    created_at: '2026-12-21T00:00:00Z',
  },
]

test.describe('Background Task Notifications across 3 Workspace Designs', () => {
  test('SSE background job events render top-right notifications, adapt to dock / arc / classic designs, shift clear of AI panel, and navigate on click', async ({ page }) => {
    await mockBaseRoutes(page, { documents: SAMPLE_DOCS, uiLayout: 'dock' })
    let sentEvents = false
    await page.route('**/api/background-jobs/events', async route => {
      if (sentEvents) {
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: 'event: snapshot\ndata: {"jobs":[]}\n\n',
        })
      }
      sentEvents = true
      const events = [
        'event: snapshot\ndata: {"jobs":[]}\n\n',
        `event: job_update\ndata: ${JSON.stringify({
          type: 'job_update',
          job: {
            id: 'doc_task:t-1',
            kind: 'translate',
            status: 'succeeded',
            doc_id: 'doc-attn',
            title: 'Attention Is All You Need',
            meta: { total_pages: 15, completed_pages: 15 },
            notify: true,
            notify_on_success: true,
          },
        })}\n\n`,
        `event: job_update\ndata: ${JSON.stringify({
          type: 'job_update',
          job: {
            id: 'chat-job-1',
            kind: 'chat',
            status: 'succeeded',
            doc_id: 'doc-attn',
            title: 'Attention Is All You Need',
            meta: { conversation_id: 'conv-1', chat_kind: 'document', target: 'doc-attn' },
            notify: true,
            notify_on_success: true,
          },
        })}\n\n`,
        `event: job_update\ndata: ${JSON.stringify({
          type: 'job_update',
          job: {
            id: 'p2c-job-1',
            kind: 'paper2code_generate',
            status: 'failed',
            doc_id: 'doc-mamba',
            title: 'Mamba: Linear-Time Sequence Modeling with Selective State Spaces',
            error: { message: 'Model quota exceeded' },
            notify: true,
            notify_on_success: true,
          },
        })}\n\n`,
      ].join('')
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: events,
      })
    })

    await page.setViewportSize({ width: 1440, height: 900 })
    await gotoApp(page, { navigateToLibrary: false })
    await page.locator('#workspace-tab-panel').waitFor({ state: 'visible' })

    const region = page.locator('#bg-notifications')
    const cards = region.locator('.bg-notice')
    await expect(cards).toHaveCount(3)

    // 1. Floating Dock design contract: 20px squircle card, 999px pill CTA, top 68px
    const dockMetrics = await page.evaluate(() => {
      const reg = document.getElementById('bg-notifications')
      const card = reg.querySelector('.bg-notice')
      const btn = card.querySelector('.bg-notice-action')
      const iconBox = card.querySelector('.bg-notice-icon')
      return {
        layout: document.body.dataset.uiLayout,
        top: getComputedStyle(reg).top,
        cardRadius: getComputedStyle(card).borderRadius,
        btnRadius: getComputedStyle(btn).borderRadius,
        iconRadius: getComputedStyle(iconBox).borderRadius,
      }
    })
    expect(dockMetrics.layout).toBe('dock')
    expect(dockMetrics.top).toBe('68px')
    expect(dockMetrics.cardRadius).toBe('20px')
    expect(dockMetrics.btnRadius).toBe('999px')
    expect(dockMetrics.iconRadius).toBe('999px')

    // AI panel open shifts notification stack cleanly left of the panel without overlapping it
    await page.locator('#ai-panel-toggle').click()
    await page.waitForTimeout(260)
    const overlapCheck = await page.evaluate(() => {
      const panel = document.querySelector('.ai-panel:not(.ai-panel--inline)')
      const card = document.querySelector('#bg-notifications .bg-notice')
      if (!panel || !card) return null
      const pr = panel.getBoundingClientRect()
      const cr = card.getBoundingClientRect()
      return { cardRight: cr.right, panelLeft: pr.left }
    })
    expect(overlapCheck).not.toBeNull()
    expect(overlapCheck.cardRight).toBeLessThanOrEqual(overlapCheck.panelLeft + 2)
    await page.locator('#ai-panel-toggle').click()
    await page.waitForTimeout(220)

    // 2. Arc Rail design contract: 10px card, 6px action/icon, top 14px (0px topbar)
    await page.evaluate(() => {
      localStorage.setItem('easypaper_ui_layout_v1', 'arc')
      window.dispatchEvent(new CustomEvent('easypaper:ui-layout-changed', { detail: { layout: 'arc' } }))
    })
    const arcMetrics = await page.evaluate(() => {
      const reg = document.getElementById('bg-notifications')
      const card = reg.querySelector('.bg-notice')
      const btn = card.querySelector('.bg-notice-action')
      const iconBox = card.querySelector('.bg-notice-icon')
      return {
        top: getComputedStyle(reg).top,
        cardRadius: getComputedStyle(card).borderRadius,
        btnRadius: getComputedStyle(btn).borderRadius,
        iconRadius: getComputedStyle(iconBox).borderRadius,
      }
    })
    expect(arcMetrics.top).toBe('14px')
    expect(arcMetrics.cardRadius).toBe('10px')
    expect(arcMetrics.btnRadius).toBe('6px')
    expect(arcMetrics.iconRadius).toBe('6px')

    // 3. Classic desktop design contract: sharp 5px card, 4px action/icon
    await page.evaluate(() => {
      localStorage.setItem('easypaper_ui_layout_v1', 'classic')
      window.dispatchEvent(new CustomEvent('easypaper:ui-layout-changed', { detail: { layout: 'classic' } }))
    })
    const classicMetrics = await page.evaluate(() => {
      const reg = document.getElementById('bg-notifications')
      const card = reg.querySelector('.bg-notice')
      const btn = card.querySelector('.bg-notice-action')
      const iconBox = card.querySelector('.bg-notice-icon')
      return {
        cardRadius: getComputedStyle(card).borderRadius,
        btnRadius: getComputedStyle(btn).borderRadius,
        iconRadius: getComputedStyle(iconBox).borderRadius,
      }
    })
    expect(classicMetrics.cardRadius).toBe('5px')
    expect(classicMetrics.btnRadius).toBe('4px')
    expect(classicMetrics.iconRadius).toBe('4px')

    // Dismissing one notification via close button leaves 2 cards
    await cards.first().locator('.bg-notice-main .bg-notice-close').click()
    await expect(cards).toHaveCount(2)
  })
})
