import { getKeyboardInset } from '../services/keyboardInset'

/**
 * Move `.main-content` the minimum amount so `el` sits in the open band
 * between the top of that scroller and the top of the visible composer.
 *
 * `nearest` (the only align):
 * - fully inside that band → no write
 * - bottom is past the composer's top → scroll down so the bottom sits
 *   `gap` px above it
 * - top is above the scroller → scroll up just enough to show the top
 *
 * A bottom that the keyboard or the bar is covering never scrolls upward.
 * One write, clamped to the scroll range. Smooth when motion is allowed;
 * instant under Reduce Motion (OS or the in-app toggle).
 *
 * @param {Element|null|undefined} el
 * @param {{ align?: 'nearest', gap?: number }} [options]
 */
export function scrollAboveComposer(el, { align = 'nearest', gap = 12 } = {}) {
  if (!el || align !== 'nearest' || typeof document === 'undefined') return

  const scroller = document.querySelector('.main-content')
  if (!scroller || !scroller.contains(el)) return

  const scrollerTop = scroller.getBoundingClientRect().top
  const rect = el.getBoundingClientRect()
  const edge = composerTopEdge()

  const aboveScroller = rect.top < scrollerTop
  const belowBar = rect.bottom > edge
  if (!aboveScroller && !belowBar) return

  // Covered by the bar: scroll down only. Never a negative delta here —
  // that is the jump back to the top of the page.
  let delta = 0
  if (belowBar) {
    delta = rect.bottom - (edge - gap)
    if (delta < 0) delta = 0
  } else {
    delta = rect.top - scrollerTop
  }

  if (!Number.isFinite(delta) || Math.abs(delta) < 1) return

  const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
  const next = Math.min(max, Math.max(0, scroller.scrollTop + delta))
  if (next === scroller.scrollTop) return

  scroller.scrollTo({
    top: next,
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })
}

/**
 * The top of the composer bar that is actually on screen, after the lift.
 * Several bars can be mounted (a dock plus a sheet); the highest visible
 * top is the edge content has to clear. With no bar, the top of the
 * keyboard — window height minus the inset.
 */
function composerTopEdge() {
  const bars = document.querySelectorAll('.kb-composer-bar')
  let top = null
  for (const bar of bars) {
    const style = window.getComputedStyle(bar)
    if (style.display === 'none' || style.visibility === 'hidden') continue
    const rect = bar.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue
    if (top == null || rect.top < top) top = rect.top
  }
  if (top != null) return top
  return window.innerHeight - getKeyboardInset()
}

function prefersReducedMotion() {
  if (document.body?.getAttribute('data-reduce-motion') === 'true') return true
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
