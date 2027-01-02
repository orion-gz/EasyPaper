import { test, expect } from '@playwright/test'
import { gotoApp, mockBaseRoutes } from './helpers.js'

for (const width of [1280, 500]) {
  test(`settings controls share a right edge at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await mockBaseRoutes(page, { documents: [] })
    await gotoApp(page)
    const mobileToggle = page.locator('#mobile-sidebar-toggle')
    if (await mobileToggle.isVisible()) {
      const isOpen = await page.locator('#app-sidebar').evaluate(el => el.classList.contains('mobile-open'))
      if (!isOpen) await mobileToggle.click()
    }
    await page.locator('#sidebar-settings-btn').click()
    // The dialog grows while it opens, which moves every edge by up to 20px
    const dialog = page.locator('#settings-modal')
    await expect(dialog).toBeVisible()
    await dialog.evaluate(el => Promise.allSettled(el.getAnimations({ subtree: true }).map(animation => animation.finished)))

    const rightEdge = async locator => locator.evaluate(el => el.getBoundingClientRect().right)
    const centerY = async locator => locator.evaluate(el => {
      const { top, height } = el.getBoundingClientRect()
      return top + height / 2
    })
    const assertCentered = async (label, control) => {
      expect(Math.abs(await centerY(label) - await centerY(control))).toBeLessThan(1)
    }
    const picker = id => page.locator(`#${id}`).locator('..').locator('.provider-picker-btn')
    const switchEdge = async id => rightEdge(page.locator(`#${id} + .toggle-switch-track`))
    const pickerEdge = async id => rightEdge(picker(id))
    const assertAligned = async (left, right) => expect(Math.abs(await left() - await right())).toBeLessThan(3)

    const assertSwitchDividerSpacing = async (rows, sectionSelector, count) => {
      const measurements = await rows.evaluateAll((rows, sectionSelector) => {
        return rows.map((row, index) => {
          const upperDivider = row.getBoundingClientRect().top + parseFloat(getComputedStyle(row).borderTopWidth)
          const nextRow = rows[index + 1]
          const group = row.closest(sectionSelector)
          const lowerDivider = nextRow
            ? nextRow.getBoundingClientRect().top
            : group.getBoundingClientRect().bottom - parseFloat(getComputedStyle(group).borderBottomWidth)
          const track = row.querySelector('.toggle-switch-track').getBoundingClientRect()
          return {
            borderWidth: parseFloat(getComputedStyle(row).borderTopWidth),
            imbalance: Math.abs((track.top - upperDivider) - (lowerDivider - track.bottom)),
          }
        })
      }, sectionSelector)
      expect(measurements).toHaveLength(count)
      for (const row of measurements) {
        expect(row.borderWidth).toBeGreaterThan(0)
        expect(row.imbalance).toBeLessThan(1)
      }
    }

    await assertAligned(() => pickerEdge('setting-ui-layout'), () => pickerEdge('setting-ui-scale'))
    if (width === 1280) {
      await assertCentered(page.locator('label[for="setting-ui-locale"]'), picker('setting-ui-locale'))
    }
    if (width === 500) {
      const scaleSpacing = await page.locator('#setting-ui-scale-group').evaluate(row => {
        const label = row.querySelector('label').getBoundingClientRect()
        const help = row.querySelector('small').getBoundingClientRect()
        const picker = row.querySelector('.provider-picker-btn').getBoundingClientRect()
        return [help.top - label.bottom, picker.top - help.bottom]
      })
      expect(scaleSpacing.every(gap => gap >= 0)).toBe(true)
    }
    await page.locator('#settings-nav-translation').click()
    await assertAligned(() => switchEdge('setting-ignore-math'), () => pickerEdge('setting-target-lang'))
    await assertSwitchDividerSpacing(
      page.locator('#tab-translation .settings-switch-section .toggle-switch'), '.settings-switch-section', 3,
    )
    await page.locator('#settings-nav-viewer').click()
    await page.locator('#setting-focus-mode').locator('..').click()
    const zoomEdge = () => pickerEdge('setting-default-zoom')
    for (const id of [
      'setting-focus-mode', 'setting-focus-hide-overlays', 'setting-disable-hover-tooltip',
      'setting-disable-bookmark', 'setting-disable-figure-overlay', 'setting-reader-commandSearch',
      'setting-reader-referenceReturn',
    ]) await assertAligned(() => switchEdge(id), zoomEdge)
    await assertSwitchDividerSpacing(
      page.locator('#tab-viewer .reader-preferences > .toggle-switch'), '.reader-preferences', 4,
    )
    const viewerSwitches = await page.locator('#tab-viewer .toggle-switch-track:visible').evaluateAll(tracks =>
      tracks.map(track => track.getBoundingClientRect().right))
    expect(viewerSwitches.length).toBeGreaterThan(10)
    for (const edge of viewerSwitches) expect(Math.abs(edge - await zoomEdge())).toBeLessThan(3)
    await assertAligned(() => pickerEdge('setting-figure-overlay-trigger'), zoomEdge)
    const previewSpacing = await page.locator('.settings-preview-trigger').evaluate(row => {
      const { top, bottom } = row.getBoundingClientRect()
      const { borderTopWidth, borderBottomWidth } = getComputedStyle(row)
      const label = row.querySelector('label').getBoundingClientRect()
      const picker = row.querySelector('.provider-picker-btn').getBoundingClientRect()
      return [
        Math.min(label.top, picker.top) - top - parseFloat(borderTopWidth),
        bottom - Math.max(label.bottom, picker.bottom) - parseFloat(borderBottomWidth),
      ]
    })
    expect(Math.abs(previewSpacing[0] - previewSpacing[1])).toBeLessThan(1)
    if (width === 1280) {
      await assertCentered(page.locator('label[for="setting-figure-overlay-trigger"]'), picker('setting-figure-overlay-trigger'))
    }
    await assertAligned(() => pickerEdge('setting-reader-memoRightPosition'), zoomEdge)
    await assertAligned(() => pickerEdge('setting-reader-memoOverflow'), zoomEdge)
    await expect(page.locator('#tab-viewer')).toBeVisible()
    expect(await page.locator('#tab-viewer').evaluate(el => el.scrollWidth <= el.clientWidth + 2)).toBe(true)

    await page.locator('#settings-nav-model').click()
    const modelEdge = () => rightEdge(page.locator('#setting-default-ai-provider .provider-picker-btn'))
    await assertAligned(() => rightEdge(page.locator('#setting-ollama-host')), modelEdge)
    if (width === 1280) {
      await assertCentered(page.locator('label[for="setting-ollama-host"]'), page.locator('#setting-ollama-host'))
    }
    await assertAligned(() => rightEdge(page.locator('#setting-openalex-mailto')), modelEdge)
    await expect(page.locator('#system-settings-form .settings-subcard')).toHaveCount(0)
    await assertAligned(() => rightEdge(page.locator('#setting-pdf-parser-picker .provider-picker-btn')), modelEdge)
    // The default picker's effort control is a <details> too: open the per-feature one.
    await page.locator('#tab-model details', { has: page.locator('#setting-trans-provider') }).evaluate(el => { el.open = true })
    for (const name of ['trans', 'analysis', 'chat', 'library', 'whiteboard', 'paper2code', 'figure']) {
      await assertAligned(() => switchEdge(`setting-${name}-same-as-default`), modelEdge)
    }
  })
}
