import React from 'react'
import './SharedCover.css'
import { noteCover } from '../services/gameWarm'

// Module-level cache of the most recently rendered cover image URL per
// gameId. Updated on every SharedCover render so that GameDetail can paint
// the cover the person just tapped before the full-size one has loaded.
const coverCache = new Map()

export function getRecentCoverImage(gameId) {
  if (gameId == null) return null
  return coverCache.get(String(gameId)) || null
}

/**
 * The frame every game cover in the app sits in.
 *
 * It used to be a Motion element with a `layoutId`, for a cover-to-hero
 * flight that was switched off long ago (each page is its own LayoutGroup).
 * The id still cost: Motion measured every cover on every navigation and
 * layout change, on the tap that opens a page. It is a plain element now.
 *
 * Props:
 *   - gameId    IGDB game id.
 *   - imageSrc  the cover's URL, remembered for the game page.
 *   - children  the cover itself (typically an <img>).
 */
export default function SharedCover({ gameId, imageSrc, children }) {
  if (gameId != null && imageSrc) {
    // Direct write during render is safe — this is a module-level cache,
    // not React state, and the value is idempotent per (gameId, imageSrc).
    coverCache.set(String(gameId), imageSrc)
  }
  // A cover on screen is a game that may be opened next: its page is read
  // ahead (a timer and a Set, nothing drawn).
  if (gameId != null) noteCover(gameId)

  return <div className="shared-cover-frame">{children}</div>
}
