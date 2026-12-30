import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import { createNotificationCenter } from '../src/notificationCenter.js'

function fakeElement(tag = 'div') {
  const listeners = new Map()
  const children = []
  const attrs = new Map()
  const classes = new Set()
  let inner = ''
  const el = {
    tagName: tag.toUpperCase(),
    dataset: {},
    style: {
      vars: {},
      setProperty(k, v) { this.vars[k] = v },
    },
    get className() { return [...classes].join(' ') },
    set className(val) {
      classes.clear()
      for (const token of String(val || '').split(/\s+/).filter(Boolean)) classes.add(token)
    },
    classList: {
      add: (...names) => names.forEach(n => classes.add(n)),
      remove: (...names) => names.forEach(n => classes.delete(n)),
      contains: name => classes.has(name),
    },
    textContent: '',
    get innerHTML() { return inner },
    set innerHTML(val) { inner = String(val) },
    children,
    parentNode: null,
    appendChild(child) {
      child.parentNode = el
      children.push(child)
      return child
    },
    prepend(child) {
      child.parentNode = el
      children.unshift(child)
      return child
    },
    remove() {
      if (!el.parentNode) return
      const idx = el.parentNode.children.indexOf(el)
      if (idx >= 0) el.parentNode.children.splice(idx, 1)
      el.parentNode = null
    },
    setAttribute(k, v) { attrs.set(k, String(v)) },
    getAttribute(k) { return attrs.get(k) ?? null },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) || []) fn(event)
    },
    querySelector(selector) {
      const cls = selector.startsWith('.') ? selector.slice(1) : null
      const stack = [...children]
      while (stack.length) {
        const node = stack.shift()
        if (cls && node.classList.contains(cls)) return node
        if (!cls && node.tagName.toLowerCase() === selector.toLowerCase()) return node
        stack.push(...node.children)
      }
      return null
    },
  }
  return el
}

test('createNotificationCenter stacks up to maxVisible, deduplicates by id, pauses on hover/focus, and fires actions', () => {
  const container = fakeElement('div')
  const timers = new Map()
  let nextTimerId = 1
  let currentNow = 1000

  const center = createNotificationCenter({
    containerEl: container,
    createElement: fakeElement,
    getDismissLabel: () => 'Close',
    setTimer: (fn, ms) => {
      const id = nextTimerId++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimer: id => timers.delete(id),
    now: () => currentNow,
    maxVisible: 2,
    isReducedMotion: () => true,
  })

  let jumped = 0
  const id1 = center.notify({
    id: 'job-1',
    kind: 'translate',
    tone: 'success',
    title: 'Translation complete',
    target: 'Attention Is All You Need',
    meta: '12p',
    kindLabel: 'Translation',
    actionLabel: 'Open',
    onAction: () => { jumped += 1 },
    durationMs: 6500,
  })
  assert.equal(id1, 'job-1')
  assert.equal(center.count(), 1)
  assert.equal(container.children.length, 1)
  const card1 = container.children[0]
  assert.equal(card1.dataset.tone, 'success')
  assert.equal(card1.dataset.kind, 'translate')
  assert.equal(card1.getAttribute('role'), 'status')

  // Hover pauses auto-dismiss and resumes remaining duration
  currentNow = 3500
  card1.dispatch('mouseenter')
  assert.equal(timers.size, 0)
  currentNow = 8000
  card1.dispatch('mouseleave')
  assert.equal(timers.size, 1)
  const resumed = [...timers.values()][0]
  assert.equal(resumed.ms, 4000)

  // Clicking action button invokes callback and dismisses
  const actionBtn = card1.querySelector('.bg-notice-action')
  assert.ok(actionBtn)
  actionBtn.dispatch('click', { stopPropagation() {} })
  assert.equal(jumped, 1)
  assert.equal(center.count(), 0)

  // Stacking caps at maxVisible (2) and deduplicates identical id
  center.notify({ id: 'a', kind: 'chat', tone: 'success', title: 'A', durationMs: 6500 })
  center.notify({ id: 'b', kind: 'paper2code_generate', tone: 'error', title: 'B', durationMs: 10000 })
  assert.equal(container.children[0].getAttribute('role'), 'alert')
  center.notify({ id: 'b', kind: 'paper2code_generate', tone: 'success', title: 'B updated', durationMs: 6500 })
  assert.equal(center.count(), 2)
  center.notify({ id: 'c', kind: 'whiteboard_auto_build', tone: 'success', title: 'C', durationMs: 6500 })
  assert.equal(center.count(), 2)
  assert.deepEqual(container.children.map(el => el.dataset.noticeId), ['c', 'b'])

  center.clear()
  assert.equal(center.count(), 0)
  assert.equal(container.children.length, 0)
})

test('notifications.css defines distinct visual contracts for dock, arc, and classic layouts without banned slop patterns', () => {
  const cssPath = path.resolve(import.meta.dirname, '../src/styles/notifications.css')
  const css = fs.readFileSync(cssPath, 'utf8')
  assert.match(css, /body\[data-ui-layout="dock"\]:not\(\.minimal-ui\)\s+\.bg-notice\b/)
  assert.match(css, /body\[data-ui-layout="arc"\]:not\(\.minimal-ui\)\s+\.bg-notice\b/)
  assert.match(css, /body\[data-ui-layout="classic"\]:not\(\.minimal-ui\)\s+\.bg-notice\b/)
  assert.match(css, /prefers-reduced-motion:\s*reduce/)
  assert.match(css, /body\.ai-panel-open\s+\.bg-notifications/)
  // Craft floor invariants: no transition: all, no one-sided border-left bar, no gradient text
  assert.doesNotMatch(css, /transition:\s*all\b/)
  assert.doesNotMatch(css, /border-left:\s*[2-9]px/)
  assert.doesNotMatch(css, /background-clip:\s*text/)
})
