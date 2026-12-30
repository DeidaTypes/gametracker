import { useContext, useLayoutEffect } from 'react'
import { PageTransitionPhase } from '../components/PageTransition'

/**
 * Body class toggled while a comment composer owns the bottom of the
 * screen (Comments sub-screen, List Detail, Review Detail, and any future
 * comment surface). Unlike `useNavDim` (src/hooks/useNavDim.js), which
 * fades the floating pill nav to ~12% opacity for bottom sheets that share
 * its footprint, this REMOVES the nav's footprint from layout entirely —
 * `--bottom-nav-safe-area` and `.main-content` padding collapse to the
 * safe-area inset — so the composer can anchor flush against it instead of
 * floating above a nav pill that isn't there.
 *
 * Ref-counted (module-level, not per-hook-instance) for the same reason as
 * useNavDim: if two comment surfaces are ever mounted at once (unlikely,
 * but e.g. during a route transition), the class only comes off the body
 * once the last one unmounts/deactivates.
 *
 * Usage: `useHideNav(isCommentScreen)` — pass `true` unconditionally from
 * a screen that always has a composer (ReviewComments, ReviewDetail), or a
 * boolean expression from a screen where the composer only sometimes
 * renders (ListDetail — only for custom lists).
 *
 * THE PILL ITSELF is driven separately, by `body.nav-pill-away`. Layout
 * (`nav-hidden`) has to stay put for as long as the composer screen is
 * mounted, including its exit slide, or the composer would move mid-slide.
 * The pill is only away while a hiding screen is the CURRENT page. During a
 * page slide nobody sees it change: a copy travels with the page it belongs to
 * (motion/chromeTwin.js). Its own short transition shows only when a page
 * decides late, such as a list that turns out to be a custom one.
 */
let hideCount = 0

function pushNavHidden() {
  hideCount += 1
  document.body.classList.add('nav-hidden')
}

function popNavHidden() {
  hideCount = Math.max(0, hideCount - 1)
  if (hideCount === 0) document.body.classList.remove('nav-hidden')
}

const PILL_AWAY = 'nav-pill-away'

/** Hiding screens that are still the current page (not exiting). */
let awayCount = 0

/** True while the current page hides the tab bar. Readable before paint. */
export function isNavAway() {
  return awayCount > 0
}
let syncQueued = false

// Batched to a microtask: a push from one hiding screen to another drops
// the count to 0 and back to 1 inside one commit, which must not flicker.
function changePillAway(by) {
  awayCount = Math.max(0, awayCount + by)
  if (syncQueued) return
  syncQueued = true
  queueMicrotask(() => {
    syncQueued = false
    document.body.classList.toggle(PILL_AWAY, awayCount > 0)
  })
}

export function useHideNav(active = true) {
  const phaseCtx = useContext(PageTransitionPhase)
  const current = (phaseCtx?.phase ?? 'current') !== 'exiting'

  // Layout effect: body.nav-hidden must be set before the first paint, or the
  // screen paints once with the nav's safe-area reserved and then shifts.
  useLayoutEffect(() => {
    if (!active) return undefined
    pushNavHidden()
    return () => popNavHidden()
  }, [active])

  const away = active && current
  useLayoutEffect(() => {
    if (!away) return undefined
    changePillAway(1)
    return () => changePillAway(-1)
  }, [away])
}
