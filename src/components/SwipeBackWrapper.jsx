import React, { useContext, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { PageTransitionPhase } from './PageTransition'
import {
  beginBack,
  setBackProgress,
  finishBack,
  teardownBack,
  hasNativeSwipeBack,
  postNativeSwipeBack,
  beginNativeBack,
  commitNativeBack,
  cancelNativeBack,
  isBackBusy,
  subscribeBackBusy,
} from './backTransition'
import {
  consumeSettingsSearchBack,
  settingsSearchBackActive,
} from '../config/settingsSearchBack'
import './SwipeBackWrapper.css'

// Native-feeling left-edge swipe-to-go-back.
//
// A touch that starts within EDGE px of the screen's left edge and drags
// rightward translates the page under the finger. Release past THRESHOLD (or
// with enough velocity) completes the travel and calls navigate(-1);
// otherwise both layers spring back to rest.
//
// Only secondary / pushed screens opt in (App.jsx passes swipeBack to their
// PageTransition). Top-level tab screens never mount this wrapper.
//
// WHAT'S BEHIND THE DRAGGING PAGE
// The previous screen — revealed for real, offset left and sliding into place
// in parallax as this page leaves, which is the part that sells the gesture.
// It is a DOM snapshot of that screen captured at push time rather than a live
// route layer; backTransition.js documents why a live layer isn't achievable
// in this architecture (single scroll container, single-instance contexts) and
// what the snapshot does and doesn't preserve.
//
// This file no longer owns any transform. It converts finger travel into a
// progress value and hands it to backTransition.js, which moves this page AND
// the screen behind it from the same number. A back BUTTON press reaches the
// same controller through AnimatedRoutes' POP handling, so the two produce one
// visual result rather than two similar ones.
const EDGE = 24 // px from the left edge where a back-swipe may begin
const DECIDE_PX = 6 // travel before the gesture is called horizontal or vertical
const HORIZONTAL_LEAN = 0.6 // horizontal when |dx| >= |dy| * this
const COMMIT_PROGRESS = 0.35 // fraction of the width that commits
const VELOCITY = 0.5 // px/ms flick speed that commits regardless of travel
const FPS_FLAG = 'cpSwipeFps'

// NATIVE iOS FINGER PATH
// When the iOS shell registered the cpSwipeBack handler, ViewController.swift
// owns the finger (a UIScreenEdgePanGestureRecognizer moving a snapshot at the
// screen's refresh rate; the web view caps finger-driven motion at 60/s). The
// wrapper then attaches NO touch listeners. It only tells native when a swipe
// is allowed, and answers window.__cpNativeBack(begin | commit | cancel) by
// calling the same backTransition internals the JS swipe uses. The website,
// Android and any build without the handler keep the JS swipe below unchanged.
const NATIVE = hasNativeSwipeBack()
const POPUP_SELECTOR = '[aria-modal="true"], [role="dialog"], [role="alertdialog"]'
// settingsSearchBack has no change event and lives outside this feature.
const SEARCH_POLL_MS = 100

/** Wrappers mounted for the current route, newest last. */
const live = new Set()
const gate = { dialog: false, lock: false, keyboard: false, search: false, busy: false }
let published = false
let stopWatching = null
let nativeSession = null

function publishEnabled() {
  const enabled =
    live.size > 0 &&
    !gate.dialog &&
    !gate.lock &&
    !gate.keyboard &&
    !gate.search &&
    !gate.busy
  if (enabled === published) return
  published = enabled
  postNativeSwipeBack({ enabled })
}

function readBodyGates() {
  const cl = document.body.classList
  gate.keyboard = cl.contains('keyboard-open') || cl.contains('keyboard-animating')
  // Sheets and modals lock page scroll through body overflow.
  gate.lock = document.body.style.overflow === 'hidden'
}

function startWatching() {
  let frame = 0
  const readDialog = () => {
    frame = 0
    gate.dialog = !!document.querySelector(POPUP_SELECTOR)
    publishEnabled()
  }
  const readBody = () => {
    readBodyGates()
    publishEnabled()
  }

  const tree = new MutationObserver(() => {
    if (!frame) frame = requestAnimationFrame(readDialog)
  })
  tree.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-modal', 'role'],
  })
  const body = new MutationObserver(readBody)
  body.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] })
  const poll = window.setInterval(() => {
    const search = settingsSearchBackActive()
    if (search === gate.search) return
    gate.search = search
    publishEnabled()
  }, SEARCH_POLL_MS)
  const unsubscribeBusy = subscribeBackBusy((busy) => {
    gate.busy = busy
    publishEnabled()
  })

  readBodyGates()
  gate.search = settingsSearchBackActive()
  gate.busy = isBackBusy()
  gate.dialog = !!document.querySelector(POPUP_SELECTOR)

  return () => {
    tree.disconnect()
    body.disconnect()
    window.clearInterval(poll)
    unsubscribeBusy()
    if (frame) cancelAnimationFrame(frame)
    gate.dialog = false
    gate.lock = false
    gate.keyboard = false
    gate.search = false
    gate.busy = false
  }
}

function addLive(token) {
  live.add(token)
  if (live.size === 1) stopWatching = startWatching()
  publishEnabled()
}

function removeLive(token) {
  live.delete(token)
  if (live.size === 0 && stopWatching) {
    stopWatching()
    stopWatching = null
  }
  publishEnabled()
}

if (NATIVE) {
  // Native defaults to "not allowed"; say so again in case the page reloaded
  // while a previous page had reported true.
  postNativeSwipeBack({ enabled: false })
  window.__cpNativeBack = (phase) => {
    if (phase === 'begin') {
      const token = [...live].pop() || null
      nativeSession = { navigate: token ? token.navigate : null }
      beginNativeBack({ topLayer: token ? token.el : null })
    } else if (phase === 'commit') {
      const session = nativeSession
      nativeSession = null
      // One navigate(-1) per swipe: the session is spent here.
      commitNativeBack({ onDone: () => session?.navigate?.(-1) })
    } else if (phase === 'cancel') {
      nativeSession = null
      cancelNativeBack()
    }
  }
}

let fpsBanner = null
let fpsBannerTimer = 0

function showFpsBanner(text) {
  if (fpsBannerTimer) clearTimeout(fpsBannerTimer)
  if (fpsBanner) fpsBanner.remove()
  const node = document.createElement('div')
  node.className = 'swipe-fps text-caption'
  node.setAttribute('aria-hidden', 'true')
  node.textContent = text
  document.body.appendChild(node)
  fpsBanner = node
  fpsBannerTimer = window.setTimeout(() => {
    node.remove()
    if (fpsBanner === node) fpsBanner = null
    fpsBannerTimer = 0
  }, 4000)
}

function fpsFlagOn() {
  try {
    return localStorage.getItem(FPS_FLAG) === '1'
  } catch {
    return false
  }
}

export default function SwipeBackWrapper({ children }) {
  const navigate = useNavigate()
  const { reduced } = useMotionPreference()
  const elRef = useRef(null)
  const reducedRef = useRef(reduced)
  reducedRef.current = reduced
  const exiting = (useContext(PageTransitionPhase)?.phase ?? 'current') === 'exiting'

  // Native iOS: only report whether a swipe is allowed. Native tracks the finger.
  useEffect(() => {
    if (!NATIVE || exiting || reduced) return undefined
    const el = elRef.current
    if (!el) return undefined
    const token = { el, navigate }
    addLive(token)
    return () => removeLive(token)
  }, [exiting, reduced, navigate])

  useEffect(() => {
    const el = elRef.current
    if (!el || NATIVE) return undefined

    const state = {
      active: false,
      decided: false,
      horizontal: false,
      dragging: false,
      startX: 0,
      startY: 0,
      startT: 0,
      dx: 0,
      vx: 0,
      lastX: 0,
      lastT: 0,
      width: 0,
      navigating: false,
      navigated: false,
    }

    // Single source of truth for the navigation so the controller's completion
    // callback can never fire it twice (which would pop two history entries).
    const goBackOnce = () => {
      if (state.navigated) return
      state.navigated = true
      navigate(-1)
    }

    let fps = null

    const startFps = () => {
      if (fps || !fpsFlagOn()) return
      fps = { moves: 0, frames: 0, t0: performance.now(), raf: 0 }
      const loop = () => {
        if (!fps) return
        fps.frames += 1
        fps.raf = requestAnimationFrame(loop)
      }
      fps.raf = requestAnimationFrame(loop)
    }

    const stopFps = () => {
      if (!fps) return
      cancelAnimationFrame(fps.raf)
      const secs = Math.max((performance.now() - fps.t0) / 1000, 0.001)
      const moves = Math.round(fps.moves / secs)
      const frames = Math.round(fps.frames / secs)
      fps = null
      showFpsBanner(`moves ${moves}/s · frames ${frames}/s`)
    }

    const reset = () => {
      state.active = false
      state.decided = false
      state.horizontal = false
      state.dragging = false
      state.dx = 0
      state.vx = 0
      el.style.webkitUserSelect = ''
      el.style.userSelect = ''
      el.classList.remove('swipe-back--dragging')
    }

    const onStart = (e) => {
      if (state.navigating) return
      const t = e.touches[0]
      if (!t || t.clientX > EDGE) return
      state.active = true
      state.decided = false
      state.horizontal = false
      state.startX = t.clientX
      state.startY = t.clientY
      state.startT = performance.now()
      state.dx = 0
      state.vx = 0
      state.lastX = t.clientX
      state.lastT = state.startT
    }

    const onMove = (e) => {
      if (!state.active) return
      const t = e.touches[0]
      if (!t) return

      // This touch began in the edge strip, so it belongs to the back
      // gesture. Cancel scrolling on the first move, before the axis is
      // known — touch-action and a later preventDefault cannot stop a
      // scroll the browser has already started. A tap has no move, so
      // clicks in the strip still fire.
      if (e.cancelable) e.preventDefault()

      const dx = t.clientX - state.startX
      const dy = t.clientY - state.startY

      if (!state.decided) {
        if (Math.abs(dx) < DECIDE_PX && Math.abs(dy) < DECIDE_PX) return
        state.decided = true
        // Lean horizontal: a slightly diagonal edge swipe is a back, not a scroll.
        state.horizontal = Math.abs(dx) >= Math.abs(dy) * HORIZONTAL_LEAN
        if (!state.horizontal) {
          state.active = false
          return
        }
        // Synchronous — a class update would land a frame late, and iOS
        // will have already started selecting text.
        el.style.webkitUserSelect = 'none'
        el.style.userSelect = 'none'
        el.classList.add('swipe-back--dragging')
        // Reveal the pre-mounted window. Building one here is only the
        // fallback for a swipe that arrives before that window exists.
        // Search open: this swipe dismisses the field. Don't reveal
        // the screen underneath — a second swipe is the one that leaves.
        if (!reducedRef.current && !settingsSearchBackActive()) {
          state.width = beginBack({ topLayer: el }) || el.offsetWidth
          state.dragging = true
        }
        startFps()
      }

      if (!state.horizontal) return

      if (fps) fps.moves += 1

      state.dx = dx > 0 ? dx : 0
      const now = performance.now()
      state.vx = (t.clientX - state.lastX) / Math.max(1, now - state.lastT)
      state.lastX = t.clientX
      state.lastT = now
      if (state.dragging && state.width) {
        setBackProgress(state.dx / state.width)
      }
    }

    const onEnd = () => {
      if (!state.active || !state.horizontal) {
        reset()
        return
      }
      stopFps()
      const progress = state.width ? state.dx / state.width : 0
      const commit = progress > COMMIT_PROGRESS || state.vx > VELOCITY
      const dragging = state.dragging
      reset()

      if (commit && consumeSettingsSearchBack()) {
        if (dragging) finishBack({ commit: false })
        return
      }

      if (!dragging) {
        // Reduced motion: no gesture animation at all, just the navigation.
        if (commit) {
          state.navigating = true
          goBackOnce()
        }
        return
      }

      if (commit) state.navigating = true
      finishBack({ commit, onDone: goBackOnce })
    }

    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    el.addEventListener('touchcancel', onEnd, { passive: true })

    return () => {
      // If this page unmounts mid-gesture (a deep link, a programmatic
      // navigation) the reveal must not outlive it.
      if (state.dragging && !state.navigating) teardownBack()
      if (fps) {
        cancelAnimationFrame(fps.raf)
        fps = null
      }
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
      el.removeEventListener('touchcancel', onEnd)
    }
  }, [navigate])

  return (
    <div ref={elRef} className="swipe-back">
      {children}
    </div>
  )
}
