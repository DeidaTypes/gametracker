import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { motion, AnimatePresence } from 'motion/react'
import { Capacitor } from '@capacitor/core'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { useSheetDrag } from '../motion/useSheetDrag'
import { MOTION, VARIANT, popCard, popDim, popDimTiming } from '../motion/xMotion'
import {
  getLastKeyboardHeight,
  hideKeyboard,
  isKeyboardOpen,
  subscribeKeyboardInset,
  whenKeyboardSettled,
} from '../services/keyboardInset'
import '../styles/keyboard.css'
import './CenteredModal.css'

// Steady cards reserve room for the keyboard before it ever opens. Until one
// has been measured, assume an iPhone keyboard with the QuickType bar. Desktop
// web has no software keyboard, so it reserves nothing.
const DEFAULT_KEYBOARD_INSET =
  Capacitor.isNativePlatform() ||
  (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches)
    ? 336
    : 0

// The tallest keyboard seen so far. Fields differ (QuickType on or off), and
// reserving the tallest one means the card fits above all of them and the
// reserve stops changing once each kind has been seen.
let measuredKeyboardInset = 0
subscribeKeyboardInset((inset) => {
  if (inset > measuredKeyboardInset) measuredKeyboardInset = inset
})

function keyboardReserve() {
  return measuredKeyboardInset || DEFAULT_KEYBOARD_INSET
}

// ── One dim for every box ─────────────────────────────────────────────────
// Each open box holds the shared dim. When the last holder lets go, the fade
// out waits one frame: a box that opens in the same commit (picker → Log a
// session) or the next frame takes the hold over and the dim never moves. A
// box that opens later reverses the fade from wherever it is. A box opened
// over another box that is still open is nested and adds its own dim.
let sharedDim = null
let dimHolders = 0
let dimReleaseFrame = 0

function sharedDimElement() {
  if (!sharedDim) {
    sharedDim = document.createElement('div')
    sharedDim.className = 'cm-dim cm-dim--shared'
    sharedDim.setAttribute('aria-hidden', 'true')
    sharedDim.style.opacity = '0'
    document.body.appendChild(sharedDim)
  }
  return sharedDim
}

// ── Taking over a menu's dim ──────────────────────────────────────────────
// A menu with a dim of its own (Home's + menu) opens a box. Drop the menu's dim
// and the page flashes at full brightness until the shared one has faded in;
// fade one while the other fades and the page dips too dark. So the menu's dim
// is held where it is until the box is drawn, and then gives way by exactly as
// much as the shared dim adds: behind the box, the page does not change.
const SHARED_DIM_ALPHA = 0.6 // .cm-dim in CenteredModal.css
const CARRY_LIMIT_MS = 900
const CARRY_STEPS = 12
let carried = null

function endCarry(carry) {
  window.clearTimeout(carry.timer)
  carry.animations.forEach((a) => a.cancel())
  if (carried === carry) carried = null
}

/** Hold a closing menu's dim for the box it is about to open. `el` is solid
 *  black, so its opacity is how much it darkens the page. */
export function carryDim(el, reduced) {
  dropCarriedDim()
  if (!el?.animate) return
  const at = Number(getComputedStyle(el).opacity)
  const carry = { el, at, timer: 0, animations: [] }
  carry.animations.push(
    el.animate([{ opacity: at }, { opacity: at }], { duration: 1, fill: 'forwards' })
  )
  // The box never came: let the page back in.
  carry.timer = window.setTimeout(() => {
    const out = el.animate(
      [{ opacity: at }, { opacity: 0 }],
      { ...popDimTiming(reduced, true), fill: 'forwards' }
    )
    carry.animations.push(out)
    out.onfinish = () => endCarry(carry)
  }, CARRY_LIMIT_MS)
  carried = carry
}

/** The menu is opening again: its dim is its own. */
export function dropCarriedDim() {
  if (carried) endCarry(carried)
}

function giveWay(from, timing) {
  const carry = carried
  if (!carry) return null
  window.clearTimeout(carry.timer)
  const light = 1 - carry.at
  const rest = 1 - SHARED_DIM_ALPHA
  const frames = Array.from({ length: CARRY_STEPS + 1 }, (_, i) => {
    const p = i / CARRY_STEPS
    const shared = from + (1 - from) * p
    const wanted = light + (rest - light) * p
    const own = 1 - wanted / (1 - SHARED_DIM_ALPHA * shared)
    return { offset: p, opacity: Math.min(1, Math.max(0, own)) }
  })
  const out = carry.el.animate(frames, { ...timing, fill: 'forwards' })
  carry.animations.push(out)
  out.onfinish = () => endCarry(carry)
  return out
}

function fadeSharedDim(to, reduced, inMs) {
  const el = sharedDimElement()
  const from = Number(getComputedStyle(el).opacity)
  el.getAnimations().forEach((a) => a.cancel())
  el.style.opacity = String(to)
  const timing = popDimTiming(reduced, to === 0, inMs)
  const giving = to === 1 ? giveWay(from, timing) : null
  if (from === to) return
  const fade = el.animate([{ opacity: from }, { opacity: to }], timing)
  if (giving) {
    // One clock for the pair. Left to start by themselves, one can begin a
    // frame or two after the other, and the page dips in between.
    const now = document.timeline.currentTime
    giving.startTime = now
    fade.startTime = now
  }
}

/** Takes the hold. The fade itself is started by the caller once the card
 *  has been drawn (see DRAW FIRST below). Returns true when another box is
 *  already open underneath (nested). */
function holdSharedDim() {
  const nested = dimHolders > 0
  dimHolders += 1
  if (dimReleaseFrame) {
    cancelAnimationFrame(dimReleaseFrame)
    dimReleaseFrame = 0
  }
  return nested
}

function releaseSharedDim(reduced) {
  dimHolders = Math.max(0, dimHolders - 1)
  if (dimHolders > 0 || dimReleaseFrame) return
  dimReleaseFrame = requestAnimationFrame(() => {
    dimReleaseFrame = 0
    if (dimHolders === 0) fadeSharedDim(0, reduced)
  })
}

// A field that focuses while its card is still fading in (an autoFocus, or a
// composer's open timer) is focused when the fade completes instead, so the
// keyboard never rises during the enter. Only `.focus()` calls are held; a
// tap focuses natively. `data-kb-now` (keyboardOnOpen) opts out: that card
// opens with the keyboard, so the focus has to land in the same tap.
const ENTERING = 'cm-pop--entering'
const pendingFocus = new WeakMap()
if (typeof HTMLElement !== 'undefined' && !HTMLElement.prototype.focus.cmHeld) {
  const nativeFocus = HTMLElement.prototype.focus
  const heldFocus = function focus(options) {
    const pop = this.closest?.(`.${ENTERING}`)
    if (pop && !pop.hasAttribute('data-kb-now')) {
      pendingFocus.set(pop, [this, options])
      return
    }
    nativeFocus.call(this, options)
  }
  heldFocus.cmHeld = true
  HTMLElement.prototype.focus = heldFocus
}

/**
 * CenteredModal — a stable, centered iOS-style popup dialog.
 *
 * This is the shared presentation shell for every box you type in. It never
 * slides: it fades in at the center (opacity 0 → 1, scale 0.96 → 1,
 * MOTION.popIn on the move curve) over a dim that fades with it, and fades
 * out (scale 0.98, MOTION.popOut on the leave curve). One dim is shared by
 * every box, so a box replacing a box crossfades over a steady dim. Reduced
 * motion keeps the fade and drops the scale. Only opacity and transform
 * animate, and nothing that animates is blurred.
 *
 * Keyboard-aware for free: every modal rendered through this shell adopts the
 * shared `modal` keyboard behaviour (see src/styles/keyboard.css). The card is
 * transform-lifted by half the keyboard height — re-centering it in the space
 * that remains — and capped in height so overflow scrolls rather than hiding
 * behind the keyboard. No per-modal measurement, and no per-modal CSS.
 *
 * The card itself is `overflow: hidden` + flex column; children own their
 * internal scroll regions (so e.g. a pinned header can stay fixed while a
 * results list scrolls). Wrap free-flowing content in `.cm-scroll` to get a
 * single scrollable body.
 *
 * Props:
 *   isOpen            boolean — drives mount + enter/exit animation
 *   onClose           () => void — backdrop tap / Escape (parent decides
 *                      whether to confirm-if-unsaved)
 *   onExited          () => void — fired after the exit animation completes
 *                      (use to navigate away only once the close is smooth)
 *   children          modal contents
 *   className         extra class on the card
 *   ariaLabel         dialog aria-label
 *   maxWidth          card max width in px (default 360)
 *   dismissOnBackdrop whether tapping the backdrop calls onClose (default true)
 *   grab              whether the grab line (the swipe-down handle) shows
 *                      (default true). false: no line and no swipe-down; the
 *                      backdrop, Escape and the box's own button still close it.
 *   steady            submit boxes only. true: the card hugs its content up to
 *                      the height left with the keyboard up; 'fill': it takes
 *                      that height. The size never follows the keyboard, the
 *                      keyboard only slides the card. Taps inside the card keep
 *                      the keyboard up.
 *   calm              true: the card and the dim fade in over MOTION.popInCalm
 *                      instead of MOTION.popIn. For a box that follows a menu
 *                      row or swaps for another box. Off everywhere else.
 *   keyboardOnOpen    this card always opens with the keyboard. It mounts
 *                      already lifted by the last keyboard height (336 until
 *                      one has been measured) with no slide, and a focus
 *                      inside it is not held for the enter animation. Other
 *                      modals leave this off.
 */
function CenteredModal({
  isOpen,
  onClose,
  onExited,
  children,
  className = '',
  ariaLabel,
  maxWidth = 360,
  dismissOnBackdrop = true,
  grab = true,
  steady = false,
  keyboardOnOpen = false,
  calm = false,
}) {
  const { reduced } = useMotionPreference()
  const { dragProps, startDrag } = useSheetDrag(reduced, onClose)
  const popRef = useRef(null)
  const cardRef = useRef(null)
  const wasOpen = useRef(false)
  const [reserve, setReserve] = useState(keyboardReserve)
  const [nested, setNested] = useState(false)
  // False while the card is mounted but not yet drawn (DRAW FIRST below).
  const [armed, setArmed] = useState(false)
  // Sampled when a keyboardOnOpen card opens, during render, so the lift
  // element is created already translated — a layout-effect update would
  // commit it at rest first and the armed transition would slide it up.
  // Null once the real inset is published and .kb-modal-lift takes over.
  const [liftArmed, setLiftArmed] = useState(false)
  const [openLift, setOpenLift] = useState(null)
  const armLift = keyboardOnOpen && isOpen
  if (armLift !== liftArmed) {
    setLiftArmed(armLift)
    setOpenLift(armLift ? (getLastKeyboardHeight() || DEFAULT_KEYBOARD_INSET) : null)
  }
  const reducedRef = useRef(reduced)
  reducedRef.current = reduced

  // ── Shared dim: hold while open ───────────────────────────────────────
  // Layout effect so the hold is taken before paint, and so a box closing
  // and a box opening in the same commit release and hold back to back.
  //
  // DRAW FIRST, THEN FADE. Opening a box re-renders the page under it and
  // mounts the box's contents. When the fade started in that same frame, the
  // work ate most of it and the box and the dim landed as a hard cut. So the
  // card is mounted held at its first frame, and two frames later, once it
  // has been drawn, `armed` starts the card's fade and the dim's together.
  // The timeout is only for a webview that never schedules that second frame.
  useLayoutEffect(() => {
    if (!isOpen) {
      setArmed(false)
      return undefined
    }
    setNested(holdSharedDim())
    const inMs = calm ? MOTION.popInCalm : undefined
    let done = false
    let frame = 0
    const arm = () => {
      if (done) return
      done = true
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      fadeSharedDim(1, reducedRef.current, inMs)
      setArmed(true)
    }
    const timer = window.setTimeout(arm, 140)
    if (reducedRef.current) arm()
    else {
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(arm)
      })
    }
    return () => {
      done = true
      cancelAnimationFrame(frame)
      window.clearTimeout(timer)
      releaseSharedDim(reducedRef.current)
    }
  }, [isOpen])

  // ── Body scroll lock while open ───────────────────────────────────────
  useEffect(() => {
    if (!isOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [isOpen])

  // ── Escape to dismiss ─────────────────────────────────────────────────
  useEffect(() => {
    if (!isOpen) return
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose?.()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [isOpen, onClose])

  // ── keyboardOnOpen: hand off to the real inset once it exists ──────────
  // The subscription fires immediately with the current inset (0 on a fresh
  // open). A later positive value drops the prediction; .kb-modal-lift's
  // transition, already armed, eases only the difference.
  useLayoutEffect(() => {
    if (!armLift || openLift == null) return undefined
    return subscribeKeyboardInset((inset) => {
      if (inset > 0) setOpenLift(null)
    })
  }, [armLift, openLift])

  // ── Steady: size once per open, correct at most once ──────────────────
  // The reserve is read when the card opens. If the first keyboard of this
  // open turns out taller, grow the reserve once, after the keyboard has
  // settled, so the correction never lands mid-slide.
  useLayoutEffect(() => {
    if (!steady || !isOpen) return undefined
    setReserve(keyboardReserve())
    let corrected = false
    let cancelSettled = null
    const unsubscribe = subscribeKeyboardInset((inset) => {
      if (corrected || inset <= 0) return
      cancelSettled?.()
      cancelSettled = whenKeyboardSettled(() => {
        corrected = true
        setReserve((prev) => Math.max(prev, keyboardReserve()))
      })
    })
    return () => {
      unsubscribe()
      cancelSettled?.()
    }
  }, [steady, isOpen])

  // ── Steady: the keyboard goes down with the card ──────────────────────
  // Taps inside a steady card keep the keyboard up, so closing it (Cancel,
  // Post, opening a matching question) has to drop the keyboard itself.
  useEffect(() => {
    const closing = wasOpen.current && !isOpen
    wasOpen.current = isOpen
    if (!steady || !closing || !isKeyboardOpen()) return
    if (cardRef.current?.contains(document.activeElement)) void hideKeyboard()
  }, [steady, isOpen])

  // ── Enter / exit bookkeeping ──────────────────────────────────────────
  // Classes are toggled on the DOM node, not through state, so the fade
  // never re-renders the card's contents. The pop mounts with ENTERING
  // (see the JSX); it holds focus and carries will-change until the enter
  // completes. A card closed mid-enter keeps holding focus until it unmounts.
  const finishEnter = () => {
    const pop = popRef.current
    if (!pop?.classList.contains(ENTERING) || pop.classList.contains('cm-pop--leaving')) return
    pop.classList.remove(ENTERING)
    const pending = pendingFocus.get(pop)
    pendingFocus.delete(pop)
    if (pending && pending[0].isConnected) pending[0].focus(pending[1])
  }

  useEffect(() => {
    if (!isOpen) return undefined
    // Safety net if Motion never reports completion.
    const timer = window.setTimeout(finishEnter, MOTION.popIn * 2 + 140)
    return () => window.clearTimeout(timer)
  }, [isOpen])

  const popHandlers = {
    onAnimationStart: (definition) => {
      if (definition !== VARIANT.out) return
      const pop = popRef.current
      if (!pop) return
      pop.classList.add('cm-pop--leaving')
      pendingFocus.delete(pop)
    },
    onAnimationComplete: (definition) => {
      if (definition === VARIANT.in) finishEnter()
    },
  }

  const handleBackdrop = () => {
    if (isKeyboardOpen()) {
      void hideKeyboard()
      return
    }
    if (dismissOnBackdrop) onClose?.()
  }

  let sizeClass = 'kb-modal-fit'
  if (steady === 'fill') sizeClass = 'cm-card--steady cm-card--steady-fill'
  else if (steady) sizeClass = 'cm-card--steady'

  const cardStyle = steady
    ? { maxWidth: `${maxWidth}px`, '--cm-keyboard-reserve': `${reserve}px` }
    : { maxWidth: `${maxWidth}px` }

  return createPortal(
    <AnimatePresence onExitComplete={onExited}>
      {isOpen && (
        <motion.div
          className={`cm-overlay kb-no-blur-while-animating${steady ? ' cm-overlay--steady' : ''}`}
          onClick={handleBackdrop}
        >
          {nested && <motion.div className="cm-dim" aria-hidden="true" {...popDim(reduced)} />}
          <div
            className={`cm-lift kb-modal-lift${openLift != null ? ' kb-modal-lift--predict' : ''}`}
            style={openLift != null ? { '--kb-predicted-inset': `${openLift}px` } : undefined}
          >
            {/* The fade lives on its own layer: Motion's whole-transform
                string would override the card's drag `y`. */}
            <motion.div
              ref={popRef}
              className={`cm-pop ${ENTERING}`}
              {...popCard(reduced, calm ? MOTION.popInCalm : undefined)}
              // After the spread on purpose: holds the card at its first
              // frame until it has been drawn.
              animate={armed ? VARIANT.in : VARIANT.from}
              {...popHandlers}
              data-kb-now={keyboardOnOpen ? '' : undefined}
            >
              <motion.div
                ref={cardRef}
                className={`cm-card ${sizeClass} ${className}`.trim()}
                onClick={(e) => e.stopPropagation()}
                role="dialog"
                aria-modal="true"
                aria-label={ariaLabel}
                data-kb-keep={steady ? '' : undefined}
                {...(grab ? dragProps : null)}
                // After the spread on purpose: dragProps carries its own
                // style (the drag's y), which must add to the card's style,
                // not replace it.
                style={grab && dragProps.style ? { ...cardStyle, ...dragProps.style } : cardStyle}
              >
                {grab ? (
                  <div
                    className="cm-grab"
                    aria-hidden="true"
                    onPointerDown={startDrag}
                  />
                ) : null}
                {children}
              </motion.div>
            </motion.div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  )
}

export default CenteredModal
