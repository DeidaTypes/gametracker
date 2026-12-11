import React, { useEffect, useRef, useState } from 'react'
import ReviewCard from '../ReviewCard'
import StarRatingDisplay from '../StarRatingDisplay'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { HALF_STAR_BUCKETS, toHalfStarBucket } from '../../utils/ratingBuckets'
import './TopReviewsCard.css'

function hasBody(review) {
  return !!String(review?.body || '').trim()
}

/**
 * Own entry first, then written reviews by likes (newest wins a tie),
 * then rating-only rows newest first. Rows with no body and no rating
 * are dropped. Cap 6. `rows` are ReviewCard shapes.
 */
export function pickTopReviewRows(rows, userId) {
  const usable = (Array.isArray(rows) ? rows : []).filter((row) => {
    const rating = Number(row?.rating) || 0
    return hasBody(row) || rating > 0
  })
  const isOwn = (row) => userId && String(row.userId) === String(userId)
  const own = usable.find(isOwn) || null
  const others = usable.filter((row) => !isOwn(row))
  const byNewest = (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
  const written = others.filter(hasBody).sort((a, b) => {
    const byLikes = (b.likeCount || 0) - (a.likeCount || 0)
    return byLikes || byNewest(a, b)
  })
  const ratedOnly = others.filter((row) => !hasBody(row)).sort(byNewest)
  return [...(own ? [own] : []), ...written, ...ratedOnly].slice(0, 6)
}

function showSummary(ratingDist) {
  return !!(
    ratingDist &&
    !ratingDist.error &&
    ratingDist.average != null &&
    ratingDist.totalCount >= 3 &&
    ratingDist.counts
  )
}

/**
 * One card: the game's score and half-star spread, then written reviews
 * and rating-only rows in a single list. Bar selection is in-page state.
 */
function TopReviewsCard({ rows, ratingDist, ownRating, userId, onEdit }) {
  const { reduced } = useMotionPreference()
  const summary = showSummary(ratingDist)
  const [selected, setSelected] = useState(null)
  const [risen, setRisen] = useState(false)
  const spreadRef = useRef(null)
  const ownBucket = toHalfStarBucket(ownRating)

  useEffect(() => {
    if (!summary || reduced) return undefined
    const el = spreadRef.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setRisen(true)
      return undefined
    }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setRisen(true)
        io.disconnect()
      }
    }, { threshold: 0.5 })
    io.observe(el)
    return () => io.disconnect()
  }, [summary, reduced])

  const counts = summary ? ratingDist.counts : null
  const maxCount = counts
    ? Math.max(1, ...HALF_STAR_BUCKETS.map((bucket) => counts[bucket] || 0))
    : 1
  const selectedCount = selected != null && counts ? (counts[selected] || 0) : 0

  const rootClass = [
    'trc',
    summary && !reduced && !risen ? 'trc--pending' : '',
    summary && !reduced && risen ? 'trc--risen' : '',
  ].filter(Boolean).join(' ')

  return (
    <div className={rootClass}>
      {summary && (
        <div className="trc__sum">
          <div className="trc__avg">
            <p className="trc__score">{Number(ratingDist.average).toFixed(1)}</p>
            <StarRatingDisplay rating={ratingDist.average} size="xs" />
            <div className={selected != null ? 'trc__line trc__line--on' : 'trc__line'}>
              {selected != null ? (
                <>
                  <span>{selectedCount} rated</span>
                  <StarRatingDisplay rating={selected} size="xs" />
                </>
              ) : (
                `${ratingDist.totalCount} ratings`
              )}
            </div>
          </div>
          <div className="trc__spread" ref={spreadRef}>
            <div className="trc__bars">
              {HALF_STAR_BUCKETS.map((value, index) => {
                const count = counts[value] || 0
                const pressed = selected === value
                return (
                  <button
                    key={value}
                    type="button"
                    className={[
                      'trc__bar',
                      count === 0 && 'trc__bar--zero',
                      ownBucket === value && 'trc__bar--mine',
                      pressed && 'trc__bar--sel',
                    ].filter(Boolean).join(' ')}
                    style={{ '--i': index }}
                    aria-label={`${count} rated ${value} stars`}
                    aria-pressed={pressed}
                    onClick={() => {
                      if (count === 0 || selected === value) setSelected(null)
                      else setSelected(value)
                    }}
                  >
                    <span
                      className="trc__bar-fill"
                      aria-hidden="true"
                      style={{
                        height: count === 0
                          ? '3px'
                          : `${Math.max(8, Math.round((count / maxCount) * 100))}%`,
                      }}
                    />
                  </button>
                )
              })}
            </div>
            <div className="trc__ends" aria-hidden="true">
              <span>½</span>
              <span>★★★★★</span>
            </div>
          </div>
        </div>
      )}
      <div className="trc__list">
        {rows.map((review) => {
          const bucket = toHalfStarBucket(review.rating)
          const dim = selected != null && bucket !== selected
          const own = !!(userId && String(review.userId) === String(userId))
          return (
            <div
              key={review.id}
              id={`review-${review.id}`}
              className={dim ? 'trc__row trc__row--dim' : 'trc__row'}
            >
              <ReviewCard
                review={review}
                variant="cardrow"
                showOwnPill={own}
                isOwn={own}
                onEdit={onEdit}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default TopReviewsCard
