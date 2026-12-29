import { test, expect } from '@playwright/test'
import { mockBaseRoutes, gotoApp } from './helpers.js'

// Fonts and KaTeX are bundled: the app must work offline and never ping CDNs.
test('app loads fonts and KaTeX without third-party requests', async ({ page }) => {
  const external = []
  page.on('request', request => {
    const { hostname } = new URL(request.url())
    if (/^https?:/.test(request.url()) && !['localhost', '127.0.0.1'].includes(hostname)) external.push(request.url())
  })
  await mockBaseRoutes(page)
  await gotoApp(page)
  const math = await page.evaluate(() => window.katex.renderToString('x^2', { throwOnError: false }))
  expect(math).toContain('katex')
  expect(await page.evaluate(() => typeof window.renderMathInElement)).toBe('function')
  expect(await page.evaluate(async () => {
    await document.fonts.load('16px "Pretendard Variable"', '가')
    return document.fonts.check('16px "Pretendard Variable"', '가')
  })).toBe(true)
  expect(external).toEqual([])
})
