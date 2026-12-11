import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { fetchSimilarGamesForRow } from '../services/igdb'
import { getSizedImageUrl } from '../services/imageUtils'
import { getSWR, peekSWR, subscribeSWR } from '../services/swrCache'
import { getGameNavStub } from '../utils/gameNavStub'
import ReservedSlot from './ReservedSlot'
import './SimilarGamesRow.css'

const COVER_W = 120
const COVER_H = 180 // 2:3 aspect
// Same window as the game page's IGDB cache (GameDetail GAME_TTL_MS).
const SIMILAR_TTL_MS = 5 * 60 * 1000

function similarCacheKey(gameId) {
  return gameId ? `similar:${gameId}` : null
}

function CoverSkeleton() {
  return (
    <div className="sgr-item" aria-hidden="true">
      <div
        className="sgr-cover-skeleton skeleton"
        style={{ width: COVER_W, height: COVER_H }}
      />
      <div className="sgr-title-skeleton skeleton" />
    </div>
  )
}

export default function SimilarGamesRow({
  gameId,
  genreIds = [],
  themeIds = [],
  similarGameIds = [],
  onSeeAll,
  fetchEnabled = true,
}) {
  const navigate = useNavigate()
  const cacheKey = similarCacheKey(gameId)
  const cached = cacheKey ? peekSWR(cacheKey) : undefined
  const [games, setGames] = useState(() => (Array.isArray(cached) ? cached : []))
  const [loading, setLoading] = useState(() => cached === undefined)

  useEffect(() => {
    if (!cacheKey) return undefined
    let cancelled = false
    const apply = (next) => {
      if (cancelled || !Array.isArray(next)) return
      setGames(next)
      setLoading(false)
    }
    const unsub = subscribeSWR(cacheKey, apply)
    if (!fetchEnabled) {
      return () => {
        cancelled = true
        unsub()
      }
    }
    // A warm row is already on screen. Don't flip back to skeletons —
    // that collapses the page for a frame and the scroll restore clamps.
    if (peekSWR(cacheKey) === undefined) setLoading(true)
    getSWR(
      cacheKey,
      () => fetchSimilarGamesForRow(gameId, genreIds, themeIds, similarGameIds),
      { ttlMs: SIMILAR_TTL_MS }
    )
      .then(apply)
      .catch(() => {
        if (cancelled) return
        if (peekSWR(cacheKey) === undefined) setGames([])
        setLoading(false)
      })
    return () => {
      cancelled = true
      unsub()
    }
  }, [fetchEnabled, cacheKey, gameId, genreIds, themeIds, similarGameIds])

  const hasGames = games.length > 0
  // A cached empty result is already known, so the row stays collapsed
  // on the first frame instead of reserving skeletons and then shrinking.
  const known = cacheKey != null && peekSWR(cacheKey) !== undefined
  const waiting = !hasGames && !known && (!fetchEnabled || loading)
  const empty = !hasGames && !waiting && (known || fetchEnabled)

  return (
    <ReservedSlot open={!empty}>
      <div className="gd-divider" />
      <div className="gd-section">
        <div className="gd-section-header-row">
          <p className="gd-section-label">More Like This</p>
          {onSeeAll && (
            <button
              type="button"
              className="gd-see-all-link"
              onClick={onSeeAll}
              aria-label="See all similar games"
            >
              See all
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          )}
        </div>
        <div className="sgr-scroll" role="list" aria-label="More like this">
          {hasGames
            ? games.map((game) => (
                <div key={game.id} className="sgr-item" role="listitem">
                  <button
                    className="sgr-cover-btn"
                    onClick={() => navigate(`/game/${game.id}`, { state: getGameNavStub(game) })}
                    aria-label={game.title}
                  >
                    <img
                      src={getSizedImageUrl(game.image, COVER_W) || game.image}
                      alt={game.title}
                      className="sgr-cover-img"
                      width={COVER_W}
                      height={COVER_H}
                      loading="lazy"
                      decoding="async"
                    />
                  </button>
                  <p className="sgr-title">{game.title}</p>
                  {/* Only rendered when the backing data actually carries a
                      per-item match score. fetchSimilarGamesForRow resolves
                      IGDB's own `similar_games` relation first (falling back
                      to a genre/theme query only when similar_games is
                      sparse/empty) — neither path computes a match score
                      today, so this is a no-op until a real source exists.
                      Never fabricate a percentage here. */}
                  {typeof game.matchPercent === 'number' && (
                    <p className="sgr-match">{Math.round(game.matchPercent)}% match</p>
                  )}
                </div>
              ))
            : (waiting || empty) && Array.from({ length: 8 }).map((_, i) => (
                <CoverSkeleton key={i} />
              ))
          }
        </div>
      </div>
    </ReservedSlot>
  )
}
