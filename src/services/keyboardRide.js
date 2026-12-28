/**
 * keyboardRide — iOS carries a comment bar with the keyboard.
 *
 * Web content is drawn at 60 updates a second and the keyboard moves at the
 * display's full rate, so a bar moved by CSS judders against it however good
 * its curve is. Where the native side is there (KeyboardRide in
 * ViewController.swift), a picture of the bar rides the keyboard and the real
 * bar changes place unseen (`body.kb-ride` in styles/keyboard.css). Anywhere
 * else, or if anything is missing, the CSS ride in keyboard.css does it.
 *
 *   open   focus → armRide() tells native where the bar is
 *          keyboardWillShow → rideStarted() hides the real bar
 *   close  field left → rideClose() asks for the picture; once it covers the
 *          bar, `start` runs and the real bar drops behind it
 *   both   native says "done" → the real bar is shown → "shown"
 */

const RIDE_CLASS = 'kb-ride'
const COVER_TIMEOUT_MS = 60
const FAILSAFE_MS = 1000

// '' | 'armed' | 'riding' | 'covering'
let state = ''
let startClose = null
let timer = 0

function port() {
  return typeof window === 'undefined' ? null : window.webkit?.messageHandlers?.cpKeyboardRide
}

function post(message) {
  port()?.postMessage(message)
}

function reducedMotion() {
  return (
    document.body.getAttribute('data-reduce-motion') === 'true' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function safeBottom() {
  const probe = document.createElement('div')
  probe.style.cssText =
    'position:fixed;visibility:hidden;width:0;height:env(safe-area-inset-bottom,0px)'
  document.body.appendChild(probe)
  const px = probe.getBoundingClientRect().height
  probe.remove()
  return px
}

/** Where the bar holding this field is, or null if it cannot be carried. */
function describeBar(field) {
  if (!port() || reducedMotion()) return null
  const bar = field?.closest?.('.kb-lift.kb-composer-bar--seamless')
  if (!bar) return null
  const style = getComputedStyle(bar)
  // Only a solid bar: a picture of a see-through one would carry the page along.
  const rgba = style.backgroundColor.match(/^rgba?\(([^)]+)\)$/)?.[1].split(/[\s,/]+/).map(Number)
  if (!rgba || rgba.length < 3 || (rgba.length > 3 && rgba[3] < 1)) return null
  const rect = bar.getBoundingClientRect()
  if (!(rect.width > 0 && rect.height > 0)) return null
  return {
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
    color: rgba.slice(0, 3),
    fade: getComputedStyle(bar, '::before').content !== 'none',
    lift: Math.max(0, window.innerHeight - rect.bottom),
    // The bar reaches the bottom of the screen, home indicator included, and
    // that part goes behind the keyboard. The thread's bar keeps 8 of it.
    rest: safeBottom() - (bar.classList.contains('dm-thread__composer') ? 8 : 0),
  }
}

function reset() {
  window.clearTimeout(timer)
  timer = 0
  state = ''
  startClose = null
  document.body.classList.remove(RIDE_CLASS)
}

function hideRealBar() {
  state = 'riding'
  document.body.classList.add(RIDE_CLASS)
  window.clearTimeout(timer)
  // Whatever happens on the other side, the bar is never left hidden.
  timer = window.setTimeout(() => {
    reset()
    post({ kind: 'cancel' })
  }, FAILSAFE_MS)
}

/** A field has just been focused and the keyboard is down. */
export function armRide(field) {
  const bar = describeBar(field)
  if (!bar) return
  reset()
  state = 'armed'
  post({ kind: 'open', ...bar })
}

/** The keyboard is coming up. */
export function rideStarted() {
  if (state === 'armed') hideRealBar()
}

/**
 * The keyboard is about to go down. Returns true when `start` will be called
 * for it, false when the caller should just start.
 */
export function rideClose(field, start) {
  if (state === 'riding') {
    // Closed again on its way up: there is no real bar on screen to picture.
    reset()
    post({ kind: 'cancel' })
    return false
  }
  const bar = describeBar(field)
  if (!bar || bar.lift < 1) return false
  reset()
  state = 'covering'
  startClose = start
  timer = window.setTimeout(() => {
    if (state !== 'covering') return
    const go = startClose
    reset()
    post({ kind: 'cancel' })
    go()
  }, COVER_TIMEOUT_MS)
  post({ kind: 'close', ...bar })
  return true
}

/** True while a close is waiting for its picture. */
export function rideIsCovering() {
  return state === 'covering'
}

/** The field was focused again before the keyboard left. */
export function cancelRide() {
  if (!state) return
  reset()
  post({ kind: 'cancel' })
}

export function initKeyboardRide() {
  if (!port()) return
  window.__cpKeyboardRide = (phase) => {
    if (phase === 'covered' && state === 'covering') {
      const go = startClose
      hideRealBar()
      go()
      return
    }
    if (phase === 'skip') {
      const go = state === 'covering' ? startClose : null
      reset()
      go?.()
      return
    }
    if (phase === 'done' && state === 'riding') {
      reset()
      // The picture stays until the real bar has been drawn under it.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!state) post({ kind: 'shown' })
        })
      })
    }
  }
}
