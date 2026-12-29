import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

const DOCS = [{
  id: 'doc-1', filename: 'paper.pdf', total_pages: 10, created_at: '2026-12-01T00:00:00Z',
  document_mode: 'research', document_type: 'research_paper', translated_pages: [], metadata: { title: 'Paper One' },
}]

async function openDashboard(page, insightsHandler) {
  await mockBaseRoutes(page, { documents: DOCS })
  await page.route('**/api/library/dashboard', route => route.fulfill({
    json: { stats: { total_papers: 7 }, heatmap: [], recent_questions: [], recent_notes: [], recent_papers: [] },
  }))
  await page.route('**/api/library/dashboard/insights', insightsHandler)
  await gotoApp(page)
  await page.locator('.sidebar-nav-item[data-page="dashboard"]').click()
}

test('the dashboard shows its data while the AI insights are still being written', async ({ page }) => {
  let release
  const pending = new Promise(resolve => { release = resolve })
  await openDashboard(page, async route => {
    await pending
    await route.fulfill({ json: { insights: [{ type: 'mentor_advice', message: 'Compare the two baselines.' }] } })
  })
  const root = page.locator('#page-dashboard')
  await expect(root.locator('.dash-stat-value').first()).toHaveText('7')
  // Only the insights card is still a placeholder.
  await expect(root.locator('.dash-card-insights .skel').first()).toBeVisible()
  await expect(root.locator('.dash-stat-grid .skel')).toHaveCount(0)

  release()
  await expect(root.locator('.dash-insight-item')).toHaveText('Compare the two baselines.')
  await expect(root.locator('.dash-card-insights .skel')).toHaveCount(0)
})

test('a failed insights request stays inside its card and can be retried', async ({ page }) => {
  let offline = true
  await openDashboard(page, route => offline
    ? route.abort()
    : route.fulfill({ json: { insights: [{ type: 'encouragement', message: 'Good progress.' }] } }))
  const root = page.locator('#page-dashboard')
  await expect(root.locator('.dash-stat-value').first()).toHaveText('7')
  const alert = root.locator('.dash-card-insights [role="alert"]')
  await expect(alert).toContainText('AI 인사이트를 불러오지 못했습니다.')
  await expect(root.locator('[role="alert"]')).toHaveCount(1)
  offline = false
  await alert.locator('button').click()
  await expect(root.locator('.dash-insight-item')).toHaveText('Good progress.')
})
