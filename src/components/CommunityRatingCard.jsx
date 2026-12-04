import React from 'react'
import { HALF_STAR_BUCKETS } from '../utils/ratingBuckets'
import StarRatingDisplay from './StarRatingDisplay'
import './CommunityRatingCard.css'

const ROWS = [...HALF_STAR_BUCKETS].reverse()

// Full (never half-filled) star glyph used only as the histogram row label.
function FullStar() {
  return (
    <svg className="crc-row-star" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 2L15.09 8.26L22 9.27L17 14.14L18.18 21.02L12 17.77L5.82 21.02L7 14.14L2 9.27L8.91 8.26L12 2Z" />
    </svg>
  )
}

/**
 * Community rating block for the Ratings popup: the average big, five stars
 * filled to it, the rating count, then one bar per half-star bucket
 * (5 down to 0.5) with its count.
 *
 * Bucket counts come from reviewService.getRatingDistributionForGame
 * (HALF_STAR_BUCKETS, unchanged). Bar length is each bucket's share of the
 * tallest bucket, so the shape of the old chart is the same, only scaled to
 * fill the track.
 *
 * Renders nothing when `totalCount` is 0, `average` is null, or `counts` is
 * null (a failed query) — the caller shows its own empty state.
 *
 * @param {{
 *   average: number|null,
 *   totalCount: number,
 *   counts: Record<number, number>|null,
 * }} props
 */
export default function CommunityRatingCard({ average, totalCount, counts }) {
  if (!totalCount || average == null || !counts) return null

  const countLabel = totalCount === 1 ? '1 rating' : `${totalCount.toLocaleString()} ratings`
  const tallest = Math.max(1, ...ROWS.map((star) => counts[star] || 0))

  return (
    <div className="crc-card">
      <div className="crc-top">
        <span className="crc-avg-number">{average.toFixed(1)}</span>
        <div className="crc-top__side">
          <StarRatingDisplay rating={average} size="sm" />
          <span className="crc-avg-count">{countLabel}</span>
        </div>
      </div>

      <div
        className="crc-histogram"
        role="img"
        aria-label={`Rating distribution: average ${average.toFixed(1)} out of 5 from ${countLabel}`}
      >
        {ROWS.map((star, i) => {
          const count = counts[star] || 0
          const pct = (count / tallest) * 100
          return (
            <div className="crc-row" key={star}>
              <span className="crc-row-label">
                <FullStar />
                {star}
              </span>
              <span className="crc-row-track">
                {count > 0 && (
                  <span
                    className="crc-row-fill"
                    style={{ width: `${pct}%`, '--crc-i': i }}
                  />
                )}
              </span>
              <span className="crc-row-count">{count.toLocaleString()}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}
