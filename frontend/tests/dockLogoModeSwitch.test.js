import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveDockBrandClickAction,
  computeModeMergeDelta,
} from '../src/workspaceLayoutChrome.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CSS_PATH = resolve(__dirname, '../src/styles/workspace-layouts.css')

test('resolveDockBrandClickAction opens dashboard when mode pill is visible and switches mode when merged or hidden', () => {
  assert.deepEqual(
    resolveDockBrandClickAction({ hasDocTabs: false, currentMode: 'research', modePillHidden: false, generalModeAvailable: true }),
    { action: 'open-dashboard', targetMode: null },
  )
  assert.deepEqual(
    resolveDockBrandClickAction({ hasDocTabs: false, currentMode: 'general', modePillHidden: false, generalModeAvailable: true }),
    { action: 'open-dashboard', targetMode: null },
  )

  assert.deepEqual(
    resolveDockBrandClickAction({ hasDocTabs: true, currentMode: 'research', modePillHidden: false, generalModeAvailable: true }),
    { action: 'switch-mode', targetMode: 'general' },
  )
  assert.deepEqual(
    resolveDockBrandClickAction({ hasDocTabs: true, currentMode: 'general', modePillHidden: false, generalModeAvailable: true }),
    { action: 'switch-mode', targetMode: 'research' },
  )

  // Narrow viewport where .dock-mode-pill is hidden via CSS media query
  assert.deepEqual(
    resolveDockBrandClickAction({ hasDocTabs: false, currentMode: 'research', modePillHidden: true, generalModeAvailable: true }),
    { action: 'switch-mode', targetMode: 'general' },
  )

  // Respects rollout disablement of general mode
  assert.deepEqual(
    resolveDockBrandClickAction({ hasDocTabs: true, currentMode: 'research', modePillHidden: false, generalModeAvailable: false }),
    { action: 'open-dashboard', targetMode: null },
  )
  assert.deepEqual(
    resolveDockBrandClickAction({ hasDocTabs: true, currentMode: 'general', modePillHidden: false, generalModeAvailable: false }),
    { action: 'switch-mode', targetMode: 'research' },
  )
})

test('computeModeMergeDelta calculates center-to-center vector from mode pill to brand logo', () => {
  const delta = computeModeMergeDelta({
    pillBox: { left: 118, top: 2, width: 120, height: 28 },
    logoBox: { left: 0, top: 0, width: 32, height: 32 },
  })
  assert.deepEqual(delta, { dx: -162, dy: 0 })

  assert.equal(
    computeModeMergeDelta({
      pillBox: { left: 118, top: 2, width: 0, height: 28 },
      logoBox: { left: 0, top: 0, width: 32, height: 32 },
    }),
    null,
  )
  assert.equal(
    computeModeMergeDelta({
      pillBox: { left: 118, top: 2, width: 120, height: 28 },
      logoBox: { left: 0, top: 0, width: 0, height: 0 },
    }),
    null,
  )
})

test('workspace-layouts.css defines logo merge animation, swap affordance, tooltip, and reduced-motion rules', () => {
  const css = readFileSync(CSS_PATH, 'utf8')
  assert.match(css, /\.dock-brand-mode-badge\b/)
  assert.match(css, /\.dock-brand-swap-icon\b/)
  assert.match(css, /\.dock-brand-tip\b/)
  assert.match(css, /\.dock-mode-merge-ghost\b/)
  assert.match(css, /@keyframes\s+dock-logo-absorb\b/)
  assert.match(css, /@keyframes\s+dock-logo-merge-ring\b/)
  assert.match(css, /@keyframes\s+dock-brand-swap-merge-peek\b/)

  const reducedStart = css.indexOf('@media (prefers-reduced-motion: reduce)')
  assert.ok(reducedStart !== -1, 'expected prefers-reduced-motion block')
  const reducedBlock = css.slice(reducedStart)
  for (const selector of ['.dock-brand-mode-badge', '.dock-brand-swap-icon', '.dock-brand-tip']) {
    assert.ok(reducedBlock.includes(selector), `expected ${selector} inside prefers-reduced-motion block`)
  }
})
