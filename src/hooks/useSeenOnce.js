import { useEffect, useRef, useState } from 'react'

/**
 * useSeenOnce — "this item has come into view", once per item id per app
 * session. It drives the Pulse feed's arrival motion (the card easing in, the
 * finish shine, the stars landing).
 *
 * One module-level Set of ids that have been seen. It outlives every
 * component, so none of these replay:
 *   - WindowedListItem unmounting and remounting a card as you scroll,
 *   - pull to refresh re-rendering the same items,
 *   - leaving Home and coming back.
 *
 * One shared IntersectionObserver for every card (threshold 0.25, root
 * `.main-content`, the app's one scroll container). Nothing runs per scroll
 * frame: the observer only calls back when a card crosses 25% visible.
 *
 * Returns `{ ref, arrive, shown }`; put `ref` on the element and the two
 * values on it as data attributes:
 *   arrive  'wait'  known to be off screen: held hidden, 12px low
 *           'rise'  just scrolled into view: eases in
 *           undefined
 *   shown   'pending' not in view yet (the stars wait hidden)
 *           'in'      in view: the shine and the stars play
 *           undefined already seen (or Reduce Motion): final look, nothing plays
 *
 * A card that is already on screen when it first mounts (the first
 * observer callback finds it 25% visible) never rises: the feed's own
 * Arrive crossfade covers it. It still gets `shown: 'in'`, so its finish
 * shine and stars play. Before that first callback nothing is hidden, so a
 * card on screen never flashes.
 *
 * `disabled` (Reduce Motion) skips the observer entirely: everything is
 * simply there.
 */

const THRESHOLD = 0.25
const ROOT_SELECTOR = '.main-content'

const seenIds = new Set()

/* ------------------------------------------------------------------ */
/* The shared observer                                                */
/* ------------------------------------------------------------------ */

const watchers = new Map() // element -> (visible: boolean) => void
let observer = null
let observerRoot = null

function isVisibleEnough(entry) {
  return entry.intersectionRatio >= THRESHOLD
}

function createObserver(root) {
  return new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const callback = watchers.get(entry.target)
        if (callback) callback(isVisibleEnough(entry))
      }
    },
    { root, threshold: THRESHOLD }
  )
}

function currentRoot() {
  return typeof document === 'undefined' ? null : document.querySelector(ROOT_SELECTOR)
}

/** The shared observer, rebuilt (and every watched element moved over) if `.main-content` was replaced. */
function getObserver() {
  const root = currentRoot()
  if (observer && observerRoot === root) return observer
  if (observer) observer.disconnect()
  observer = createObserver(root)
  observerRoot = root
  watchers.forEach((_callback, element) => observer.observe(element))
  return observer
}

function watch(element, callback) {
  watchers.set(element, callback)
  getObserver().observe(element)
  return () => {
    watchers.delete(element)
    if (observer) observer.unobserve(element)
  }
}

/* ------------------------------------------------------------------ */
/* The hook                                                           */
/* ------------------------------------------------------------------ */

const canObserve = () => typeof IntersectionObserver !== 'undefined'

const SEEN = 'seen'
const PENDING = 'pending'
const WAITING = 'waiting'
const INITIAL = 'initial'
const LIVE = 'live'

export function useSeenOnce(id, disabled = false) {
  const ref = useRef(null)
  const [state, setState] = useState(() => (id == null || seenIds.has(id) ? SEEN : PENDING))

  useEffect(() => {
    if (disabled || id == null) return undefined
    const element = ref.current
    if (!element) return undefined

    // Seen since this card was last mounted (another copy of it, or a
    // remount): settle on the final look.
    if (seenIds.has(id)) {
      setState(SEEN)
      return undefined
    }
    if (!canObserve()) {
      seenIds.add(id)
      setState(SEEN)
      return undefined
    }

    let first = true
    const stop = watch(element, (visible) => {
      if (visible) {
        seenIds.add(id)
        setState(first ? INITIAL : LIVE)
        stop()
      } else if (first) {
        setState(WAITING)
      }
      first = false
    })
    return stop
  }, [id, disabled])

  if (disabled) return { ref, arrive: undefined, shown: undefined }

  switch (state) {
    case PENDING:
      return { ref, arrive: undefined, shown: 'pending' }
    case WAITING:
      return { ref, arrive: 'wait', shown: 'pending' }
    case INITIAL:
      return { ref, arrive: undefined, shown: 'in' }
    case LIVE:
      return { ref, arrive: 'rise', shown: 'in' }
    default:
      return { ref, arrive: undefined, shown: undefined }
  }
}

export default useSeenOnce
