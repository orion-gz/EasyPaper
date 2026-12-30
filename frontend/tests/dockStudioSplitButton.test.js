import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveDockStudioClickAction } from '../src/workspaceLayoutChrome.js'

test('resolveDockStudioClickAction opens menu when no recent Studio page is stored yet', () => {
  assert.equal(
    resolveDockStudioClickAction({
      lastStudioPage: null,
      activePage: 'dashboard',
      activeIsDocument: false,
      hasDocTabs: false,
      clickedCaret: false,
      menuOpen: false,
    }),
    'toggle-menu',
  )
  assert.equal(
    resolveDockStudioClickAction({
      lastStudioPage: 'unknown',
      activePage: 'library',
      activeIsDocument: false,
      hasDocTabs: true,
      clickedCaret: false,
      menuOpen: false,
    }),
    'toggle-menu',
  )
})

test('resolveDockStudioClickAction navigates directly on label click from another tab, and opens menu on caret click', () => {
  for (const activePage of ['dashboard', 'library', 'notes', 'graph']) {
    assert.equal(
      resolveDockStudioClickAction({
        lastStudioPage: 'history',
        activePage,
        activeIsDocument: false,
        hasDocTabs: false,
        clickedCaret: false,
        menuOpen: false,
      }),
      'navigate-recent',
      `expected navigate-recent from ${activePage}`,
    )

    assert.equal(
      resolveDockStudioClickAction({
        lastStudioPage: 'history',
        activePage,
        activeIsDocument: false,
        hasDocTabs: false,
        clickedCaret: true,
        menuOpen: false,
      }),
      'toggle-menu',
      `expected caret to open menu directly from ${activePage}`,
    )
  }
})

test('resolveDockStudioClickAction toggles menu when already on a Studio page or when menu is open', () => {
  for (const studioPage of ['chats', 'history', 'whiteboard', 'paper2code', 'writing']) {
    assert.equal(
      resolveDockStudioClickAction({
        lastStudioPage: studioPage,
        activePage: studioPage,
        activeIsDocument: false,
        hasDocTabs: false,
        clickedCaret: false,
        menuOpen: false,
      }),
      'toggle-menu',
    )
    assert.equal(
      resolveDockStudioClickAction({
        lastStudioPage: studioPage,
        activePage: studioPage,
        activeIsDocument: false,
        hasDocTabs: true,
        clickedCaret: false,
        menuOpen: false,
      }),
      'toggle-menu',
    )
  }

  // Clicking label while the floating menu is already open dismisses it instead of navigating
  assert.equal(
    resolveDockStudioClickAction({
      lastStudioPage: 'history',
      activePage: 'dashboard',
      activeIsDocument: false,
      hasDocTabs: false,
      clickedCaret: false,
      menuOpen: true,
    }),
    'toggle-menu',
  )
})

test('resolveDockStudioClickAction navigates directly from a document tab in morphed circular-icon mode', () => {
  // Even if lastActivePage was a Studio page before switching to a document tab,
  // activeIsDocument=true means the Studio button is currently inactive and should jump back to it.
  assert.equal(
    resolveDockStudioClickAction({
      lastStudioPage: 'history',
      activePage: 'history',
      activeIsDocument: true,
      hasDocTabs: true,
      clickedCaret: false,
      menuOpen: false,
    }),
    'navigate-recent',
  )
  assert.equal(
    resolveDockStudioClickAction({
      lastStudioPage: 'history',
      activePage: 'dashboard',
      activeIsDocument: false,
      hasDocTabs: true,
      clickedCaret: true,
      menuOpen: false,
    }),
    'navigate-recent',
  )
})
