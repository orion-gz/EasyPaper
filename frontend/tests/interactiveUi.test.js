import test from 'node:test'
import assert from 'node:assert/strict'
import {
  measureBoundsInContainer,
  animateDirectionalReveal,
  flipChildrenMove,
  bindSlidingIndicator,
  openFloatingElement,
  pulseIconPop,
  installProximitySpotlight,
} from '../src/interactiveUi.js'

function withStubbedGlobals(stubs, fn) {
  const previous = new Map()
  for (const [key, value] of Object.entries(stubs)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    })
  }
  const restore = () => {
    for (const [key, desc] of previous.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc)
      } else {
        delete globalThis[key]
      }
    }
  }
  try {
    const result = fn()
    if (result && typeof result.then === 'function') {
      return result.finally(restore)
    }
    restore()
    return result
  } catch (err) {
    restore()
    throw err
  }
}

function makeMockWindow({ reducedMotion = false } = {}) {
  return {
    matchMedia: query => ({
      matches: reducedMotion && query === '(prefers-reduced-motion: reduce)',
    }),
  }
}

function makeMockDocument({ zoom = '', uiStyle = 'precision' } = {}) {
  const listeners = new Map()
  return {
    documentElement: { style: { zoom } },
    body: { dataset: { uiStyle } },
    addEventListener(type, handler) {
      const list = listeners.get(type) || []
      list.push(handler)
      listeners.set(type, list)
    },
    dispatch(type, event) {
      for (const handler of listeners.get(type) || []) {
        handler(event)
      }
    },
  }
}

function makeAnimatableElement({ key = null, left = 0, offsetWidth = 100 } = {}) {
  const calls = []
  let cancelCount = 0
  let currentLeft = left
  return {
    offsetWidth,
    calls,
    get cancelCount() {
      return cancelCount
    },
    setLeft(nextLeft) {
      currentLeft = nextLeft
    },
    getAttribute(attr) {
      return attr === 'data-tab-id' ? key : null
    },
    getBoundingClientRect() {
      return { left: currentLeft, top: 0, width: offsetWidth, height: 32 }
    },
    animate(keyframes, options) {
      const anim = {
        keyframes,
        options,
        cancelled: false,
        cancel() {
          this.cancelled = true
          cancelCount += 1
        },
      }
      calls.push(anim)
      return anim
    },
  }
}

test('measureBoundsInContainer returns transform-proof offset bounds for direct and nested children', () => {
  const container = {
    getBoundingClientRect() {
      throw new Error('should not call getBoundingClientRect when offsetParent reaches container')
    },
  }
  const directTarget = {
    offsetLeft: 24,
    offsetTop: 6,
    offsetWidth: 96,
    offsetHeight: 34,
    offsetParent: container,
    getBoundingClientRect() {
      return { left: 999, top: 999, width: 93.12, height: 32.98 }
    },
  }
  assert.deepEqual(measureBoundsInContainer(container, directTarget), {
    x: 24,
    y: 6,
    w: 96,
    h: 34,
  })

  const group = {
    offsetLeft: 12,
    offsetTop: 4,
    offsetParent: container,
  }
  const nestedTarget = {
    offsetLeft: 18,
    offsetTop: 2,
    offsetWidth: 80,
    offsetHeight: 28,
    offsetParent: group,
    getBoundingClientRect() {
      return { left: 500, top: 400, width: 77.6, height: 27.16 }
    },
  }
  assert.deepEqual(measureBoundsInContainer(container, nestedTarget), {
    x: 30,
    y: 6,
    w: 80,
    h: 28,
  })

  // Intermediate offsetParent clientLeft/clientTop borders are accumulated (excluding container & target borders).
  const borderedContainer = {
    clientLeft: 5,
    clientTop: 5,
    getBoundingClientRect() {
      throw new Error('should not call getBoundingClientRect when offsetParent reaches container')
    },
  }
  const borderedGroup = {
    offsetLeft: 10,
    offsetTop: 40,
    clientLeft: 2,
    clientTop: 1,
    offsetParent: borderedContainer,
  }
  const groupedTarget = {
    offsetLeft: 6,
    offsetTop: 8,
    clientLeft: 3,
    clientTop: 3,
    offsetWidth: 120,
    offsetHeight: 32,
    offsetParent: borderedGroup,
  }
  assert.deepEqual(measureBoundsInContainer(borderedContainer, groupedTarget), {
    x: 18,
    y: 49,
    w: 120,
    h: 32,
  })
})

test('measureBoundsInContainer falls back to zoom-normalized getBoundingClientRect when offsetParent misses container', () => {
  const doc = makeMockDocument({ zoom: '1.25' })
  withStubbedGlobals({ document: doc }, () => {
    const container = {
      clientLeft: 2,
      clientTop: 1,
      scrollLeft: 20,
      scrollTop: 5,
      getBoundingClientRect: () => ({ left: 100, top: 50, width: 500, height: 40 }),
    }
    const unrelatedParent = { offsetLeft: 0, offsetTop: 0, offsetParent: null }
    const target = {
      offsetLeft: 10,
      offsetTop: 4,
      offsetWidth: 100,
      offsetHeight: 30,
      offsetParent: unrelatedParent,
      getBoundingClientRect: () => ({ left: 150, top: 62.5, width: 125, height: 37.5 }),
    }

    assert.deepEqual(measureBoundsInContainer(container, target), {
      x: 58,
      y: 14,
      w: 100,
      h: 30,
    })

    // Also guard against offsetParent cycles exceeding max hops.
    const cycleA = { offsetLeft: 1, offsetTop: 1 }
    const cycleB = { offsetLeft: 1, offsetTop: 1, offsetParent: cycleA }
    cycleA.offsetParent = cycleB
    const cyclingTarget = {
      offsetLeft: 0,
      offsetTop: 0,
      offsetWidth: 100,
      offsetHeight: 30,
      offsetParent: cycleA,
      getBoundingClientRect: () => ({ left: 150, top: 62.5, width: 125, height: 37.5 }),
    }
    assert.deepEqual(measureBoundsInContainer(container, cyclingTarget), {
      x: 58,
      y: 14,
      w: 100,
      h: 30,
    })
  })
})

test('animateDirectionalReveal animates directionally, cancels prior animation, and respects reduced motion', () => {
  assert.equal(animateDirectionalReveal(null), null)
  assert.equal(animateDirectionalReveal({}), null)

  withStubbedGlobals({ window: makeMockWindow({ reducedMotion: false }) }, () => {
    const el = makeAnimatableElement()

    const first = animateDirectionalReveal(el, { direction: 1 })
    assert.ok(first)
    assert.equal(first.keyframes[0].transform, 'translate3d(16px, 0, 0)')
    assert.equal(first.keyframes[1].transform, 'translate3d(0, 0, 0)')
    assert.equal(first.keyframes[0].opacity, 0.9)
    assert.equal(first.keyframes[1].opacity, 1)
    assert.equal(first.options.duration, 240)
    assert.equal(first.options.fill, 'none')

    const second = animateDirectionalReveal(el, { direction: -1 })
    assert.equal(first.cancelled, true)
    assert.equal(second.keyframes[0].transform, 'translate3d(-16px, 0, 0)')
    assert.equal(second.options.fill, 'none')

    const third = animateDirectionalReveal(el, { direction: 0 })
    assert.equal(second.cancelled, true)
    assert.equal(third.keyframes[0].transform, 'translate3d(0, 8px, 0)')
    assert.equal(third.options.fill, 'none')

    const fourth = animateDirectionalReveal(el, { direction: 1, axis: 'y', distance: 20, duration: 200 })
    assert.equal(third.cancelled, true)
    assert.equal(fourth.keyframes[0].transform, 'translate3d(0, 20px, 0)')
    assert.equal(fourth.options.duration, 200)
  })

  withStubbedGlobals({ window: makeMockWindow({ reducedMotion: true }) }, () => {
    const el = makeAnimatableElement()
    const anim = animateDirectionalReveal(el, { direction: 1 })
    assert.deepEqual(anim.keyframes, [{ opacity: 0.92 }, { opacity: 1 }])
    assert.equal(anim.options.duration, 110)
    assert.equal(anim.options.fill, 'none')
  })
})

test('flipChildrenMove FLIPs surviving children, enters new ones after mount, normalizes zoom, and respects guards', () => {
  const doc = makeMockDocument({ zoom: '1.25' })
  withStubbedGlobals({ window: makeMockWindow({ reducedMotion: false }), document: doc }, () => {
    let items = []
    const container = {
      querySelectorAll: selector => (selector === '[data-tab-id]' ? items : []),
    }

    // Initial mount (prevRects.size === 0): should NOT animate newly added children.
    const tabA = makeAnimatableElement({ key: 'a', left: 100 })
    const tabB = makeAnimatableElement({ key: 'b', left: 225 })
    const initialReturn = flipChildrenMove(container, () => {
      items = [tabA, tabB]
      return 'mounted'
    })
    assert.equal(initialReturn, 'mounted')
    assert.equal(tabA.calls.length, 0)
    assert.equal(tabB.calls.length, 0)

    // Subsequent rebuild: tabA shifts right by 50 zoomed px (40 layout px), tabC enters.
    const tabC = makeAnimatableElement({ key: 'c', left: 300 })
    const nextReturn = flipChildrenMove(container, () => {
      tabA.setLeft(150)
      items = [tabB, tabA, tabC]
      return 'updated'
    })
    assert.equal(nextReturn, 'updated')
    assert.equal(tabA.calls.length, 1)
    assert.equal(tabA.calls[0].keyframes[0].transform, 'translate3d(-40px, 0, 0)')
    assert.equal(tabA.calls[0].keyframes[1].transform, 'translate3d(0, 0, 0)')
    assert.equal(tabA.calls[0].options.fill, 'none')
    assert.equal(tabB.calls.length, 0)
    assert.equal(tabC.calls.length, 1)
    assert.equal(tabC.calls[0].keyframes[0].opacity, 0)
    assert.equal(tabC.calls[0].keyframes[1].opacity, 1)
    assert.equal(tabC.calls[0].options.fill, 'none')

    // enterNew: false skips animating newly inserted children.
    const tabD = makeAnimatableElement({ key: 'd', left: 420 })
    flipChildrenMove(container, () => {
      items = [tabB, tabA, tabC, tabD]
    }, { enterNew: false })
    assert.equal(tabD.calls.length, 0)

    // Elements without animate() are skipped without throwing.
    const plainEl = {
      offsetWidth: 100,
      getAttribute: attr => (attr === 'data-tab-id' ? 'plain' : null),
      getBoundingClientRect: () => ({ left: 500, top: 0, width: 100, height: 32 }),
    }
    flipChildrenMove(container, () => {
      items = [tabA, plainEl]
    })
  })

  // Reduced motion runs renderFn without animating.
  withStubbedGlobals({ window: makeMockWindow({ reducedMotion: true }), document: doc }, () => {
    const tabA = makeAnimatableElement({ key: 'a', left: 100 })
    const container = { querySelectorAll: () => [tabA] }
    const result = flipChildrenMove(container, () => {
      tabA.setLeft(200)
      return 42
    })
    assert.equal(result, 42)
    assert.equal(tabA.calls.length, 0)
  })
})

test('pulseIconPop runs 4-step spring keyframes, cancels prior pop, and respects reduced motion', () => {
  assert.equal(pulseIconPop(null), null)
  assert.equal(pulseIconPop({}), null)

  withStubbedGlobals({ window: makeMockWindow({ reducedMotion: false }) }, () => {
    const icon = makeAnimatableElement()
    const first = pulseIconPop(icon)
    assert.ok(first)
    assert.deepEqual(first.keyframes, [
      { transform: 'scale(1)' },
      { transform: 'scale(0.8)' },
      { transform: 'scale(1.22)' },
      { transform: 'scale(1)' },
    ])
    assert.equal(first.options.duration, 300)
    assert.equal(first.options.fill, 'none')

    const second = pulseIconPop(icon)
    assert.ok(second)
    assert.equal(first.cancelled, true)
  })

  withStubbedGlobals({ window: makeMockWindow({ reducedMotion: true }) }, () => {
    const icon = makeAnimatableElement()
    assert.equal(pulseIconPop(icon), null)
    assert.equal(icon.calls.length, 0)
  })
})

test('installProximitySpotlight rAF-throttles pointermove and skips reduced motion or editorial style', () => {
  const rafQueue = []
  const raf = cb => {
    rafQueue.push(cb)
    return rafQueue.length
  }

  let rectReads = 0
  const styleProps = new Map()
  const card = {
    getBoundingClientRect() {
      rectReads += 1
      return { left: 20, top: 10, width: 200, height: 100 }
    },
    style: {
      setProperty(name, value) {
        styleProps.set(name, value)
      },
    },
  }
  const target = {
    closest: selector => (selector.includes('.doc-card') ? card : null),
  }

  const doc = makeMockDocument({ uiStyle: 'precision' })
  withStubbedGlobals({
    window: makeMockWindow({ reducedMotion: false }),
    requestAnimationFrame: raf,
    document: doc,
  }, () => {
    installProximitySpotlight(doc)
    doc.dispatch('pointermove', { target, clientX: 50, clientY: 30 })
    doc.dispatch('pointermove', { target, clientX: 120, clientY: 70 })
    doc.dispatch('pointermove', { target, clientX: 150, clientY: 90 })

    assert.equal(rafQueue.length, 1)
    assert.equal(rectReads, 0)

    rafQueue.shift()()
    assert.equal(rectReads, 1)
    assert.equal(styleProps.get('--ui-mx'), '130px')
    assert.equal(styleProps.get('--ui-my'), '80px')
  })

  // Reduced motion skips scheduling.
  const reducedDoc = makeMockDocument({ uiStyle: 'precision' })
  rafQueue.length = 0
  rectReads = 0
  withStubbedGlobals({
    window: makeMockWindow({ reducedMotion: true }),
    requestAnimationFrame: raf,
    document: reducedDoc,
  }, () => {
    installProximitySpotlight(reducedDoc)
    reducedDoc.dispatch('pointermove', { target, clientX: 50, clientY: 30 })
    assert.equal(rafQueue.length, 0)
    assert.equal(rectReads, 0)
  })

  // Editorial UI style skips scheduling.
  const editorialDoc = makeMockDocument({ uiStyle: 'editorial' })
  rafQueue.length = 0
  rectReads = 0
  withStubbedGlobals({
    window: makeMockWindow({ reducedMotion: false }),
    requestAnimationFrame: raf,
    document: editorialDoc,
  }, () => {
    installProximitySpotlight(editorialDoc)
    editorialDoc.dispatch('pointermove', { target, clientX: 50, clientY: 30 })
    assert.equal(rafQueue.length, 0)
    assert.equal(rectReads, 0)
  })
})

function makeFloatingUiGlobals({ reducedMotion = false } = {}) {
  const Node = class {}
  const Element = class extends Node {}
  const HTMLElement = class extends Element {}
  const ShadowRoot = class extends Node {}
  const docEl = Object.assign(new HTMLElement(), {
    nodeType: 1,
    nodeName: 'HTML',
    localName: 'html',
    clientWidth: 1024,
    clientHeight: 768,
    scrollLeft: 0,
    scrollTop: 0,
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 1024, bottom: 768, width: 1024, height: 768 }),
    ownerDocument: null,
    parentNode: null,
  })
  const doc = Object.assign(new Node(), { nodeType: 9, documentElement: docEl, body: docEl })
  docEl.ownerDocument = doc
  const win = {
    Node,
    Element,
    HTMLElement,
    ShadowRoot,
    document: doc,
    innerWidth: 1024,
    innerHeight: 768,
    scrollX: 0,
    scrollY: 0,
    devicePixelRatio: 1,
    getComputedStyle: () => ({
      display: 'block',
      position: 'static',
      transform: 'none',
      scale: 'none',
      translate: 'none',
      rotate: 'none',
      overflow: 'visible',
      overflowX: 'visible',
      overflowY: 'visible',
      borderLeftWidth: '0px',
      borderTopWidth: '0px',
    }),
    matchMedia: query => ({
      matches: reducedMotion && query === '(prefers-reduced-motion: reduce)',
    }),
    visualViewport: null,
  }
  doc.defaultView = win
  return {
    window: win,
    document: doc,
    Node,
    Element,
    HTMLElement,
    ShadowRoot,
    getComputedStyle: win.getComputedStyle,
  }
}

test('openFloatingElement uses native WAAPI with fill:none, cancels prior open, and respects guards', async () => {
  const normalGlobals = makeFloatingUiGlobals({ reducedMotion: false })
  await withStubbedGlobals(normalGlobals, async () => {
    const { HTMLElement, document: doc } = normalGlobals
    const ref = Object.assign(new HTMLElement(), {
      nodeType: 1,
      nodeName: 'BUTTON',
      localName: 'button',
      ownerDocument: doc,
      parentNode: doc.documentElement,
      offsetWidth: 80,
      offsetHeight: 30,
      offsetLeft: 100,
      offsetTop: 40,
      offsetParent: null,
      getBoundingClientRect: () => ({ x: 100, y: 40, top: 40, left: 100, right: 180, bottom: 70, width: 80, height: 30 }),
    })

    const calls = []
    const floating = Object.assign(new HTMLElement(), {
      nodeType: 1,
      nodeName: 'DIV',
      localName: 'div',
      style: {},
      ownerDocument: doc,
      parentNode: doc.documentElement,
      offsetWidth: 160,
      offsetHeight: 120,
      offsetLeft: 0,
      offsetTop: 0,
      offsetParent: null,
      getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 160, bottom: 120, width: 160, height: 120 }),
      animate(keyframes, options) {
        const anim = {
          keyframes,
          options,
          cancelled: false,
          cancel() {
            this.cancelled = true
          },
        }
        calls.push(anim)
        return anim
      },
    })

    await openFloatingElement(ref, floating)
    assert.equal(floating.style.left, '20px')
    assert.equal(floating.style.top, '76px')
    assert.equal(floating.style.right, 'auto')
    assert.equal(floating.style.bottom, 'auto')
    assert.equal(floating.style.transform, undefined)
    assert.equal(calls.length, 1)
    assert.deepEqual(calls[0].keyframes, [
      { opacity: 0, transform: 'scale(0.965) translateY(-5px)' },
      { opacity: 1, transform: 'scale(1) translateY(0)' },
    ])
    assert.deepEqual(calls[0].options, {
      duration: 180,
      easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      fill: 'none',
    })

    // Rapid reopen cancels prior animation.
    await openFloatingElement(ref, floating)
    assert.equal(calls.length, 2)
    assert.equal(calls[0].cancelled, true)

    // Missing animate() positions cleanly without throwing.
    const noAnimateFloating = Object.assign(new HTMLElement(), {
      nodeType: 1,
      nodeName: 'DIV',
      localName: 'div',
      style: {},
      ownerDocument: doc,
      parentNode: doc.documentElement,
      offsetWidth: 160,
      offsetHeight: 120,
      offsetLeft: 0,
      offsetTop: 0,
      offsetParent: null,
      getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 160, bottom: 120, width: 160, height: 120 }),
    })
    await openFloatingElement(ref, noAnimateFloating)
    assert.equal(noAnimateFloating.style.left, '20px')
    assert.equal(noAnimateFloating.style.top, '76px')
  })

  // Reduced motion positions without calling animate().
  const reducedGlobals = makeFloatingUiGlobals({ reducedMotion: true })
  await withStubbedGlobals(reducedGlobals, async () => {
    const { HTMLElement, document: doc } = reducedGlobals
    const ref = Object.assign(new HTMLElement(), {
      nodeType: 1,
      nodeName: 'BUTTON',
      localName: 'button',
      ownerDocument: doc,
      parentNode: doc.documentElement,
      offsetWidth: 80,
      offsetHeight: 30,
      offsetLeft: 100,
      offsetTop: 40,
      offsetParent: null,
      getBoundingClientRect: () => ({ x: 100, y: 40, top: 40, left: 100, right: 180, bottom: 70, width: 80, height: 30 }),
    })
    let animateCalled = false
    const floating = Object.assign(new HTMLElement(), {
      nodeType: 1,
      nodeName: 'DIV',
      localName: 'div',
      style: {},
      ownerDocument: doc,
      parentNode: doc.documentElement,
      offsetWidth: 160,
      offsetHeight: 120,
      offsetLeft: 0,
      offsetTop: 0,
      offsetParent: null,
      getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 160, bottom: 120, width: 160, height: 120 }),
      animate() {
        animateCalled = true
        return { cancel() {} }
      },
    })

    await openFloatingElement(ref, floating)
    assert.equal(floating.style.left, '20px')
    assert.equal(floating.style.top, '76px')
    assert.equal(animateCalled, false)
  })
})

test('bindSlidingIndicator supports external indicatorHost without mutating container children, tracks scroll, and positions tab accent bar for Precision/Editorial', () => {
  class MockHTMLElement {
    constructor(tagName = 'div') {
      this.tagName = tagName.toUpperCase()
      this.children = []
      this.parentElement = null
      this.ownerDocument = null
      this.style = {}
      this.hidden = false
      this.scrollLeft = 0
      this.scrollTop = 0
      this.offsetLeft = 0
      this.offsetTop = 0
      this.clientLeft = 0
      this.clientTop = 0
      this.offsetWidth = 0
      this.offsetHeight = 0
      this.clientWidth = 0
      this.clientHeight = 0
      this.offsetParent = null
      this._listeners = new Map()
      const set = new Set()
      this.classList = {
        add: (...names) => names.forEach(n => set.add(n)),
        remove: (...names) => names.forEach(n => set.delete(n)),
        contains: name => set.has(name),
      }
    }
    setAttribute(name, value) { this[name] = value }
    getAttribute(name) { return this[name] }
    prepend(child) {
      child.parentElement = this
      this.children.unshift(child)
    }
    remove() {
      if (!this.parentElement) return
      const idx = this.parentElement.children.indexOf(this)
      if (idx >= 0) this.parentElement.children.splice(idx, 1)
      this.parentElement = null
    }
    querySelectorAll() { return this.children }
    addEventListener(type, fn, options) {
      this._listeners.set(type, { fn, options })
    }
    removeEventListener(type, fn) {
      const entry = this._listeners.get(type)
      if (entry?.fn === fn) this._listeners.delete(type)
    }
    dispatch(type) {
      this._listeners.get(type)?.fn?.()
    }
  }

  const doc = {
    documentElement: { style: { zoom: '' } },
    body: { dataset: { uiStyle: 'precision' } },
    createElement(tag) {
      const el = new MockHTMLElement(tag)
      el.ownerDocument = doc
      return el
    },
  }
  const group = new MockHTMLElement('div')
  const list = new MockHTMLElement('div')
  const host = new MockHTMLElement('span')
  list.offsetParent = group
  host.offsetParent = group
  list.offsetLeft = 6
  list.offsetTop = 0
  list.clientLeft = 0
  list.clientTop = 0
  list.clientWidth = 280
  list.clientHeight = 47
  list.offsetWidth = 280
  list.offsetHeight = 47

  const tab = new MockHTMLElement('div')
  tab.classList.add('workspace-tab', 'active')
  tab.offsetParent = list
  tab.offsetLeft = 100
  tab.offsetTop = 6
  tab.offsetWidth = 140
  tab.offsetHeight = 34
  list.children.push(tab)
  tab.parentElement = list

  const rafQueue = []
  let disconnected = false
  let mutationCallback = null
  withStubbedGlobals({
    HTMLElement: MockHTMLElement,
    window: makeMockWindow({ reducedMotion: false }),
    document: doc,
    requestAnimationFrame: cb => { rafQueue.push(cb); return rafQueue.length },
    MutationObserver: class {
      constructor(cb) { mutationCallback = cb }
      observe() {}
      disconnect() { disconnected = true }
    },
    ResizeObserver: class { observe() {} disconnect() {} },
  }, () => {
    const handle = bindSlidingIndicator(list, {
      itemSelector: '.workspace-tab',
      variant: 'tab',
      indicatorHost: host,
      activePredicate: el => el.classList.contains('active'),
    })

    // list must remain untouched (zero extra children, no .ui-sliding-host)
    assert.deepEqual(list.children, [tab])
    assert.equal(list.classList.contains('ui-sliding-host'), false)
    assert.equal(host.classList.contains('ui-sliding-host'), false)
    assert.equal(host.children.length, 1)
    const indicator = host.children[0]
    assert.equal(indicator.className, 'ui-sliding-indicator ui-sliding-tab')
    assert.equal(list._listeners.get('scroll')?.options?.passive, true)

    // Initial sync aligns host to list (with RTL-safe right/bottom reset) and places 2px bar along bottom edge with 8px inset
    rafQueue.shift()()
    assert.equal(host.style.left, '6px')
    assert.equal(host.style.top, '0px')
    assert.equal(host.style.right, 'auto')
    assert.equal(host.style.bottom, 'auto')
    assert.equal(host.style.width, '280px')
    assert.equal(host.style.height, '47px')
    assert.equal(indicator.style.width, '124px')
    assert.equal(indicator.style.height, '2px')
    assert.equal(indicator.style.transformOrigin, '0 0')
    assert.equal(indicator.style.transform, 'translate3d(108px, 38px, 0)')

    // Moving to a second tab runs compositor WAAPI FLIP from previous rect to next rect
    const animateCalls = []
    indicator.animate = (keyframes, options) => {
      const anim = { keyframes, options, cancelled: false, cancel() { this.cancelled = true } }
      animateCalls.push(anim)
      return anim
    }
    const tab2 = new MockHTMLElement('div')
    tab2.classList.add('workspace-tab', 'active')
    tab2.offsetParent = list
    tab2.offsetLeft = 244
    tab2.offsetTop = 6
    tab2.offsetWidth = 100
    tab2.offsetHeight = 34
    tab.classList.remove('active')
    list.children.push(tab2)
    tab2.parentElement = list
    handle.sync(true)
    assert.equal(animateCalls.length, 1)
    assert.equal(animateCalls[0].options.duration, 260)
    assert.equal(animateCalls[0].options.easing, 'cubic-bezier(0.16, 1, 0.3, 1)')
    assert.equal(animateCalls[0].options.fill, 'none')
    assert.match(animateCalls[0].keyframes[0].transform, /^translate3d\(108px, 38px, 0\) scale\(/)
    assert.equal(animateCalls[0].keyframes[1].transform, 'translate3d(252px, 38px, 0) scale(1, 1)')

    // Redundant sync(true) and queued MutationObserver callback for the same target must NOT cancel the in-flight WAAPI animation
    handle.sync(true)
    assert.equal(animateCalls.length, 1)
    assert.equal(animateCalls[0].cancelled, false)
    assert.equal(typeof mutationCallback, 'function')
    mutationCallback([{ target: tab2, addedNodes: [] }])
    assert.equal(animateCalls.length, 1)
    assert.equal(animateCalls[0].cancelled, false)

    // Explicit sync(false) cancels the in-flight WAAPI animation and snaps immediately
    handle.sync(false)
    assert.equal(animateCalls[0].cancelled, true)
    assert.equal(indicator.style.transform, 'translate3d(252px, 38px, 0)')

    // Scrolling list cancels any in-flight WAAPI indicator animation and shifts immediately
    tab2.classList.remove('active')
    tab.classList.add('active')
    handle.sync(true)
    assert.equal(animateCalls.length, 2)
    assert.equal(animateCalls[1].cancelled, false)
    list.scrollLeft = 40
    list.dispatch('scroll')
    assert.equal(animateCalls[1].cancelled, true)
    assert.equal(indicator.style.transform, 'translate3d(68px, 38px, 0)')

    // Hiding active control (removing .active, collapsing offsetWidth, or zero measured bounds) and reappearing restores opacity === '1'
    tab.classList.remove('active')
    handle.sync(true)
    assert.equal(indicator.style.opacity, '0')
    tab.classList.add('active')
    handle.sync(true)
    assert.equal(indicator.style.opacity, '1')

    tab.offsetWidth = 0
    handle.sync(true)
    assert.equal(indicator.style.opacity, '0')
    tab.offsetWidth = 140
    handle.sync(true)
    assert.equal(indicator.style.opacity, '1')

    tab.offsetParent = null
    tab.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0 })
    list.getBoundingClientRect = () => ({ left: 0, top: 0, width: 280, height: 47 })
    handle.sync(true)
    assert.equal(indicator.style.opacity, '0')
    tab.offsetParent = list
    handle.sync(true)
    assert.equal(indicator.style.opacity, '1')

    // Editorial mode moves the 2px bar to the top edge of the active tab
    doc.body.dataset.uiStyle = 'editorial'
    handle.sync(false)
    assert.equal(indicator.style.transform, 'translate3d(68px, 6px, 0)')

    handle.destroy()
    assert.equal(disconnected, true)
    assert.equal(list._listeners.has('scroll'), false)
    assert.equal(host.children.length, 0)
  })
})
