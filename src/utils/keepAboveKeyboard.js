import { getKeyboardInset, subscribeKeyboardInset, whenKeyboardSettled } from '../services/keyboardInset'

/**
 * keepAboveKeyboard — bring a field that lives inside the page up to sit just
 * above the keyboard, in step with it.
 *
 * The page is scrolled, not resized or transformed: `.main-content` moves on
 * the keyboard's own curve and duration (styles/keyboard.css), starting on the
 * same event. A field already clear of the keyboard does not move at all.
 *
 * Returns { pin, stop }. `pin()` puts the field back at that spot in the same
 * frame, for when it has just grown a line. `stop()` lets go of it.
 */

const DURATION_MS = 250
const GAP_PX = 12

/** cubic-bezier(0.38, 0.7, 0.125, 1): --keyboard-anim-ease. */
function keyboardEase(x) {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const at = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
  let lo = 0
  let hi = 1
  let t = x
  for (let i = 0; i < 18; i += 1) {
    if (at(t, 0.38, 0.125) < x) lo = t
    else hi = t
    t = (lo + hi) / 2
  }
  return at(t, 0.7, 1)
}

function reducedMotion() {
  return (
    document.body.getAttribute('data-reduce-motion') === 'true' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function keepAboveKeyboard(el, { gap = GAP_PX } = {}) {
  const scroller = el?.closest('.main-content')
  if (!scroller) return { pin: () => {}, stop: () => {} }

  let frame = 0
  let stopped = false
  let cancelSettled = null

  /** How far the field's bottom is under the line it should sit on. */
  const covered = () => {
    const inset = getKeyboardInset()
    if (inset <= 0) return 0
    return el.getBoundingClientRect().bottom - (window.innerHeight - inset - gap)
  }

  const pin = () => {
    if (stopped || frame) return
    const by = covered()
    if (by > 0.5) scroller.scrollTop += by
  }

  const ride = () => {
    window.cancelAnimationFrame(frame)
    frame = 0
    const by = covered()
    if (by <= 0.5) return
    const from = scroller.scrollTop
    if (reducedMotion()) {
      scroller.scrollTop = from + by
      return
    }
    const startedAt = performance.now()
    const step = (now) => {
      const t = Math.min(1, (now - startedAt) / DURATION_MS)
      scroller.scrollTop = from + by * keyboardEase(t)
      frame = t < 1 && !stopped ? window.requestAnimationFrame(step) : 0
    }
    frame = window.requestAnimationFrame(step)
  }

  const unsubscribe = subscribeKeyboardInset((inset) => {
    if (inset <= 0) return
    ride()
    // The last card on the page: the room under it finishes growing with the
    // keyboard, so whatever was clamped on the way is made up here.
    cancelSettled?.()
    cancelSettled = whenKeyboardSettled(pin)
  })

  return {
    pin,
    stop: () => {
      stopped = true
      window.cancelAnimationFrame(frame)
      frame = 0
      cancelSettled?.()
      unsubscribe()
    },
  }
}

/** Resolves once the keyboard is down, or after `maxMs` if iOS never says so. */
export function keyboardDown(maxMs = 600) {
  return new Promise((resolve) => {
    let done = false
    let unsubscribe = null
    let timer = 0
    const finish = () => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      unsubscribe?.()
      resolve()
    }
    timer = window.setTimeout(finish, maxMs)
    unsubscribe = subscribeKeyboardInset((inset) => {
      if (inset === 0) whenKeyboardSettled(finish)
    })
    if (done) unsubscribe()
  })
}
