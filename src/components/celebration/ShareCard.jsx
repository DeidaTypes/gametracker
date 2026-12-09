import { forwardRef } from 'react'
import ShareCardFrame from '../ShareCardFrame'
import './ShareCard.css'

/**
 * Finished-game picture. Rendered on the shared 1080×1350 frame so
 * html-to-image can rasterise it in the sharer's theme.
 *
 * Props:
 *   game         { title, image }
 *   displayName  string
 *   rating       number  0–5 (the player's own rating; 0 = not rated)
 *   shortUrl     string  protocol stripped. Hidden when empty.
 *   themeId      string  defaults to the theme on screen
 */
const STAR_PATH = 'M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z'

const ShareCard = forwardRef(function ShareCard(
  { game, displayName, rating, shortUrl = '', themeId },
  ref,
) {
  const safeRating = Math.max(0, Math.min(5, Number(rating) || 0))
  const fillPct = (safeRating / 5) * 100
  const stars = (on) => [0, 1, 2, 3, 4].map((i) => (
    <svg
      key={i}
      width="32"
      height="32"
      viewBox="0 0 24 24"
      className={on ? 'share-card__star share-card__star--on' : 'share-card__star'}
      aria-hidden="true"
    >
      <path
        d={STAR_PATH}
        fill={on ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={on ? 1 : 1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ))

  return (
    <ShareCardFrame ref={ref} eyebrow="Completed" shortUrl={shortUrl} themeId={themeId}>
      <div className="share-card">
        <div className="share-card__cover-wrap">
          {game?.image ? (
            <img
              src={game.image}
              alt=""
              crossOrigin="anonymous"
              className="share-card__cover"
            />
          ) : (
            <div className="share-card__cover share-card__cover--fallback" />
          )}
        </div>

        <h1 className="share-card__title">{game?.title || 'Untitled'}</h1>
        <p className="share-card__byline">
          Completed by {displayName || 'a player'}
        </p>

        {safeRating > 0 && (
          <div className="share-card__rating">
            <span className="share-card__rating-label">Rating</span>
            <div className="share-card__stars-wrap">
              <div className="share-card__stars-base">{stars(false)}</div>
              <div className="share-card__stars-fill" style={{ width: `${fillPct}%` }}>
                {stars(true)}
              </div>
            </div>
            <span className="share-card__rating-value">{safeRating} / 5</span>
          </div>
        )}
      </div>
    </ShareCardFrame>
  )
})

export default ShareCard
