import test from 'node:test'
import assert from 'node:assert/strict'
import {
  measureBoundsInContainer,
  animateDirectionalReveal,
  flipChildrenMove,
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
  try {
    return fn()
  } finally {
    for (const [key, desc] of previous.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc)
      } else {
        delete globalThis[key]
      }
    }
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
    assert.equal(first.keyframes[0].opacity, 0)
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
    assert.deepEqual(anim.keyframes, [{ opacity: 0.35 }, { opacity: 1 }])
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
