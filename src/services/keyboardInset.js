import { Capacitor } from '@capacitor/core'
import { KEYBOARD_MS, keyboardEase } from './keyboardCurve'
import { holdContentForKeyboard } from '../motion/xMotion'
import {
  armRide,
  cancelRide,
  initKeyboardRide,
  rideClose,
  rideIsCovering,
  rideStarted,
} from './keyboardRide'

/**
 * keyboardInset — the ONE source of truth for how much of the viewport the
 * software keyboard occupies.
 *
 * Why this exists in JS at all:
 * Capacitor's Keyboard `resize` is deliberately set to "none" (see
 * capacitor.config.json), so the native layer never resizes the WebView or
 * <body>. That is intentional: the plugin schedules its native resize with
 * `delay = keyboardAnimationDuration + 0.2s`, so any of the native resize
 * modes lands *after* the keyboard has finished sliding up. Driving the lift
 * from the `keyboardWillShow` event — which fires synchronously at the start
 * of the native animation — is the only way to move in sync with the keyboard.
 *
 * What it publishes:
 *   --keyboard-inset  raw keyboard height in px (0 when closed)
 *   --keyboard-reserve  the same, but kept until the keyboard is fully down
 *   body.keyboard-open       keyboard is up
 *   body.keyboard-animating   keyboard is mid show/hide transition
 *
 * Everything else (the lift math, the timing curve) lives in
 * src/styles/keyboard.css so that CSS and JS can never disagree.
 *
 * Consumers should NOT read window.visualViewport or add their own Keyboard
 * listeners. Use the `--keyboard-inset` variable, the `.kb-*` classes, the
 * <KeyboardAwareView> component, or the useKeyboardInset() hook.
 */

// Historically setAccessoryBarVisible(true) added a ~44px native "Done" bar
// above the keyboard (iOS folds its height into
// UIKeyboardFrameEndUserInfoKey, so nativeKbHeight already includes it when
// it's on). We now keep the accessory bar OFF (see initKeyboardInset below)
// because it renders as a floating pill (prev/next chevrons + a checkmark)
// that sits on top of whatever is anchored flush above the keyboard — which,
// once the comment composers were anchored there, meant it visually
// overlapped the composer on every comment screen.
//
// Single-line fields dismiss via Return (see initKeyboardTapDismiss below).
// Multi-line fields rely on tap-outside only.
//
// ACCESSORY_BAR_PX stays only for the web/PWA path below: outside Capacitor
// (setAccessoryBarVisible is a native-only no-op there), mobile Safari can
// still show its own OS-level input accessory view that visualViewport
// doesn't report, so that measurement still needs the pad regardless of the
// native setting above.
const ACCESSORY_BAR_PX = 44

// INPUT types where Return has native meaning other than "submit / dismiss".
const ENTER_SKIP_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'range',
  'hidden',
])

// Cached @capacitor/keyboard module. Filled by initKeyboardInset; hideKeyboard
// also fills it lazily so a dismiss tap before init finishes still works.
let keyboardApi = null

let keyboardVisible = false
// px from @capacitor/keyboard. Authoritative on iOS, where visualViewport
// does not shrink for the keyboard under resize:"none".
let nativeKbHeight = 0
let currentInset = 0
// Last non-zero height. Survives hide so a card that always opens with the
// keyboard can be born at that lift. 0 means none has been measured yet.
let lastKeyboardHeight = 0
let started = false

// A modal or sheet whose dim covers the page. While one of these is up, the
// keyboard must not hide the tab bar or the + (index.css does that on
// body.keyboard-open). body.keyboard-covered stays until the keyboard
// actually closes, so the chrome does not pop back a frame after the dim
// is gone.
const COVER_SELECTOR = '.cm-overlay, .ep-overlay, [aria-modal="true"]'

const subscribers = new Set()
// One-shot callbacks waiting for the keyboard to finish animating.
const settledCallbacks = new Set()

function emit(inset) {
  for (const fn of subscribers) {
    try {
      fn(inset)
    } catch {
      // a broken subscriber must not stall the others
    }
  }
}

function flushSettled() {
  if (settledCallbacks.size === 0) return
  const pending = [...settledCallbacks]
  settledCallbacks.clear()
  for (const fn of pending) {
    try {
      fn(currentInset)
    } catch {
      // ignore
    }
  }
}

function applyInset(inset) {
  const next = Math.max(0, Math.round(inset))
  if (next > 0) lastKeyboardHeight = next
  if (next === currentInset) return
  currentInset = next
  document.documentElement.style.setProperty('--keyboard-inset', `${next}px`)
  // Going down, the room under the page stays until the keyboard is gone
  // (setKeyboardOpen): taking it away while it slides would move the page.
  if (next > 0) setReserve(next)
  emit(next)
}

function setReserve(px) {
  document.documentElement.style.setProperty('--keyboard-reserve', `${px}px`)
}

// ── The page on the way down ───────────────────────────────────────────────
// Scrolled into the room under the page, the page has to come down with the
// keyboard or it drops when that room goes. It is scrolled there on the
// keyboard's curve; nothing is laid out.
let restPadding = 0
let rideFrame = 0

function pageScroller() {
  return document.querySelector('.main-content')
}

function stopRide() {
  cancelAnimationFrame(rideFrame)
  rideFrame = 0
}

function ridePageDown() {
  stopRide()
  const scroller = pageScroller()
  // The thread screen eases its own room (MessagesThread.css).
  if (!scroller || scroller.querySelector('.dm-thread')) return
  const room = parseFloat(getComputedStyle(scroller).paddingBottom) - restPadding
  if (!(room > 0)) return
  const from = scroller.scrollTop
  const over = from - (scroller.scrollHeight - room - scroller.clientHeight)
  const by = Math.min(over, from)
  if (by <= 0.5) return
  const reduced =
    document.body.getAttribute('data-reduce-motion') === 'true' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduced) return
  const startedAt = performance.now()
  let last = from
  const step = (now) => {
    rideFrame = 0
    // A finger, or a page scrolling to something it just added, takes over.
    if (Math.abs(scroller.scrollTop - last) > 2) return
    const t = Math.min(1, Math.max(0, (now - startedAt) / KEYBOARD_MS))
    scroller.scrollTop = from - by * keyboardEase(t)
    last = scroller.scrollTop
    if (t < 1) rideFrame = requestAnimationFrame(step)
  }
  rideFrame = requestAnimationFrame(step)
}

function pageIsCovered() {
  return !!document.querySelector(COVER_SELECTOR)
}

function measureFromViewport() {
  const vv = typeof window !== 'undefined' ? window.visualViewport : null
  if (!vv) return 0
  return Math.max(0, window.innerHeight - vv.height - (vv.offsetTop || 0))
}

function recompute() {
  if (typeof document === 'undefined') return

  // Native iOS: trust the plugin's reported frame height.
  if (nativeKbHeight > 0) {
    applyInset(nativeKbHeight)
    return
  }

  // Web / PWA: visualViewport genuinely shrinks, so derive visibility from it
  // rather than from the Capacitor listeners (which never fire off-native).
  // Without this the whole system was inert in the browser build.
  const measured = measureFromViewport()
  if (!Capacitor.isNativePlatform()) {
    const open = measured > 0
    setKeyboardOpen(open)
    applyInset(open ? measured + ACCESSORY_BAR_PX : 0)
    return
  }

  applyInset(keyboardVisible ? measured : 0)
}

function setKeyboardOpen(open) {
  // Add the stay-class before keyboard-open, and remove both in this same
  // turn, so there is no painted frame where the keyboard is up, the dim is
  // gone, and the tab bar is display:none.
  if (open) {
    if (pageIsCovered()) document.body.classList.add('keyboard-covered')
  } else {
    document.body.classList.remove('keyboard-covered')
  }
  if (keyboardVisible === open) return
  keyboardVisible = open
  if (open) {
    const scroller = pageScroller()
    restPadding = scroller ? parseFloat(getComputedStyle(scroller).paddingBottom) || 0 : 0
  } else {
    stopRide()
    setReserve(0)
  }
  document.body.classList.toggle('keyboard-open', open)
}

let animatingTimer = 0
let releaseContent = null

/** Before anything that waits for the keyboard runs: it may need what was held. */
function showHeldContent() {
  releaseContent?.()
  releaseContent = null
}

function setAnimating(active) {
  window.clearTimeout(animatingTimer)
  if (active) {
    document.body.classList.add('keyboard-animating')
    // Safety net: keyboardDidShow/DidHide normally clears this, but a
    // cancelled keyboard transition can swallow those events.
    animatingTimer = window.setTimeout(() => {
      document.body.classList.remove('keyboard-animating')
      showHeldContent()
      flushSettled()
    }, 600)
  } else {
    document.body.classList.remove('keyboard-animating')
    showHeldContent()
    flushSettled()
  }
}

/**
 * Run `fn` once the keyboard has finished animating.
 *
 * Replaces the `setTimeout(..., 320)` guesses that were scattered across the
 * comment composers. Those raced both the real keyboard animation and
 * WKWebView's own scroll-to-reveal walk; this fires on the actual
 * keyboardDidShow event instead. Returns a cancel function.
 */
export function whenKeyboardSettled(fn) {
  const isAnimating =
    typeof document !== 'undefined' &&
    document.body.classList.contains('keyboard-animating')

  if (!isAnimating) {
    const raf = requestAnimationFrame(() => fn(currentInset))
    return () => cancelAnimationFrame(raf)
  }

  settledCallbacks.add(fn)
  return () => settledCallbacks.delete(fn)
}

/**
 * Subscribe to keyboard inset changes. Returns an unsubscribe function.
 * Fires immediately with the current value.
 */
export function subscribeKeyboardInset(fn) {
  subscribers.add(fn)
  fn(currentInset)
  return () => subscribers.delete(fn)
}

export function getKeyboardInset() {
  return currentInset
}

/** Last measured keyboard height in px, or 0 if none has been seen yet. */
export function getLastKeyboardHeight() {
  return lastKeyboardHeight
}

export function isKeyboardOpen() {
  return keyboardVisible
}

async function getKeyboardApi() {
  if (keyboardApi) return keyboardApi
  try {
    const { Keyboard } = await import('@capacitor/keyboard')
    keyboardApi = Keyboard
    return Keyboard
  } catch {
    return null
  }
}

/**
 * Hide the software keyboard. Blur is not enough in WKWebView — call
 * Capacitor's Keyboard.hide() as well. Safe on web (blur only).
 * Does not clear input values.
 */
function isTypable(el) {
  if (!el || el.nodeType !== 1) return false
  const tag = el.tagName
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    el.isContentEditable
  )
}

/**
 * Keep the keyboard up when the tap is still "on the field": the input
 * itself, its immediate chrome (clear / eye / stepper), or a labelled
 * control marked data-kb-keep. Taps anywhere else hide the keyboard
 * without calling any modal onClose.
 */
function tapKeepsKeyboard(target) {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable="true"]')) {
    return true
  }

  // A button that turns into a field on this tap (the Pulse reply bar): typing
  // moves there, so the keyboard must not start going down first.
  if (target.closest('[data-kb-field]')) return true

  const active = document.activeElement
  if (!isTypable(active)) return false

  const keep = active.closest('[data-kb-keep]')
  if (keep && keep.contains(target)) return true

  const chrome = active.parentElement
  if (chrome && chrome.contains(target)) return true

  const label = target.closest('label')
  if (label && active.id && label.htmlFor === active.id) return true

  return false
}

/**
 * Buttons, links, and form controls must still receive their click when
 * the keyboard is up. hideKeyboard() runs, but we do not swallow the
 * event — that was swallowing Skip / Post / any control outside a field.
 * Backdrop divs are NOT in this list, so tap-outside still dismisses
 * only the keyboard.
 */
function tapIsInteractive(target) {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest('button, a, [role="button"], input, select, textarea'),
  )
}

// When a tap last put the keyboard away.
let dismissedAt = 0

/**
 * True for the click that belongs to a tap which has just put the keyboard
 * away. A surface that covers a whole card uses it so that "tap outside to
 * stop typing" is not also "open this card".
 */
export function tapJustDismissedKeyboard() {
  return dismissedAt > 0 && performance.now() - dismissedAt < 700
}

function initKeyboardTapDismiss() {
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!isKeyboardOpen()) return
      if (tapKeepsKeyboard(e.target)) return
      dismissedAt = performance.now()
      hideKeyboard()
      // Interactive controls keep their click. Everything else is
      // swallowed so backdrop / sheet dismiss handlers do not also
      // fire — multi-line composers in modals rely on tap-outside for
      // keyboard-only dismiss.
      if (tapIsInteractive(e.target)) return
      e.preventDefault()
      e.stopPropagation()
    },
    true,
  )

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Enter') return
      const el = e.target
      if (!el || el.tagName !== 'INPUT') return
      const type = (el.type || 'text').toLowerCase()
      if (ENTER_SKIP_INPUT_TYPES.has(type)) return
      void hideKeyboard()
    },
    false,
  )
}

export async function hideKeyboard() {
  const active = typeof document !== 'undefined' ? document.activeElement : null
  if (active && typeof active.blur === 'function') {
    const tag = active.tagName
    if (
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      active.isContentEditable
    ) {
      active.blur()
    }
  }

  const Keyboard = await getKeyboardApi()
  if (!Keyboard || typeof Keyboard.hide !== 'function') return
  try {
    await Keyboard.hide()
  } catch {
    // web / plugin unavailable
  }
}

// Height the keyboard had when a field was left, until iOS confirms it is
// closing. 0 when nothing is pending.
let leftAtHeight = 0

/** Everything starts down. Runs once per close, whichever signal is first. */
function startClosing() {
  nativeKbHeight = 0
  setAnimating(true)
  if (currentInset > 0) {
    ridePageDown()
    showHeldContent()
    releaseContent = holdContentForKeyboard()
  }
  applyInset(0)
}

/**
 * Leaving the last field closes the keyboard, and the page knows it first:
 * keyboardWillHide only gets here two or three frames after the keyboard has
 * started down, so a bar that waits for it sets off late.
 */
function initEarlyClose() {
  document.addEventListener('focusout', (e) => {
    if (nativeKbHeight <= 0 || !isTypable(e.target) || isTypable(e.relatedTarget)) return
    queueMicrotask(() => {
      if (nativeKbHeight <= 0 || isTypable(document.activeElement)) return
      leftAtHeight = nativeKbHeight
      if (!rideClose(e.target, startClosing)) startClosing()
    })
  })
  // Typing again before iOS let go: the keyboard never went, and no
  // keyboardWillShow will say so.
  document.addEventListener('focusin', (e) => {
    if (!isTypable(e.target)) return
    if (leftAtHeight <= 0) {
      if (!keyboardVisible) armRide(e.target)
      return
    }
    cancelRide()
    nativeKbHeight = leftAtHeight
    leftAtHeight = 0
    stopRide()
    setAnimating(true)
    recompute()
  })
}

/**
 * Start the single global listener set. Idempotent — safe to call more than
 * once. Called from main.jsx before React mounts so the variable always
 * resolves on first paint.
 */
export function initKeyboardInset() {
  if (started || typeof window === 'undefined') return
  started = true

  // Seed so var(--keyboard-inset) always resolves, even on first paint.
  document.documentElement.style.setProperty('--keyboard-inset', '0px')

  initKeyboardTapDismiss()
  initKeyboardRide()
  initEarlyClose()

  const vv = window.visualViewport
  if (vv) {
    vv.addEventListener('resize', recompute)
    vv.addEventListener('scroll', recompute)
  }

  // Dynamic import so the web build stays a clean no-op when
  // @capacitor/keyboard is unavailable.
  ;(async () => {
    try {
      const { Keyboard } = await import('@capacitor/keyboard')
      keyboardApi = Keyboard

      // OFF: suppresses the native iOS input-accessory view (prev/next
      // chevrons + Done) so it cannot render on top of composers anchored
      // flush above the keyboard. Single-line Return + tap-outside dismiss
      // replace it.
      await Keyboard.setAccessoryBarVisible({ isVisible: false })

      await Keyboard.addListener('keyboardWillShow', (info) => {
        leftAtHeight = 0
        stopRide()
        rideStarted()
        nativeKbHeight = (info && info.keyboardHeight) || 0
        setKeyboardOpen(true)
        setAnimating(true)
        recompute()
      })

      await Keyboard.addListener('keyboardDidShow', (info) => {
        nativeKbHeight = (info && info.keyboardHeight) || nativeKbHeight
        setKeyboardOpen(true)
        setAnimating(false)
        recompute()
      })

      await Keyboard.addListener('keyboardWillHide', () => {
        // Clear nativeKbHeight HERE, not in didHide. Leaving it set meant any
        // visualViewport event fired during the dismiss animation would hit
        // the `nativeKbHeight > 0` branch in recompute() and slam the inset
        // back to full height — the composer would bounce up, then drop.
        leftAtHeight = 0
        // Waiting for the picture of the bar: that starts it, in a moment.
        if (!rideIsCovering()) startClosing()
      })

      await Keyboard.addListener('keyboardDidHide', () => {
        leftAtHeight = 0
        nativeKbHeight = 0
        setKeyboardOpen(false)
        setAnimating(false)
        applyInset(0)
      })
    } catch {
      // no-op on web or when the plugin is unavailable
    }
  })()
}
