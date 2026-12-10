import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { House, Compass, BookCopy, User, MessageCircleQuestionMark as MessageCircleQuestion } from 'lucide-react'
import { useUnreadMessages } from '../contexts/UnreadMessagesContext'
import { useAuth } from '../contexts/AuthContext'
import { peekSWR, subscribeSWR } from '../services/swrCache'
import { qaHomeKey } from '../services/qaService'
import { hapticImpact } from '../utils/haptics'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { EASE_CSS, MOTION } from '../motion/xMotion'
import { SETTINGS_CHANGED_EVENT } from '../services/userSettingsService'
import AdBanner from './AdBanner'
import './BottomNav.css'

// Fired by ListDetail's long-press drag-to-reorder interaction so this
// globally-mounted nav (rendered once in App.jsx, outside any page's
// component tree) can slide out of the way while a grid item is being
// dragged, and slide back once the drag session ends. detail: { active }.
export const LIST_REORDER_DRAG_EVENT = 'gt:listReorderDragActive'

// Tapping the tab whose root is already on screen. AppContent scrolls
// `.main-content` to the top instead of navigating.
export const TAB_RESELECT_EVENT = 'gt:tabReselect'

/**
 * Glass floating-pill bottom navigation.
 *
 * Icon-only tabs (Home, Discover, Q&A, Library, Profile — Q&A is built in
 * for every account, no flag read) sit in a translucent, blurred pill that
 * floats 12 px above the bottom of the viewport. One bubble element rests
 * behind the open tab. It is positioned from the measured tab slots and moved
 * only with `transform`; it takes the per-screen gradient of the tab it rests
 * on via `data-tab` driving the `--grad-nav-*` / `--glow-nav-*` tokens in
 * BottomNav.css.
 *
 * Press and slide ("scrub"): press the bar and either move more than 8 px
 * sideways or hold for 170 ms, and the bubble lifts and follows the finger
 * with a light pull toward the nearest tab, a small label names that tab, and
 * a Light haptic ticks each time the nearest tab changes. Nothing navigates
 * until release; releasing opens the tab under the bubble exactly as a tap on
 * it would. Cancel (pointercancel, the bar hiding, the app backgrounding)
 * returns the bubble to the open tab and navigates nowhere.
 *
 * Taps never go through the scrub path: a quick tap is the browser's own
 * click on the real <Link>, so VoiceOver, keyboard and screen-reader
 * activation behave as before. Only a gesture that became a scrub (or was
 * abandoned as a vertical swipe) suppresses the click that follows it.
 *
 * Notes:
 *   - "Discover" merges the legacy Explore + Search tabs. The /explore and
 *     /search routes both still resolve (App.jsx aliases /explore → the
 *     same component as /discover); this tab reads as active for any of
 *     /discover, /explore, /search, or /browse/* (the last only when the
 *     push started on Discover, see tabOrigin).
 *   - The bubble travels on MOTION.navPill with the shared `move` curve.
 *     Reduced-motion users get no lift and no glide: it jumps.
 *   - Haptics go through utils/haptics.js (Light, only when selection
 *     changes; re-tapping the open tab is silent).
 */
/**
 * Last tab root the user landed on. Pushed screens (/game, /qa/game, …)
 * are not roots, so this stays until the next tab tap. Q&A subroutes
 * light the Q&A tab only while this is 'qa'; /browse/* lights Discover
 * only while this is 'discover'. No other tab's isActive includes them,
 * same as /game, which no tab claims.
 */
let tabOrigin = null

const TAB_ROOT_ORIGIN = {
  '/': 'home',
  '/home': 'home',
  '/discover': 'discover',
  '/explore': 'discover',
  '/library': 'library',
  '/profile': 'profile',
  '/qa': 'qa',
}

function rememberTabOrigin(pathname) {
  const id = TAB_ROOT_ORIGIN[pathname]
  if (id) tabOrigin = id
  // /search lights Discover itself, so a browse tile tapped there came from
  // Discover. It is not a tab root (tapping Discover there still navigates).
  else if (pathname.startsWith('/search')) tabOrigin = 'discover'
}

if (typeof window !== 'undefined') {
  window.addEventListener('gt:user-data-cleared', () => {
    tabOrigin = null
  })
}

const NAV_ITEMS = [
  {
    id: 'home',
    to: '/',
    label: 'Home',
    Icon: House,
    isActive: (path) => path === '/' || path === '/home',
  },
  {
    id: 'discover',
    to: '/discover',
    label: 'Discover',
    Icon: Compass,
    isActive: (path) =>
      path.startsWith('/discover') ||
      path.startsWith('/explore') ||
      path.startsWith('/search') ||
      // /browse/* only when the push started on Discover, same rule as
      // /qa/*. From Home -> game -> genre it must not light Discover.
      (path.startsWith('/browse') && tabOrigin === 'discover'),
  },
  {
    id: 'library',
    to: '/library',
    label: 'Library',
    Icon: BookCopy,
    isActive: (path) =>
      path.startsWith('/library') ||
      path.startsWith('/wishlist') ||
      path.startsWith('/list/') ||
      path.startsWith('/smart-list/'),
  },
  {
    id: 'profile',
    to: '/profile',
    label: 'Profile',
    Icon: User,
    isActive: (path) =>
      path.startsWith('/profile') ||
      path.startsWith('/messages') ||
      path.startsWith('/stats'),
  },
]

const QA_ITEM = {
  id: 'qa',
  to: '/qa',
  label: 'Q&A',
  Icon: MessageCircleQuestion,
  // /qa always. /qa/* only when the push started on the Q&A tab.
  // A push from another tab (or a cold deep link) leaves every tab dark.
  isActive: (path) => path === '/qa' || (path.startsWith('/qa/') && tabOrigin === 'qa'),
}

// Home, Discover, Q&A, Library, Profile. Fixed for every account.
const FIVE_ITEMS = [NAV_ITEMS[0], NAV_ITEMS[1], QA_ITEM, NAV_ITEMS[2], NAV_ITEMS[3]]

function inboxHasNew(data) {
  return data?.inbox_has_new === true
}

// ---- Press-and-slide thresholds (checkpoint_glass_nav) ----
/** Horizontal travel that turns a press into a scrub. */
const SCRUB_SLOP_PX = 8
/** Held this long without moving, a press becomes a scrub too. */
const SCRUB_HOLD_MS = 170
/** How far the bubble is drawn toward the nearest tab while following. */
const SCRUB_PULL = 0.35
/** The lifted bubble. */
const LIFT_X = 1.14
const LIFT_Y = 1.2
/** Swallow the click a finger lift produces after a scrub / vertical swipe. */
const CLICK_GUARD_MS = 500
/** Lift, follow and settle all ride the quick seg curve: at most 180 ms. */
const SCRUB_MS = MOTION.segOut

/** Body states in which the bar is hidden, hiding, dimmed or off screen. */
function barBlockedByBody() {
  const cl = document.body.classList
  return (
    cl.contains('nav-pill-away') || cl.contains('nav-dimmed') || cl.contains('keyboard-open')
  )
}

function BottomNav({ scrollHidden = false }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { user } = useAuth()
  const { unreadCount } = useUnreadMessages()
  const { reduced } = useMotionPreference()
  const homeKey = qaHomeKey(user?.id)
  const [inboxNew, setInboxNew] = useState(() => inboxHasNew(homeKey ? peekSWR(homeKey) : undefined))
  const [dragReorderActive, setDragReorderActive] = useState(false)
  // { id, shift } of the tab under the bubble while scrubbing, else null.
  const [scrub, setScrub] = useState(null)
  const navRef = useRef(null)
  const bubbleRef = useRef(null)
  const labelRef = useRef(null)
  const linkRefs = useRef([])
  // Measured tab slots, relative to the bar's padding box.
  const geoRef = useRef({ slots: [], top: 0, w: 0, h: 0, navH: 0, navW: 0 })
  const gestureRef = useRef(null)
  const clickGuardRef = useRef(0)
  const restIdxRef = useRef(-1)
  const lastScrubRef = useRef(null)
  // Where the bubble was last sent, so a settle is not restarted at a new speed.
  const bubbleKeyRef = useRef('')

  rememberTabOrigin(location.pathname)

  const onTabRoot = TAB_ROOT_ORIGIN[location.pathname]
  const visuallyHidden = dragReorderActive || scrollHidden
  const activeIdx = FIVE_ITEMS.findIndex((item) => item.isActive(location.pathname))
  const activeId = activeIdx >= 0 ? FIVE_ITEMS[activeIdx].id : null
  const hotId = scrub ? scrub.id : activeId
  if (scrub) lastScrubRef.current = scrub

  // Newest values for handlers that outlive a render (pointer gesture, timers).
  const latestRef = useRef({})
  latestRef.current = { onTabRoot, visuallyHidden, reduced, activeIdx, location, navigate }

  useEffect(() => {
    if (!homeKey) {
      setInboxNew(false)
      return undefined
    }
    setInboxNew(inboxHasNew(peekSWR(homeKey)))
    return subscribeSWR(homeKey, (next) => setInboxNew(inboxHasNew(next)))
  }, [homeKey])

  useEffect(() => {
    const handler = (e) => setDragReorderActive(!!e.detail?.active)
    window.addEventListener(LIST_REORDER_DRAG_EVENT, handler)
    return () => window.removeEventListener(LIST_REORDER_DRAG_EVENT, handler)
  }, [])

  // Safety net — always show the nav again on route change, in case a
  // drag session was ever interrupted in a way that skipped its own
  // cleanup (e.g. the page unmounted mid-drag).
  useEffect(() => {
    setDragReorderActive(false)
  }, [location.pathname])

  // ---- Bubble geometry -------------------------------------------------

  /** Read each tab's slot. offsetLeft/Top are relative to the bar's padding
   *  box, the same origin the absolutely positioned bubble uses. */
  const measure = useCallback(() => {
    const nav = navRef.current
    const links = linkRefs.current
    const first = links[0]
    if (!nav || !first || !first.offsetWidth) {
      geoRef.current = { slots: [], top: 0, w: 0, h: 0, navH: 0, navW: 0 }
      return false
    }
    const slots = links.map((el) => ({ x: el.offsetLeft, w: el.offsetWidth }))
    const geo = {
      slots,
      top: first.offsetTop,
      w: first.offsetWidth,
      h: first.offsetHeight,
      navH: nav.offsetHeight,
      navW: nav.clientWidth,
    }
    geoRef.current = geo
    const bubble = bubbleRef.current
    if (bubble) {
      bubble.style.width = `${geo.w}px`
      bubble.style.height = `${geo.h}px`
    }
    return true
  }, [])

  /** The only thing that moves the bubble: transform. */
  const placeBubble = useCallback((x, { ms = 0, lift = false } = {}) => {
    const el = bubbleRef.current
    if (!el) return
    const calm = latestRef.current.reduced
    const dur = calm ? 0 : ms
    const sx = lift && !calm ? LIFT_X : 1
    const sy = lift && !calm ? LIFT_Y : 1
    const key = `${x}|${geoRef.current.top}|${sx}|${sy}`
    // Already there (or already on its way): leave the running glide alone, so
    // a release that settles in SCRUB_MS is not re-timed by the route change.
    if (key === bubbleKeyRef.current && !calm) return
    bubbleKeyRef.current = key
    el.style.transition = dur > 0 ? `transform ${dur}ms ${EASE_CSS.move}` : 'none'
    el.style.transform = `translate3d(${x}px, ${geoRef.current.top}px, 0) scale(${sx}, ${sy})`
  }, [])

  /** Put the bubble on the open tab. `ms` is the glide, 0 to jump. */
  const placeAtRest = useCallback(
    (ms) => {
      const idx = latestRef.current.activeIdx
      const slot = geoRef.current.slots[idx]
      if (idx < 0 || !slot) return
      placeBubble(slot.x, { ms })
    },
    [placeBubble]
  )

  // The open tab changed (a tap, a release, a back button, a deep link): glide
  // there. The first appearance, and coming back from "no tab open", jump.
  useLayoutEffect(() => {
    if (!measure()) {
      restIdxRef.current = -1
      return
    }
    if (gestureRef.current?.on) return
    if (activeIdx < 0) {
      restIdxRef.current = -1
      return
    }
    placeAtRest(restIdxRef.current >= 0 ? MOTION.navPill : 0)
    restIdxRef.current = activeIdx
  }, [activeIdx, measure, placeAtRest])

  // Re-measure when anything that sizes the bar changes: the window, the
  // text size setting, or the tabs themselves.
  useEffect(() => {
    const nav = navRef.current
    if (!nav) return undefined
    let frame = 0
    const remeasure = () => {
      frame = 0
      if (!measure()) return
      if (!gestureRef.current?.on) placeAtRest(0)
    }
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(remeasure)
    }
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedule) : null
    if (observer) {
      observer.observe(nav)
      linkRefs.current.forEach((el) => el && observer.observe(el))
    }
    window.addEventListener('resize', schedule)
    window.addEventListener('orientationchange', schedule)
    window.addEventListener(SETTINGS_CHANGED_EVENT, schedule)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('orientationchange', schedule)
      window.removeEventListener(SETTINGS_CHANGED_EVENT, schedule)
    }
  }, [measure, placeAtRest])

  // ---- Press and slide -------------------------------------------------

  /** Pointer x -> the bar's padding-box coordinates. */
  const localX = useCallback((clientX) => {
    const nav = navRef.current
    const rect = nav.getBoundingClientRect()
    return clientX - rect.left - nav.clientLeft
  }, [])

  /** Index of the tab whose centre is nearest the pointer. */
  const nearestIdx = useCallback(
    (x) => {
      const { slots } = geoRef.current
      let best = 0
      let bestDist = Infinity
      for (let i = 0; i < slots.length; i += 1) {
        const dist = Math.abs(slots[i].x + slots[i].w / 2 - x)
        if (dist < bestDist) {
          best = i
          bestDist = dist
        }
      }
      return best
    },
    []
  )

  const teardownScrub = useCallback((g) => {
    g.observer?.disconnect()
    g.observer = null
    if (g.pointerCaptured) {
      try {
        navRef.current?.releasePointerCapture(g.pointerId)
      } catch {
        /* capture already released */
      }
      g.pointerCaptured = false
    }
  }, [])

  /** Remove the gesture's window listeners and forget it. */
  const endGesture = useCallback(
    (g) => {
      clearTimeout(g.timer)
      teardownScrub(g)
      g.unlisten?.()
      if (gestureRef.current === g) gestureRef.current = null
    },
    [teardownScrub]
  )

  /** The bubble follows the finger: lifted, drawn toward the nearest tab. */
  const scrubTo = useCallback(
    (g, clientX) => {
      const { slots, w } = geoRef.current
      if (!slots.length) return
      const x = localX(clientX)
      const idx = nearestIdx(x)
      const first = slots[0].x
      const last = slots[slots.length - 1].x
      const free = Math.max(first, Math.min(last, x - w / 2))
      const pulled = free + (slots[idx].x - free) * SCRUB_PULL
      // Reduce Motion: no glide, so the bubble sits on the tab under the finger.
      const at = latestRef.current.reduced ? slots[idx].x : pulled
      placeBubble(at, { ms: SCRUB_MS, lift: true })
      if (idx !== g.idx) {
        g.idx = idx
        g.ticked = true
        setScrub({ id: FIVE_ITEMS[idx].id, shift: slots[idx].x + slots[idx].w / 2 - geoRef.current.navW / 2 })
        hapticImpact('Light')
      }
    },
    [localX, nearestIdx, placeBubble]
  )

  /** Back to the open tab; nothing navigates. */
  const cancelScrub = useCallback(
    (g, { fingerDown }) => {
      if (!g || g.dead) return
      clearTimeout(g.timer)
      const wasOn = g.on
      g.on = false
      g.dead = true
      teardownScrub(g)
      setScrub(null)
      if (wasOn) placeAtRest(SCRUB_MS)
      // The finger is still down: its lift must not click a tab.
      if (fingerDown) clickGuardRef.current = Infinity
      else endGesture(g)
    },
    [endGesture, placeAtRest, teardownScrub]
  )

  // The bar hid while the finger was down: its lift must not click a tab.
  const cancelActive = useCallback(() => {
    const g = gestureRef.current
    if (g) cancelScrub(g, { fingerDown: true })
  }, [cancelScrub])

  // The app left the foreground: the lift happens where nobody can see it, so
  // drop the gesture and only guard the click for a moment.
  const cancelForBackground = useCallback(() => {
    const g = gestureRef.current
    if (!g) return
    cancelScrub(g, { fingerDown: false })
    endGesture(g)
    clickGuardRef.current = performance.now() + CLICK_GUARD_MS
  }, [cancelScrub, endGesture])

  const beginScrub = useCallback(
    (g) => {
      const L = latestRef.current
      if (g.on || g.dead) return
      if (L.visuallyHidden || barBlockedByBody() || !geoRef.current.slots.length) {
        cancelScrub(g, { fingerDown: true })
        return
      }
      clearTimeout(g.timer)
      g.on = true
      try {
        navRef.current.setPointerCapture(g.pointerId)
        g.pointerCaptured = true
      } catch {
        /* pointer already gone; the release below still ends the gesture */
      }
      const { slots, navH, navW } = geoRef.current
      // With no open tab the bubble is hidden: park it under the finger first.
      if (L.activeIdx < 0) placeBubble(slots[g.startIdx].x, { ms: 0 })
      labelRef.current?.style.setProperty('--bn-nav-h', `${navH}px`)
      setScrub({
        id: FIVE_ITEMS[g.startIdx].id,
        shift: slots[g.startIdx].x + slots[g.startIdx].w / 2 - navW / 2,
      })
      // Anything that hides the bar, or leaves the app, ends the scrub.
      g.observer = new MutationObserver(() => {
        if (barBlockedByBody()) cancelActive()
      })
      g.observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
      scrubTo(g, g.lastX)
    },
    [cancelActive, cancelScrub, placeBubble, scrubTo]
  )

  /** Open a tab through the router, as a <Link> click does: a push, or a
   *  replace when the tab's path is exactly where we already are. */
  const goToTab = useCallback((item) => {
    const { location: here, navigate: go } = latestRef.current
    go(item.to, { replace: `${here.pathname}${here.search}${here.hash}` === item.to })
  }, [])

  /** A tap on a tab, for the one case where the browser's own click does not
   *  deliver it: a press held long enough to become a scrub, released
   *  without sliding. Same rules as the Link's click. */
  const tapTab = useCallback((item) => {
    const L = latestRef.current
    if (L.onTabRoot === item.id) {
      window.dispatchEvent(new CustomEvent(TAB_RESELECT_EVENT))
      return
    }
    hapticImpact('Light')
    goToTab(item)
  }, [goToTab])

  const releaseScrub = useCallback(
    (g) => {
      const L = latestRef.current
      const item = FIVE_ITEMS[g.idx]
      const slot = geoRef.current.slots[g.idx]
      setScrub(null)
      if (!g.slid) {
        // Held without moving: exactly a tap on that tab.
        if (slot && L.onTabRoot !== item.id) placeBubble(slot.x, { ms: SCRUB_MS })
        else placeAtRest(SCRUB_MS)
        tapTab(item)
      } else if (L.onTabRoot === item.id) {
        // Let go on the tab that is already open: nothing happens.
        placeAtRest(SCRUB_MS)
      } else {
        // Open the tab under the bubble, once, as a Link would. The tick that
        // fired on arrival was this action's haptic; only a slide that never
        // ticked still owes one.
        if (slot) placeBubble(slot.x, { ms: SCRUB_MS })
        if (!g.ticked) hapticImpact('Light')
        goToTab(item)
      }
    },
    [goToTab, placeAtRest, placeBubble, tapTab]
  )

  const onNavPointerDown = useCallback(
    (e) => {
      if (!e.isPrimary) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const L = latestRef.current
      const stale = gestureRef.current
      if (stale) {
        cancelScrub(stale, { fingerDown: false })
        endGesture(stale)
      }
      clickGuardRef.current = 0
      if (L.visuallyHidden || barBlockedByBody() || !geoRef.current.slots.length) return

      const g = {
        pointerId: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        lastX: e.clientX,
        startIdx: nearestIdx(localX(e.clientX)),
        idx: 0,
        on: false,
        dead: false,
        slid: false,
        ticked: false,
        abandoned: false,
        pointerCaptured: false,
        observer: null,
        timer: 0,
        unlisten: null,
      }
      g.idx = g.startIdx
      g.timer = setTimeout(() => {
        if (!g.on && !g.dead && !g.abandoned) beginScrub(g)
      }, SCRUB_HOLD_MS)

      const onMove = (ev) => {
        if (ev.pointerId !== g.pointerId || g.dead) return
        g.lastX = ev.clientX
        const dx = ev.clientX - g.x0
        const dy = ev.clientY - g.y0
        if (Math.abs(dx) > SCRUB_SLOP_PX) g.slid = true
        if (!g.on) {
          if (g.abandoned) return
          if (Math.abs(dx) > SCRUB_SLOP_PX) beginScrub(g)
          else if (Math.abs(dy) > SCRUB_SLOP_PX && Math.abs(dy) > Math.abs(dx)) {
            // A vertical swipe is not ours: no scrub, and no tap when it ends.
            g.abandoned = true
            clearTimeout(g.timer)
          }
          return
        }
        scrubTo(g, ev.clientX)
        if (g.idx !== g.startIdx) g.slid = true
      }
      const onUp = (ev) => {
        if (ev.pointerId !== g.pointerId) return
        const wasOn = g.on && !g.dead
        const swallow = g.on || g.dead || g.abandoned
        clearTimeout(g.timer)
        teardownScrub(g)
        g.on = false
        if (swallow) clickGuardRef.current = performance.now() + CLICK_GUARD_MS
        if (wasOn) releaseScrub(g)
        endGesture(g)
      }
      const onCancel = (ev) => {
        if (ev.pointerId !== g.pointerId) return
        cancelScrub(g, { fingerDown: false })
        endGesture(g)
        // A cancelled pointer produces no click, so nothing is left to swallow.
        clickGuardRef.current = 0
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      g.unlisten = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
      }
      gestureRef.current = g
    },
    [beginScrub, cancelScrub, endGesture, localX, nearestIdx, releaseScrub, scrubTo, teardownScrub]
  )

  // The click that follows a scrub, a cancelled scrub or a vertical swipe must
  // not also change tab.
  const onNavClickCapture = useCallback((e) => {
    if (performance.now() < clickGuardRef.current) {
      e.preventDefault()
      e.stopPropagation()
    }
  }, [])

  // The bar hid (scroll, reorder drag): a scrub in flight cancels.
  useEffect(() => {
    if (visuallyHidden) cancelActive()
  }, [visuallyHidden, cancelActive])

  // The app left the foreground: cancel.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') cancelForBackground()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', cancelForBackground)
    let handle = null
    let gone = false
    import('@capacitor/app')
      .then(({ App }) =>
        App.addListener('appStateChange', ({ isActive }) => {
          if (!isActive) cancelForBackground()
        })
      )
      .then((h) => {
        if (gone) h?.remove?.()
        else handle = h
      })
      .catch(() => {
        /* web build or plugin unavailable: visibilitychange covers it */
      })
    return () => {
      gone = true
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', cancelForBackground)
      handle?.remove?.()
    }
  }, [cancelForBackground])

  // Unmount: drop any gesture still holding window listeners.
  useEffect(
    () => () => {
      const g = gestureRef.current
      if (g) endGesture(g)
    },
    [endGesture]
  )

  // Hide on onboarding (App.jsx already guards auth/login screens).
  if (location.pathname === '/onboarding') return null

  const labelFor = scrub || lastScrubRef.current
  const labelItem = labelFor ? FIVE_ITEMS.find((item) => item.id === labelFor.id) : null

  return (
    <>
    {/* Free-user ad slot. Mounted here (and only here) so it exists exactly
        where the pill does, and hides whenever the pill hides. */}
    <AdBanner navRef={navRef} navHidden={visuallyHidden} />
    <nav
      ref={navRef}
      className={`bottom-nav bottom-nav--five${
        dragReorderActive ? ' bottom-nav--hidden' : ''
      }${scrollHidden && !dragReorderActive ? ' bottom-nav--scroll-hidden' : ''}${
        scrub ? ' bottom-nav--scrub' : ''
      }`}
      aria-label="Primary"
      aria-hidden={visuallyHidden || undefined}
      onPointerDown={onNavPointerDown}
      onClickCapture={onNavClickCapture}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
    >
      <span
        ref={bubbleRef}
        className="bottom-nav-bubble"
        data-tab={hotId || undefined}
        data-shown={hotId ? 'true' : 'false'}
        aria-hidden="true"
      />
      {FIVE_ITEMS.map(({ id, to, label, Icon, isActive }, index) => {
        const active = isActive(location.pathname)
        // Profile tab carries the unread-DM dot — there's no dedicated
        // Messages nav tab (out of scope, see BottomNav module docstring),
        // so this is what tells a user there's something to check. The
        // actual inbox entry point is a message-bubble icon in the
        // profile header (ProfilePlayerCard, own profile only), which
        // carries the same dot so the signal is consistent end to end.
        const showUnreadDot = id === 'profile' && unreadCount > 0
        // Q&A dot reads the cached home payload. Hidden while the tab is
        // active — the inbox button on the screen carries it then.
        const showQaDot = id === 'qa' && inboxNew && !active
        return (
          <Link
            key={id}
            ref={(el) => {
              linkRefs.current[index] = el
            }}
            to={to}
            draggable={false}
            aria-label={label}
            aria-current={active ? 'page' : undefined}
            data-tab={id}
            className={`bottom-nav-item${active ? ' active' : ''}${hotId === id ? ' is-hot' : ''}`}
            onClick={(e) => {
              // The open tab's root is already on screen: scroll to top, no
              // navigation, no haptic (re-tapping the selection is silent).
              if (onTabRoot === id) {
                e.preventDefault()
                window.dispatchEvent(new CustomEvent(TAB_RESELECT_EVENT))
                return
              }
              hapticImpact('Light')
            }}
          >
            <span className="bottom-nav-icon-wrap">
              <Icon className="bottom-nav-icon" aria-hidden="true" />
              {showUnreadDot && (
                <span
                  className="bottom-nav-unread"
                  aria-label={`${unreadCount} unread messages`}
                />
              )}
              {showQaDot && (
                <span
                  className="bottom-nav-unread bottom-nav-unread--qa"
                  aria-label="New answers"
                />
              )}
            </span>
          </Link>
        )
      })}
    </nav>
    {/* Sibling of the bar, not a child: a backdrop-filter inside another
        backdrop-filter only sees its parent, so it would not blur the page. */}
    <div
      ref={labelRef}
      className={`bottom-nav-label${scrub ? ' is-on' : ''}`}
      style={{ '--bn-label-shift': `${labelFor ? labelFor.shift : 0}px` }}
      aria-hidden="true"
    >
      {labelItem?.label}
    </div>
    </>
  )
}

export default BottomNav
