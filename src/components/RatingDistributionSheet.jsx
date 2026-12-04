import React from 'react'
import CenteredModal from './CenteredModal'
import CommunityRatingCard from './CommunityRatingCard'
import StarRatingDisplay from './StarRatingDisplay'
import Avatar from './Avatar'
import './RatingDistributionSheet.css'

function StarGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  )
}

/**
 * Ratings popup: the community average, every half-star bar with its count,
 * your circle's average, and the viewer's own rating.
 *
 * Props:
 *   ratingDist      { average, totalCount, counts, error } from reviewService
 *   followedRatings { average, count, followers[] } from communityService
 *   myRating        the viewer's rating for this game (> 0), or null/0
 *   onRate          () => void — "Rate it" (caller closes + opens the composer)
 *   onEdit          () => void — "Edit" (caller closes + opens the edit path)
 */
export default function RatingDistributionSheet({
  isOpen,
  onClose,
  ratingDist,
  followedRatings = null,
  myRating = null,
  onRate,
  onEdit,
}) {
  const totalCount = ratingDist?.totalCount ?? 0
  const hasRatings = totalCount > 0 && ratingDist?.average != null && !ratingDist?.error

  const circleCount = followedRatings?.count ?? 0
  const circleAverage = followedRatings?.average
  const showCircle = circleCount > 0 && circleAverage != null
  const circlePeople = showCircle ? (followedRatings.followers ?? []).slice(0, 2) : []

  const rated = Number(myRating) > 0

  return (
    <CenteredModal
      isOpen={isOpen}
      onClose={onClose}
      ariaLabel="Ratings"
      maxWidth={400}
      className="rds-card"
    >
      <header className="rds-top">
        <span aria-hidden="true" />
        <h2 className="rds-top__title text-title">Ratings</h2>
        <button type="button" className="rds-top__done" onClick={onClose}>
          Done
        </button>
      </header>

      <div className="cm-scroll rds-body">
        {hasRatings ? (
          <>
            <CommunityRatingCard
              average={ratingDist.average}
              totalCount={ratingDist.totalCount}
              counts={ratingDist.counts}
            />

            <div className="rds-group">
              {showCircle && (
                <div className="rds-row">
                  {circlePeople.length > 0 && (
                    <span className="rds-avatars" aria-hidden="true">
                      {circlePeople.map((p) => (
                        <Avatar key={p.userId} user={p} size="xs" className="rds-avatar" />
                      ))}
                    </span>
                  )}
                  <span className="rds-row__text">
                    <span className="rds-row__title">Your circle</span>
                    <span className="rds-row__sub">
                      {circleCount === 1
                        ? '1 person you follow rated it'
                        : `${circleCount} people you follow rated it`}
                    </span>
                  </span>
                  <span
                    className="rds-row__value"
                    aria-label={`Your circle average ${circleAverage.toFixed(1)} out of 5`}
                  >
                    <StarGlyph />
                    {circleAverage.toFixed(1)}
                  </span>
                </div>
              )}

              <div className="rds-row">
                <span className="rds-row__text">
                  <span className="rds-row__title">Your rating</span>
                  {rated ? (
                    <span className="rds-row__stars">
                      <StarRatingDisplay rating={Number(myRating)} size="xs" />
                    </span>
                  ) : (
                    <span className="rds-row__sub">You haven&apos;t rated it yet</span>
                  )}
                </span>
                {rated ? (
                  <button type="button" className="rds-edit" onClick={onEdit}>
                    Edit
                  </button>
                ) : (
                  <button type="button" className="rds-rate" onClick={onRate}>
                    <span className="rds-rate__pill">Rate it</span>
                  </button>
                )}
              </div>
            </div>

            <p className="rds-caption text-label">
              Half stars count in their own bar, so 4.5 is not rounded up to 5.
            </p>
          </>
        ) : (
          <p className="rds-empty text-body">No community ratings yet.</p>
        )}
      </div>
    </CenteredModal>
  )
}
