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
 * sideways or hold for 280 ms, and the bubble becomes a clear glass lens (the
 * gradient is hidden, never animated) that sits exactly under the finger: its
 * transform is written straight from pointermove inside requestAnimationFrame,
 * with no transition and no React state per move (it starts on the open tab, so
 * the first CATCH_UP_MS close that distance instead of jumping it). The nearest tab is computed
 * from the bubble's centre, and that one answer lights the icon and fires the
 * Light haptic tick, so neither can disagree with where the bubble is. Nothing
 * navigates until release; releasing settles the bubble on that tab, shows its
 * gradient again, and opens it exactly as a tap on it would. Cancel (pointercancel, the bar hiding, the app backgrounding)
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
 *   - A pushed page holds the tab that was lit when it opened (see
 *     litIdxRef): opening and closing pages never hides, fades or resets the
 *     bubble. Only tab roots (and a cold start) choose the lit tab.
 *   - The bubble travels on MOTION.navPill with the shared `move` curve.
 *     Reduced-motion users get no lift and no glide: it jumps.
 *   - The icon under the bubble carries `data-hot`, set from here (not React
 *     props) so it moves in the same frame as the bubble.
 *   - A press answers on touch-down: `data-press` on the tab under the finger
 *     (the icon eases in), taken off on release, cancel or once it scrubs.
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
  // Only a cold deep link into one of these leaves every tab dark: a push from
  // a tab keeps that tab lit (litIdxRef).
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
/** Held this long without moving, a press becomes a scrub too. Longer than an
 *  unhurried tap, which can take 200 ms and has to stay a tap. */
const SCRUB_HOLD_MS = 280
/** The lens catching up with the finger when a scrub starts away from it. */
const CATCH_UP_MS = 180
/** The lifted bubble: one uniform scale, eased down at the ends so it never
 *  leaves the bar. */
const LIFT = 1.05
/** Swallow the click a finger lift produces after a scrub / vertical swipe. */
const CLICK_GUARD_MS = 500
/** Settling onto a tab after a release or cancel (following has no glide). */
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
  // True from the moment a press becomes a scrub until it ends. Set once per
  // gesture, never per move: it swaps the bubble to its lens look and the
  // icons to their sliding ink.
  const [scrubbing, setScrubbing] = useState(false)
  const navRef = useRef(null)
  const bubbleRef = useRef(null)
  const linkRefs = useRef([])
  // Measured tab slots, relative to the bar's padding box.
  const geoRef = useRef({ slots: [], top: 0, w: 0, h: 0, navH: 0, navW: 0 })
  const gestureRef = useRef(null)
  const clickGuardRef = useRef(0)
  const restIdxRef = useRef(-1)
  // The pending "open this tab" frame (see goToTab).
  const navFrameRef = useRef(0)
  // Where the bubble was last sent, so a settle is not restarted at a new speed.
  const bubbleKeyRef = useRef('')

  rememberTabOrigin(location.pathname)

  const onTabRoot = TAB_ROOT_ORIGIN[location.pathname]
  const visuallyHidden = dragReorderActive || scrollHidden
  // Which tab is lit. A tab root lights its own tab. A pushed page (a game, a
  // list, a thread) holds whatever was lit when it was opened, so a push or a
  // pop between two screens that both show the bar never touches the bar or
  // its bubble. Only a cold start straight into a pushed page falls back to
  // the page's own claim (isActive), or stays dark if no tab claims it.
  const naturalIdx = FIVE_ITEMS.findIndex((item) => item.isActive(location.pathname))
  const litIdxRef = useRef(naturalIdx)
  const activeIdx = !onTabRoot && litIdxRef.current >= 0 ? litIdxRef.current : naturalIdx
  litIdxRef.current = activeIdx
  const activeId = activeIdx >= 0 ? FIVE_ITEMS[activeIdx].id : null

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

  /** Scale for a lifted bubble at left edge `x`: LIFT, or less where the bar
   *  has no room to grow into (never outside the bar's padding box). */
  const liftAt = useCallback((x) => {
    const { w, h, top, navW, navH } = geoRef.current
    if (!w || !h) return 1
    const roomX = Math.min(x, navW - (x + w))
    const roomY = Math.min(top, navH - (top + h))
    const fitX = 1 + (2 * Math.max(0, roomX)) / w
    const fitY = 1 + (2 * Math.max(0, roomY)) / h
    return Math.max(1, Math.min(LIFT, fitX, fitY))
  }, [])

  /** The only thing that moves the bubble: transform. */
  const placeBubble = useCallback(
    (x, { ms = 0, lift = false } = {}) => {
      const el = bubbleRef.current
      if (!el) return
      const calm = latestRef.current.reduced
      const dur = calm ? 0 : ms
      const scale = lift && !calm ? liftAt(x) : 1
      const key = `${x}|${geoRef.current.top}|${scale}`
      // Already there (or already on its way): leave the running glide alone, so
      // a release that settles in SCRUB_MS is not re-timed by the route change.
      if (key === bubbleKeyRef.current && !calm) return
      bubbleKeyRef.current = key
      el.style.transition = dur > 0 ? `transform ${dur}ms ${EASE_CSS.move}` : 'none'
      el.style.transform = `translate3d(${x}px, ${geoRef.current.top}px, 0) scale(${scale})`
    },
    [liftAt]
  )

  /** Light the icon of tab `idx` (-1: none). Written to the DOM directly so it
   *  lands in the same frame as the bubble; React renders the same attribute
   *  for the open tab, and every gesture ends by calling paintIdentity. */
  const paintHot = useCallback((idx) => {
    linkRefs.current.forEach((el, i) => {
      if (!el) return
      if (i === idx) el.setAttribute('data-hot', 'true')
      else el.removeAttribute('data-hot')
    })
  }, [])

  /** What the bubble and the lit icon show for tab `idx` at rest: that tab's
   *  gradient and ink, or nothing when no tab is open. */
  const paintIdentity = useCallback(
    (idx) => {
      const bubble = bubbleRef.current
      if (bubble) {
        if (idx >= 0) bubble.setAttribute('data-tab', FIVE_ITEMS[idx].id)
        else bubble.removeAttribute('data-tab')
        bubble.setAttribute('data-shown', idx >= 0 ? 'true' : 'false')
      }
      paintHot(idx)
    },
    [paintHot]
  )

  /** A tap on tab `idx`: light it and send the bubble there now, ahead of the
   *  navigation (see goToTab). The route change that follows finds the bubble
   *  already on its way and leaves the glide alone. */
  const leadBubbleTo = useCallback(
    (idx) => {
      const slot = geoRef.current.slots[idx]
      if (!slot) return
      paintIdentity(idx)
      placeBubble(slot.x, { ms: restIdxRef.current >= 0 ? MOTION.navPill : 0 })
    },
    [paintIdentity, placeBubble]
  )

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
    const measured = measure()
    if (!gestureRef.current?.on) paintIdentity(activeIdx)
    if (!measured) {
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
  }, [activeIdx, measure, paintIdentity, placeAtRest])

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
    if (g.raf) cancelAnimationFrame(g.raf)
    g.raf = 0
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

  /** The icon under the finger eases in while it is down (-1: let go). */
  const paintPress = useCallback((idx) => {
    linkRefs.current.forEach((el, i) => {
      if (!el) return
      if (i === idx) el.setAttribute('data-press', 'true')
      else el.removeAttribute('data-press')
    })
  }, [])

  /** Remove the gesture's window listeners and forget it. */
  const endGesture = useCallback(
    (g) => {
      clearTimeout(g.timer)
      teardownScrub(g)
      paintPress(-1)
      g.unlisten?.()
      if (gestureRef.current === g) gestureRef.current = null
    },
    [paintPress, teardownScrub]
  )

  const drawScrubRef = useRef(null)
  /** Draw one frame of the scrub from the pointer's latest x: the bubble's left
   *  edge follows it 1:1, clamped to the first and last slot. The nearest tab
   *  comes from that place, and it alone lights the icon and ticks. While the
   *  lens is still catching up it is drawn short of the finger, frame by frame. */
  const drawScrub = useCallback(
    (g) => {
      g.raf = 0
      if (!g.on || g.dead) return
      const { slots, w } = geoRef.current
      if (!slots.length) return
      const first = slots[0].x
      const last = slots[slots.length - 1].x
      let x = Math.max(first, Math.min(last, localX(g.lastX) - w / 2))
      const idx = nearestIdx(x + w / 2)
      // Reduce Motion: no lift or glide, the bubble sits on the tab it is over.
      if (latestRef.current.reduced) x = slots[idx].x
      else if (g.catchFrom != null) {
        const t = Math.min(1, (performance.now() - g.catchT0) / CATCH_UP_MS)
        const left = (1 - t) ** 3
        if (t < 1) {
          x += (g.catchFrom - x) * left
          g.raf = requestAnimationFrame(() => drawScrubRef.current(g))
        } else {
          g.catchFrom = null
        }
      }
      placeBubble(x, { lift: true })
      paintHot(idx)
      if (idx !== g.idx) {
        g.idx = idx
        g.ticked = true
        hapticImpact('Light')
      }
    },
    [localX, nearestIdx, paintHot, placeBubble]
  )

  drawScrubRef.current = drawScrub

  /** A pointer move: draw on the next frame (once, however many moves land). */
  const scrubTo = useCallback(
    (g) => {
      if (!g.raf) g.raf = requestAnimationFrame(() => drawScrub(g))
    },
    [drawScrub]
  )

  /** Draw now, dropping any frame still queued (scrub start, release). */
  const flushScrub = useCallback(
    (g) => {
      if (g.raf) cancelAnimationFrame(g.raf)
      drawScrub(g)
    },
    [drawScrub]
  )

  /** Back to the open tab; nothing navigates. */
  const cancelScrub = useCallback(
    (g, { fingerDown }) => {
      if (!g || g.dead) return
      const L = latestRef.current
      clearTimeout(g.timer)
      const wasOn = g.on
      g.on = false
      g.dead = true
      teardownScrub(g)
      paintPress(-1)
      setScrubbing(false)
      if (wasOn) {
        paintIdentity(L.activeIdx)
        placeAtRest(SCRUB_MS)
      }
      // The finger is still down: its lift must not click a tab.
      if (fingerDown) clickGuardRef.current = Infinity
      else endGesture(g)
    },
    [endGesture, paintIdentity, paintPress, placeAtRest, teardownScrub]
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
      paintPress(-1)
      // The lens sets out from wherever the bubble is now.
      const bubble = bubbleRef.current
      if (bubble?.getAttribute('data-shown') === 'true' && !L.reduced) {
        g.catchFrom = new DOMMatrixReadOnly(getComputedStyle(bubble).transform).m41
        g.catchT0 = performance.now()
      }
      // With no open tab the bubble is hidden: show it for the lens.
      bubbleRef.current?.setAttribute('data-shown', 'true')
      setScrubbing(true)
      // Anything that hides the bar, or leaves the app, ends the scrub.
      g.observer = new MutationObserver(() => {
        if (barBlockedByBody()) cancelActive()
      })
      g.observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
      // First frame now, so the lens and the lit icon appear together.
      drawScrub(g)
    },
    [cancelActive, cancelScrub, drawScrub, paintPress]
  )

  /** Open a tab through the router, as a <Link> click does: a push, or a
   *  replace when the tab's path is exactly where we already are. */
  //
  // BUBBLE FIRST, THEN THE SCREEN. Opening a tab is the heaviest thing the
  // app does on the main thread. Started in the same frame, the bubble's
  // glide was swallowed by that work and it jumped. So every path here moves
  // the bubble first and opens the tab two frames later: by then the glide
  // is running on the compositor and stays smooth while the screen prepares.
  const goToTab = useCallback((item) => {
    cancelAnimationFrame(navFrameRef.current)
    const open = () => {
      navFrameRef.current = 0
      const { location: here, navigate: go } = latestRef.current
      go(item.to, { replace: `${here.pathname}${here.search}${here.hash}` === item.to })
    }
    navFrameRef.current = requestAnimationFrame(() => {
      navFrameRef.current = requestAnimationFrame(open)
    })
  }, [])

  useEffect(() => () => cancelAnimationFrame(navFrameRef.current), [])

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
      // Settle on the target and show its gradient before the lens lets go, so
      // the fill that fades in is already the right colour.
      const settleOn = () => {
        paintIdentity(g.idx)
        placeBubble(slot.x, { ms: SCRUB_MS })
      }
      const settleAtRest = () => {
        paintIdentity(L.activeIdx)
        placeAtRest(SCRUB_MS)
      }
      setScrubbing(false)
      if (!g.slid) {
        // Held without moving: exactly a tap on that tab.
        if (slot && L.onTabRoot !== item.id) settleOn()
        else settleAtRest()
        tapTab(item)
      } else if (L.onTabRoot === item.id) {
        // Let go on the tab that is already open: nothing happens.
        settleAtRest()
      } else {
        // Open the tab under the bubble, once, as a Link would. The tick that
        // fired on arrival was this action's haptic; only a slide that never
        // ticked still owes one.
        if (slot) settleOn()
        if (!g.ticked) hapticImpact('Light')
        goToTab(item)
      }
    },
    [goToTab, paintIdentity, placeAtRest, placeBubble, tapTab]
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
        raf: 0,
        unlisten: null,
        catchFrom: null,
        catchT0: 0,
      }
      g.idx = g.startIdx
      paintPress(g.startIdx)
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
            paintPress(-1)
            clearTimeout(g.timer)
          }
          return
        }
        scrubTo(g)
        if (g.idx !== g.startIdx) g.slid = true
      }
      const onUp = (ev) => {
        if (ev.pointerId !== g.pointerId) return
        const wasOn = g.on && !g.dead
        const swallow = g.on || g.dead || g.abandoned
        // Draw the last move, so the release settles from where the bubble is.
        if (wasOn) flushScrub(g)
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
    [
      beginScrub,
      cancelScrub,
      endGesture,
      flushScrub,
      localX,
      nearestIdx,
      paintPress,
      releaseScrub,
      scrubTo,
      teardownScrub,
    ]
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
        scrubbing ? ' bottom-nav--scrub' : ''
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
        data-tab={activeId || undefined}
        data-shown={activeId ? 'true' : 'false'}
        aria-hidden="true"
      >
        {FIVE_ITEMS.map(({ id }) => (
          <span key={id} className="bottom-nav-bubble__fill" data-fill={id} />
        ))}
        <span className="bottom-nav-bubble__lens" />
      </span>
      {FIVE_ITEMS.map(({ id, to, label, Icon }, index) => {
        const active = index === activeIdx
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
            data-hot={active ? 'true' : undefined}
            className={`bottom-nav-item${active ? ' active' : ''}`}
            onClick={(e) => {
              // The open tab's root is already on screen: scroll to top, no
              // navigation, no haptic (re-tapping the selection is silent).
              if (onTabRoot === id) {
                e.preventDefault()
                window.dispatchEvent(new CustomEvent(TAB_RESELECT_EVENT))
                return
              }
              hapticImpact('Light')
              // A plain tap: bubble first, then the screen. A modified click
              // (new tab on the web build) is left to the browser.
              if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
              e.preventDefault()
              leadBubbleTo(index)
              goToTab(FIVE_ITEMS[index])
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
    </>
  )
}

export default BottomNav
