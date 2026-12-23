import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import SharedCover from './SharedCover'
import { getBestImageUrl } from '../services/imageUtils'
import { COVER_FALLBACK } from '../utils/coverFallback'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { markScrollJump } from '../hooks/useNavHideOnScroll'
import './ClearModeOverlay.css'

const HINT_KEY = 'cp:clearModeHintSeen'
const FADE_MS = 200
// Covers travelling between where the page has them and where clear mode
// has them. Matches .clear-overlay__grid--glide.
const GLIDE_MS = 280
const HINT_VISIBLE_MS = 2000
const HINT_FADE_MS = 300

function hasSeenHint() {
  try {
    return localStorage.getItem(HINT_KEY) === '1'
  } catch {
    return false
  }
}

function markHintSeen() {
  try {
    localStorage.setItem(HINT_KEY, '1')
  } catch {
    // best-effort
  }
}

/** The page's own cover cells, in the same order as `games`. Empty in list view. */
function pageCells() {
  return document.querySelectorAll('.list-detail-page .game-grid > *')
}

/** Index of the first cell that is at least partly on screen. */
function firstOnScreen(cells) {
  for (let i = 0; i < cells.length; i += 1) {
    if (cells[i].getBoundingClientRect().bottom > 1) return i
  }
  return cells.length ? 0 : -1
}

function scrollOffsetForListGrid() {
  const scrollEl = document.querySelector('.main-content')
  if (!scrollEl) return 0
  const grid =
    document.querySelector('.list-detail-page .game-grid') ||
    document.querySelector('.list-detail-page .list-body')
  if (!grid) return Math.max(0, scrollEl.scrollTop)
  const scrollRect = scrollEl.getBoundingClientRect()
  const gridRect = grid.getBoundingClientRect()
  const offset = scrollEl.scrollTop + (gridRect.top - scrollRect.top)
  return Math.max(0, offset)
}

function ClearModePoster({ game }) {
  const imageUrl = getBestImageUrl(game, 800) || game.image
  return (
    <div className="clear-overlay__item">
      <div className="clear-overlay__cover">
        <SharedCover gameId={game.id} imageSrc={imageUrl}>
          <img
            src={imageUrl}
            alt={game.title}
            loading="lazy"
            draggable={false}
            onError={(e) => {
              if (e.target.src !== game.image && game.image) {
                e.target.src = game.image
              } else {
                e.target.src = COVER_FALLBACK
              }
            }}
          />
        </SharedCover>
      </div>
      <p className="clear-overlay__title">{game.title}</p>
    </div>
  )
}

function stopToPage(e) {
  e.stopPropagation()
}

export default function ClearModeOverlay({ games, onClose }) {
  const rootRef = useRef(null)
  const gridRef = useRef(null)
  // Where this view's own scroll started, to tell "looked" from "scrolled".
  const entryScrollRef = useRef(null)
  const closingRef = useRef(false)
  const { reduced: reducedMotion } = useMotionPreference()
  const [phase, setPhase] = useState(reducedMotion ? 'visible' : 'enter')
  const [showHint, setShowHint] = useState(false)
  const [hintFading, setHintFading] = useState(false)

  // Open exactly over the page: the cover the page has at the top of the
  // screen is drawn at the same spot here, so the header clears away and the
  // covers do not move. What scrolling cannot line up (the page is at its
  // top, under a header this view does not have) is made up with a shift on
  // the grid, which then glides to rest.
  useLayoutEffect(() => {
    const el = rootRef.current
    const grid = gridRef.current
    let shift = 0
    if (el) {
      const cells = pageCells()
      const own = el.querySelectorAll('.clear-overlay__item')
      const idx = firstOnScreen(cells)
      if (idx >= 0 && own[idx]) {
        el.scrollTop = 0
        const pageTop = cells[idx].getBoundingClientRect().top
        const ownTop = own[idx].getBoundingClientRect().top
        const max = Math.max(0, el.scrollHeight - el.clientHeight)
        const scroll = Math.min(max, Math.max(0, ownTop - pageTop))
        el.scrollTop = scroll
        shift = pageTop - (ownTop - scroll)
        entryScrollRef.current = el.scrollTop
      } else {
        el.scrollTop = scrollOffsetForListGrid()
      }
    }
    if (reducedMotion) return undefined
    if (grid && Math.abs(shift) > 0.5) {
      grid.classList.remove('clear-overlay__grid--glide')
      grid.style.transform = `translate3d(0, ${shift}px, 0)`
    }
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => {
        setPhase('visible')
        if (grid) {
          grid.classList.add('clear-overlay__grid--glide')
          grid.style.transform = 'translate3d(0, 0, 0)'
        }
      })
    })
    return () => cancelAnimationFrame(id)
  }, [reducedMotion])

  useEffect(() => {
    if (hasSeenHint()) return undefined
    markHintSeen()
    setShowHint(true)
    const fadeTimer = setTimeout(() => setHintFading(true), HINT_VISIBLE_MS)
    const hideTimer = setTimeout(
      () => setShowHint(false),
      HINT_VISIBLE_MS + HINT_FADE_MS
    )
    return () => {
      clearTimeout(fadeTimer)
      clearTimeout(hideTimer)
    }
  }, [])

  const requestClose = useCallback(() => {
    if (closingRef.current) return
    closingRef.current = true
    if (reducedMotion) {
      onClose()
      return
    }
    // Leave the same way: put the page where this view is, glide the covers
    // onto the page's own covers for whatever scrolling could not reach,
    // then fade. The page moves under an opaque view, so nothing shows.
    const el = rootRef.current
    const grid = gridRef.current
    let shift = 0
    if (el) {
      const own = el.querySelectorAll('.clear-overlay__item')
      const cells = pageCells()
      const idx = firstOnScreen(own)
      const scroller = document.querySelector('.main-content')
      if (idx >= 0 && cells[idx] && scroller) {
        const ownTop = own[idx].getBoundingClientRect().top
        const before = cells[idx].getBoundingClientRect().top
        // Never scrolled in here: the page stays exactly where it was left
        // and the covers glide back to it. Otherwise the page follows.
        const untouched =
          entryScrollRef.current != null && Math.abs(el.scrollTop - entryScrollRef.current) < 2
        if (!untouched) {
          scroller.scrollTop += before - ownTop
          markScrollJump(scroller.scrollTop)
        }
        shift = cells[idx].getBoundingClientRect().top - ownTop
      }
    }
    const glide = grid && Math.abs(shift) > 0.5
    if (glide) {
      grid.classList.add('clear-overlay__grid--glide')
      grid.style.transform = `translate3d(0, ${shift}px, 0)`
    }
    const wait = glide ? GLIDE_MS - FADE_MS + 60 : 0
    window.setTimeout(() => setPhase('exit'), wait)
    window.setTimeout(() => {
      onClose()
    }, wait + FADE_MS)
  }, [onClose, reducedMotion])

  const handleRootClick = useCallback(
    (e) => {
      e.stopPropagation()
      requestClose()
    },
    [requestClose]
  )

  return createPortal(
    <div
      ref={rootRef}
      className={`clear-overlay clear-overlay--${phase}`}
      role="dialog"
      aria-modal="true"
      aria-label="Clear mode"
      onClick={handleRootClick}
      onPointerDown={stopToPage}
      onPointerUp={stopToPage}
      onTouchStart={stopToPage}
      onTouchEnd={stopToPage}
    >
      <div className="clear-overlay__status-fade" aria-hidden="true" />
      <div className="clear-overlay__grid" ref={gridRef}>
        {games.map((game) => (
          <ClearModePoster key={game.id} game={game} />
        ))}
      </div>
      {showHint && (
        <p
          className={`clear-overlay__hint text-caption${hintFading ? ' clear-overlay__hint--fade' : ''}`}
          aria-hidden="true"
        >
          Tap anywhere to exit
        </p>
      )}
    </div>,
    document.body
  )
}
