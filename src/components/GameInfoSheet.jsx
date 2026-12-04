import React, { useRef } from 'react'
import CenteredModal from './CenteredModal'
import { getSizedImageUrl } from '../services/imageUtils'
import { COVER_FALLBACK } from '../utils/coverFallback'
import './GameInfoSheet.css'

// formatGameDetails (igdb.js) fills a missing IGDB summary with this string.
const NO_SUMMARY = 'No description available.'

// IGDB stores a year-only or quarter-only release as the last day of that
// period, so an unreleased game dated to one of these days only has a year.
function isPeriodEnd(date) {
  const m = date.getUTCMonth()
  const d = date.getUTCDate()
  return (m === 2 && d === 31) || (m === 5 && d === 30) || (m === 8 && d === 30) || (m === 11 && d === 31)
}

function releasedText(game) {
  const raw = game.releaseDate
  const date = raw instanceof Date ? raw : raw ? new Date(raw) : null
  if (date && !Number.isNaN(date.getTime())) {
    if (date.getTime() > Date.now() && isPeriodEnd(date)) return String(date.getUTCFullYear())
    // first_release_date is midnight UTC; a local zone would show the day before.
    return date.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    })
  }
  return game.year ? String(game.year) : null
}

/**
 * Game info — About (the full summary) and Details in one centered popup.
 * Every row renders only when IGDB has data for it.
 *
 * onOpenGenre(i) runs after the popup has finished closing, so the genre
 * page never mounts under a popup that is still fading.
 */
export default function GameInfoSheet({ isOpen, onClose, game, onOpenGenre }) {
  const pendingGenre = useRef(null)

  if (!game) return null

  const summary = (game.description || '').trim()
  const hasSummary = !!summary && summary !== NO_SUMMARY
  const genres = game.genres || []
  const developers = game.developers || []
  const publishers = game.publishers || []
  const platforms = game.platforms || []
  const gameModes = game.gameModes || []
  const perspectives = game.playerPerspectives || []

  // Same dedupe the page used: a theme that repeats a genre name is dropped.
  const seen = new Set(genres.map((g) => g.toLowerCase()))
  const themes = (game.themes || []).filter((t) => {
    const k = t.toLowerCase()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })

  const released = releasedText(game)
  const subtitle = [game.year, developers[0]].filter(Boolean).join(' \u00b7 ')

  const openGenre = (i) => {
    pendingGenre.current = i
    onClose()
  }

  const handleExited = () => {
    const i = pendingGenre.current
    pendingGenre.current = null
    if (i != null) onOpenGenre?.(i)
  }

  const rows = [
    developers.length > 0 && ['Developer', developers.join(', ')],
    publishers.length > 0 && ['Publisher', publishers.join(', ')],
    released && ['Released', released],
    platforms.length > 0 && ['Platforms', platforms.join(' \u00b7 ')],
    genres.length > 0 && [
      'Genres',
      <span className="gis-chips">
        {genres.map((genre, i) => (
          <button
            key={`g-${genre}`}
            type="button"
            className="gis-chip-btn"
            onClick={() => openGenre(i)}
          >
            <span className="gis-chip">{genre}</span>
          </button>
        ))}
      </span>,
    ],
    themes.length > 0 && [
      'Themes',
      <span className="gis-chips">
        {themes.map((theme) => (
          <span key={`t-${theme}`} className="gis-chip">{theme}</span>
        ))}
      </span>,
    ],
    gameModes.length > 0 && ['Modes', gameModes.join(' \u00b7 ')],
    perspectives.length > 0 && ['Perspective', perspectives.join(' \u00b7 ')],
  ].filter(Boolean)

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={onClose}
      onExited={handleExited}
      ariaLabel="Game info"
      maxWidth={400}
      className="gis-card"
    >
      <header className="gis-top">
        <span aria-hidden="true" />
        <h2 className="gis-top__title text-title">Game info</h2>
        <button type="button" className="gis-top__done" onClick={onClose}>
          Done
        </button>
      </header>

      <div className="cm-scroll gis-body">
        <div className="gis-game">
          <img
            className="gis-game__cover"
            src={getSizedImageUrl(game.image, 96) || game.image || COVER_FALLBACK}
            alt=""
            width={44}
            height={60}
            decoding="async"
            onError={(e) => { e.target.src = COVER_FALLBACK }}
          />
          <div className="gis-game__text">
            {game.title ? <p className="gis-game__title">{game.title}</p> : null}
            {subtitle ? <p className="gis-game__sub">{subtitle}</p> : null}
          </div>
        </div>

        {hasSummary && (
          <section className="gis-section">
            <p className="gis-label text-label">About</p>
            <p className="gis-about">{summary}</p>
          </section>
        )}

        {rows.length > 0 && (
          <section className="gis-section">
            <p className="gis-label text-label">Details</p>
            <div className="gis-rows">
              {rows.map(([key, val]) => (
                <div className="gis-row" key={key}>
                  <span className="gis-row__key">{key}</span>
                  <span className="gis-row__val">{val}</span>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </CenteredModal>
  )
}
