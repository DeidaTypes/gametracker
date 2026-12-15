import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { motion } from 'motion/react'
import {
  HiOutlineHeart,
  HiHeart,
  HiOutlineChat,
  HiPlay,
  HiDotsVertical,
  HiOutlinePencil,
  HiOutlineFlag,
} from 'react-icons/hi'
import { LuPin, LuPinOff } from 'react-icons/lu'
import { PenLine } from 'lucide-react'
import StarRatingDisplay from './StarRatingDisplay'
import Pressable from './Pressable'
import Avatar from './Avatar'
import { useLikeState, publishLikeState } from '../hooks/useLikeState'
import { likeReview, unlikeReview } from '../services/likeService'
import { shouldShowCount } from '../utils/formatSocialCount'
import { formatActivityDate } from '../utils/formatActivityDate'
import { getDominantColor } from '../services/colorExtract'
import { getSizedImageUrl } from '../services/imageUtils'
import { useMotionPreference } from '../hooks/useMotionPreference'
import { showToast } from './Toast'
import ReportSheet from './ReportSheet'
import { ReviewCardShell, ReviewCardShellHeader } from './reviews/ReviewCardShell'
import StreakFlair from './streak/StreakFlair'
import PlusBadge from './PlusBadge'
import LikedBy from './LikedBy'
import { hapticImpact } from '../utils/haptics'
import { getGameNavStub } from '../utils/gameNavStub'
import './ReviewCard.css'

/** "42 hrs" / "1.5 hrs" — drops the decimal on whole numbers. */
function formatHours(hours) {
  const n = Number(hours) || 0
  return `${n % 1 === 0 ? n : n.toFixed(1)} hrs`
}

const VIBE_LABELS = {
  masterpiece: 'Masterpiece',
  underrated:  'Underrated',
  mid:         'Mid',
  rage_quit:   'Rage Quit',
  comfort:     'Comfort',
}

const LIFE_LABELS = {
  childhood:   'Childhood',
  teen_years:  'Teen Years',
  college:     'College',
  burnout:     'Burnout',
  healing:     'Healing',
  traveling:   'Traveling',
  new_chapter: 'New Chapter',
}

/**
 * Canonical review card used across Sprint 5 surfaces:
 *   - Profile Reviews tab
 *   - Review detail/thread page (variant="detail")
 *   - Game detail page reviews section (variant="gamedetail")
 *   - Both "all reviews" screens (GameReviewsAll, DiscoverReviewsAll)
 *
 * The outer card surface (background, hairline border, radius, padding,
 * internal spacing) is the shared <ReviewCardShell/> — the same shell
 * every other review-display surface in the app uses (HomeReviewCard,
 * RecentActivityCard), so the bounded box is pixel-identical everywhere
 * even though each surface's content differs.
 *
 * Visual sections (top to bottom), for variant "default" / "compact":
 *   1. Optional "Your review" pill
 *   2. Cover header — color-tinted gradient pulled from the cover image
 *   3. Optional review title
 *   4. Star rating (read-only display)
 *   5. Body text with overflow-aware "Read more..." (default variant only)
 *   6. Author row (avatar + username)
 *   7. Action row (like / comment)
 * This cover-header-first / author-at-bottom ordering is an intentional,
 * documented exception to the shared <ReviewCardShellHeader/> one-line
 * actor pattern (see ReviewCardShell.jsx) — it's the locked, cross-screen
 * Sprint 5 layout reused identically by Profile and both "all reviews"
 * screens, so it is NOT reordered here; only the surrounding shell (this
 * component's root element) is shared.
 *
 * variant="detail" is ReviewDetail-only (the /review/:id thread). It drops
 * the nested cover-header panel and stacks a flat header (cover + title +
 * stars + byline) above the body, matching Pulse's attribution-before-text
 * order. Do not reuse this condensed layout on default/compact/gamedetail
 * /profilerow — those surfaces keep the layouts below.
 *
 * variant="profilerow" is the compact row used by the Profile Reviews
 * tab. It is not a bounded <ReviewCardShell/> card: that tab is a dense
 * list, so rows carry a bottom hairline and the surrounding surface
 * belongs to the tab, not the row.
 *   1. Cover thumbnail, left
 *   2. Game title
 *   3. Star rating + vibe label as green (--accent-review) inline text
 *   4. Review body, clamped to two lines
 *   5. Footer row — like / comment, then "hrs · time ago" right-aligned
 *
 * variant="gamedetail" is a compact, text-forward layout used only on the
 * Game Detail page's review list, where the cover/title are redundant
 * (the surrounding page is already scoped to that game):
 *   1. Header row (<ReviewCardShellHeader/>) — avatar, display name +
 *      "relationship · time ago" meta, whole-star rating right-aligned
 *   2. Body text
 *   3. Footer row — like count + comment count only (no share/kebab)
 * All markup/styling for this variant lives behind `variant === 'gamedetail'`
 * checks and a scoped `review-card--gamedetail` class, so it cannot affect
 * the other variants.
 *
 * variant="cardrow" is that same header (avatar, name, time, stars),
 * body, and like / comment row, rendered on a motion.article with no
 * shell chrome so several rows can share one card. A row whose body is
 * empty after trim is the header line only (30px avatar, no like or
 * comment); tapping it opens the author's profile. The viewer's own
 * row shows a "You" pill instead of "Your review", and an own row with
 * no body also offers "Add a few words", which calls onEdit.
 *
 * Color extraction reuses the Sprint 4 P8 infrastructure
 * (`getDominantColor` from src/services/colorExtract.js), which is already
 * memoized in-process — multiple cards rendering the same cover share one
 * Vibrant pass.
 */
function ReviewCard({
  review,
  variant = 'default',
  showOwnPill = false,
  isOwn = false,
  onEdit,
  onAuthorClick,
  isPinned = false,
  onPin,
  onUnpin,
  onCommentClick,
  likedBy,
}) {
  const navigate = useNavigate()
  const { reduced } = useMotionPreference()
  const likeState = useLikeState(review.id)

  const [color, setColor] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [bodyOverflows, setBodyOverflows] = useState(false)
  const [heartPulse, setHeartPulse] = useState(false)
  const [kebabOpen, setKebabOpen] = useState(false)
  const [reportSheetOpen, setReportSheetOpen] = useState(false)
  const kebabRef = useRef(null)
  const bodyRef = useRef(null)
  // Guards against a double-tap/rapid-toggle firing a second like/unlike
  // write before the first round-trip resolves — likeReview/unlikeReview
  // are idempotent, but overlapping requests can still race and land the
  // cache in the wrong final state.
  const likeInFlightRef = useRef(false)
  const likeWantedRef = useRef(null)

  // Sized once at 64px — the cover header's actual on-screen footprint
  // (--cover-thumb-size) — so the <img> below and getDominantColor
  // share the exact same small IGDB URL: one download total, no
  // separate full-size fetch just to sample a swatch.
  const coverThumbUrl = getSizedImageUrl(review.game?.coverUrl, 64)

  // Pull the dominant swatch for the cover-header gradient. Cached at the
  // service layer so timeline scroll doesn't re-extract the same image.
  // Detail drops the tinted panel, so it never needs a swatch.
  useEffect(() => {
    let cancelled = false
    if (variant === 'detail' || variant === 'cardrow' || !coverThumbUrl) return undefined
    getDominantColor(coverThumbUrl).then((c) => {
      if (!cancelled && c) setColor(c)
    })
    return () => {
      cancelled = true
    }
  }, [coverThumbUrl, variant])

  // Detect whether the body actually overflows the clamp so we only
  // render "Read more..." when there's hidden content.
  useLayoutEffect(() => {
    if (variant === 'compact' || expanded) {
      setBodyOverflows(false)
      return
    }
    const el = bodyRef.current
    if (!el) return
    setBodyOverflows(el.scrollHeight > el.clientHeight + 1)
  }, [review.body, variant, expanded])

  // Close the kebab when the user clicks outside it.
  useEffect(() => {
    if (!kebabOpen) return
    function handleOutside(e) {
      if (kebabRef.current && !kebabRef.current.contains(e.target)) {
        setKebabOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('touchstart', handleOutside)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('touchstart', handleOutside)
    }
  }, [kebabOpen])

  // Every tap shows at once. A tap that lands while the last one is still
  // saving used to be dropped (the in-flight guard returned early), so a
  // quick like-then-unlike, or a second try on a slow connection, looked
  // like a dead button. Now the heart always follows the finger and the
  // saves catch up in order to whatever state it was left in.
  const handleLike = async () => {
    const shown = likeState
    const next = {
      liked: !shown.liked,
      count: shown.liked ? Math.max(0, shown.count - 1) : shown.count + 1,
    }
    // Shared cache: every mounted ReviewCard for this review updates together.
    publishLikeState(review.id, next)
    likeWantedRef.current = next.liked
    if (next.liked) {
      hapticImpact('Light')
      if (!reduced) {
        setHeartPulse(true)
        window.setTimeout(() => setHeartPulse(false), 260)
      }
    }
    if (likeInFlightRef.current) return
    likeInFlightRef.current = true

    // What the server holds, and the count that goes with it.
    let saved = shown.liked
    const countFor = (liked) =>
      Math.max(0, shown.count + (liked === shown.liked ? 0 : liked ? 1 : -1))
    try {
      while (likeWantedRef.current !== saved) {
        const target = likeWantedRef.current
        if (target) await likeReview(review.id)
        else await unlikeReview(review.id)
        saved = target
      }
    } catch (err) {
      // Back to the last state that did save. The service already logged why.
      const failedLike = likeWantedRef.current
      likeWantedRef.current = saved
      publishLikeState(review.id, { liked: saved, count: countFor(saved) })
      showToast(failedLike ? "Couldn't like" : "Couldn't unlike", 'error', null, null, null, {
        sub: err?.message || 'Try again',
      })
    } finally {
      likeInFlightRef.current = false
    }
  }

  const goToReview = () => {
    if (variant === 'detail') return
    navigate(`/reviews/${review.id}/comments`)
  }
  const handleComment = () => {
    if (onCommentClick) {
      onCommentClick()
      return
    }
    goToReview()
  }
  const goToGame = (e) => {
    e.stopPropagation()
    navigate(`/game/${review.game.id}`, { state: getGameNavStub(review.game) })
  }

  const openAuthorProfile = () => {
    const username = review.author.username
    const userId = review.author.userId || review.userId
    const target = username
      ? `/user/${encodeURIComponent(username)}`
      : userId
      ? `/user/id/${encodeURIComponent(userId)}`
      : null
    if (!target) return
    if (onAuthorClick) {
      onAuthorClick(username || userId)
    } else {
      navigate(target)
    }
  }

  const handleAuthorClick = (e) => {
    e.stopPropagation()
    openAuthorProfile()
  }

  // The CSS gradient reads --dominant-rgb as space-separated channels so
  // the rgba(... / alpha) modern syntax can compose alpha at use sites.
  const dominantStyle = color
    ? { '--dominant-rgb': `${color.r} ${color.g} ${color.b}` }
    : undefined

  // detail variant: no body clamping, card is not a tappable button
  const clampClass =
    variant === 'compact' ? 'clamp-3'
    : variant === 'detail' ? ''
    : variant === 'cardrow' ? 'clamp-4'
    : 'clamp-5'
  // likeState.count is now the canonical, Supabase-backed count
  // (seeded by parents via prefetchLikeStatesForReviews); the
  // review.likeCount fallback keeps demo / dev fixtures rendering.
  const displayedLikeCount = likeState.count || review.likeCount || 0
  const displayedCommentCount = review.commentCount || 0

  // gamedetail variant: "relationship · time ago" meta line —
  // relationship is read from the review data when present, otherwise
  // the line falls back to just the relative time. The star rating here
  // used to be pre-rounded to a whole number; it now renders true
  // fractional fill like every other screen (see StarRatingDisplay.jsx).
  const gdTimeAgo = formatActivityDate(review.createdAt)
  const gdMeta = [review.relationship, gdTimeAgo].filter(Boolean).join(' · ')
  // cardrow: short date ("2d", "Oct 30") so the name keeps its own line;
  // written rows add hours played when logged.
  const cardrowWhen = formatActivityDate(review.createdAt, { pulse: true })
  const cardrowMeta = [
    review.relationship,
    cardrowWhen,
    review.hoursPlayed > 0 ? formatHours(review.hoursPlayed) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const vibeLabel = review.vibeStamp
    ? VIBE_LABELS[review.vibeStamp] || review.vibeStamp
    : null

  // profilerow footer: "54 hrs · 27d" — hours only when tracked, and the
  // app-wide date rule (relative under a week, absolute from a week on).
  const rowMeta = [
    review.hoursPlayed > 0 ? formatHours(review.hoursPlayed) : null,
    formatActivityDate(review.createdAt),
  ]
    .filter(Boolean)
    .join(' · ')

  // Like / comment / kebab controls are identical across every variant's
  // footer, so they're built once here and placed per-variant below.
  const likeButton = (
    <Pressable
      onClick={(e) => { e.stopPropagation(); handleLike() }}
      aria-label={likeState.liked ? 'Unlike' : 'Like'}
      aria-pressed={likeState.liked}
    >
      {likeState.liked ? (
        <HiHeart
          className={
            heartPulse ? 'review-card__heart-icon pulse' : 'review-card__heart-icon'
          }
        />
      ) : (
        <HiOutlineHeart className="review-card__heart-icon" />
      )}
      {shouldShowCount(displayedLikeCount) && (
        <span>{displayedLikeCount}</span>
      )}
    </Pressable>
  )

  const commentButton = (
    <Pressable onClick={(e) => { e.stopPropagation(); handleComment() }} aria-label="Comment">
      <HiOutlineChat />
      {shouldShowCount(displayedCommentCount) && <span>{displayedCommentCount}</span>}
    </Pressable>
  )

  // Detail-only pills: same 34px Home shape (journal-purple liked, "Like"
  // at zero, count from 1). Own reviews keep the like pill visible but
  // inert. While useLikeState is still the cold {count:0} default the
  // numeral stays off — never a false 0.
  const detailLikeCount = likeState.count
  const detailLikeLabel = detailLikeCount > 0 ? String(detailLikeCount) : 'Like'
  const detailCommentLabel = displayedCommentCount > 0 ? String(displayedCommentCount) : 'Comment'
  const detailLikeClass = [
    'review-card__detail-pill',
    'review-card__detail-pill--like',
    likeState.liked && !isOwn ? 'review-card__detail-pill--like-active' : '',
    isOwn ? 'review-card__detail-pill--inert' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const detailHeartClass = [
    'review-card__detail-pill-icon',
    heartPulse ? 'review-card__detail-pill-icon--pop' : '',
  ]
    .filter(Boolean)
    .join(' ')
  const detailLikeInner = (
    <>
      <span className={detailHeartClass} aria-hidden="true">
        {likeState.liked ? <HiHeart /> : <HiOutlineHeart />}
      </span>
      <span className="review-card__detail-pill-label">{detailLikeLabel}</span>
    </>
  )

  const kebabControl = (
    <div className="review-card__kebab-wrap" ref={kebabRef}>
      <button
        type="button"
        className="review-card__kebab-btn"
        onClick={(e) => { e.stopPropagation(); setKebabOpen((v) => !v) }}
        aria-label="More options"
        aria-expanded={kebabOpen}
      >
        <HiDotsVertical />
      </button>
      {kebabOpen && (
        <div className="review-card__kebab-menu" role="menu">
          {isOwn && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={(e) => {
                  e.stopPropagation()
                  setKebabOpen(false)
                  onEdit?.(review)
                }}
              >
                <HiOutlinePencil />
                Edit review
              </button>
              {isPinned ? (
                onUnpin && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={(e) => {
                      e.stopPropagation()
                      setKebabOpen(false)
                      onUnpin()
                    }}
                  >
                    <LuPinOff />
                    Unpin from profile
                  </button>
                )
              ) : (
                onPin && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={(e) => {
                      e.stopPropagation()
                      setKebabOpen(false)
                      onPin()
                    }}
                  >
                    <LuPin />
                    Pin to profile
                  </button>
                )
              )}
            </>
          )}
          {!isOwn && (
            <button
              type="button"
              role="menuitem"
              className="review-card__kebab-menu-report"
              onClick={(e) => {
                e.stopPropagation()
                setKebabOpen(false)
                setReportSheetOpen(true)
              }}
            >
              <HiOutlineFlag />
              Report review
            </button>
          )}
        </div>
      )}
    </div>
  )

  // Shared between variants so the clamp / "Read more…" logic isn't
  // duplicated — only its position in the tree differs by variant.
  const bodyContent = (
    <div className="review-card__body">
      <p ref={bodyRef} className={expanded ? '' : clampClass}>
        {review.body}
      </p>
      {!expanded && bodyOverflows && variant !== 'compact' && (
        <button
          type="button"
          className="review-card__read-more"
          onClick={(e) => { e.stopPropagation(); setExpanded(true) }}
        >
          Read more…
        </button>
      )}
    </div>
  )

  // profilerow and cardrow have no card chrome of their own, so they
  // render the motion root directly instead of through the shared shell.
  // A cardrow with no body opens the author, the same path as the name.
  const cardrowBare = variant === 'cardrow' && !String(review.body || '').trim()
  const chromeless = variant === 'profilerow' || variant === 'cardrow'
  const Root = chromeless ? motion.article : ReviewCardShell
  const rootProps = {
    ...(chromeless ? {} : { as: motion.article }),
    className: [
      'review-card',
      variant === 'gamedetail' && 'review-card--gamedetail',
      variant === 'profilerow' && 'review-card--profilerow',
      variant === 'cardrow' && 'review-card--cardrow',
      cardrowBare && 'review-card--cardrow-bare',
      variant === 'cardrow' && !cardrowBare && 'review-card--cardrow-full',
      variant === 'detail' && 'review-card--detail',
    ]
      .filter(Boolean)
      .join(' '),
    initial: reduced ? false : { opacity: 0 },
    animate: reduced ? undefined : { opacity: 1 },
    transition: { duration: 0.2 },
    onClick: variant === 'detail' ? undefined : (e) => {
      if (variant === 'cardrow') {
        const el = e.target instanceof Element ? e.target : e.target?.parentElement
        // Heart, comment, name, avatar, and "Add a few words" are their
        // own buttons. The row's tap must not also fire.
        if (el?.closest?.('button, a')) return
        if (cardrowBare) {
          openAuthorProfile()
          return
        }
      }
      goToReview()
    },
    role: variant === 'detail' ? undefined : 'button',
    tabIndex: variant === 'detail' ? undefined : 0,
    onKeyDown:
      variant === 'detail'
        ? undefined
        : (e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            if (variant === 'cardrow' && e.target !== e.currentTarget) return
            if (cardrowBare) {
              openAuthorProfile()
              return
            }
            goToReview()
          },
  }

  return (
    <>
    <Root {...rootProps}>
      {showOwnPill && variant !== 'profilerow' && variant !== 'cardrow' && (
        <div className="review-card__own-pill">Your review</div>
      )}

      {variant === 'profilerow' ? (
        <>
          <div className="review-card__pr-cover">
            {coverThumbUrl ? (
              <img src={coverThumbUrl} alt="" loading="lazy" decoding="async" />
            ) : (
              <span className="review-card__pr-cover-empty" aria-hidden="true" />
            )}
          </div>

          <div className="review-card__pr-main">
            <h3 className="review-card__pr-title">{review.game.name}</h3>

            <div className="review-card__pr-rating">
              <StarRatingDisplay rating={review.rating} size="sm" />
              {vibeLabel && (
                <>
                  <span className="review-card__pr-sep" aria-hidden="true">·</span>
                  <span className="review-card__pr-vibe">{vibeLabel}</span>
                </>
              )}
            </div>

            {review.body && <p className="review-card__pr-body">{review.body}</p>}

            <div className="review-card__pr-footer">
              {likeButton}
              {commentButton}
              {rowMeta && <span className="review-card__pr-meta">{rowMeta}</span>}
              {kebabControl}
            </div>
          </div>
        </>
      ) : variant === 'detail' ? (
        <>
          <div className="review-card__detail-head">
            <Pressable
              className="review-card__detail-cover-btn"
              onClick={goToGame}
              aria-label={`View ${review.game.name}`}
            >
              {coverThumbUrl ? (
                <img
                  src={coverThumbUrl}
                  className="review-card__detail-cover"
                  alt=""
                  loading="lazy"
                />
              ) : (
                <span className="review-card__detail-cover review-card__detail-cover--empty" aria-hidden="true" />
              )}
            </Pressable>
            <div className="review-card__detail-meta">
              <Pressable className="review-card__detail-game" onClick={goToGame}>
                {review.game.name}
              </Pressable>
              <div className="review-card__detail-stars">
                <StarRatingDisplay rating={review.rating} size="xs" />
                {review.hoursPlayed > 0 && (
                  <span
                    className="review-card__hours-chip"
                    aria-label={`${review.hoursPlayed} hours played`}
                  >
                    {formatHours(review.hoursPlayed)}
                  </span>
                )}
              </div>
              <div className="review-card__detail-byline">
                <button
                  type="button"
                  className="review-card__detail-author"
                  onClick={handleAuthorClick}
                >
                  by{' '}
                  <span className="review-card__detail-username">
                    {review.author.username || review.author.displayName || 'Anonymous'}
                  </span>
                </button>
                <PlusBadge active={review.author.plusActive} />
                <StreakFlair milestoneDays={review.author.highestStreakMilestone} />
              </div>
            </div>
          </div>

          {review.title && (
            <h3 className="review-card__title">{review.title}</h3>
          )}

          {(review.vibeStamp || review.lifeContext) && (
            <div className="review-card__stamps">
              {review.vibeStamp && (
                <span className="review-card__vibe-pill" data-vibe={review.vibeStamp}>
                  {vibeLabel}
                </span>
              )}
              {review.lifeContext && (
                <span className="review-card__life-pill">
                  {LIFE_LABELS[review.lifeContext] || review.lifeContext}
                </span>
              )}
            </div>
          )}

          {bodyContent}

          <LikedBy total={likedBy?.total} likers={likedBy?.likers} />

          <div className="review-card__detail-actions">
            {isOwn ? (
              <span className={detailLikeClass} aria-disabled="true" aria-label={detailLikeLabel}>
                {detailLikeInner}
              </span>
            ) : (
              <Pressable
                className={detailLikeClass}
                onClick={(e) => { e.stopPropagation(); handleLike() }}
                aria-pressed={likeState.liked}
                aria-label={likeState.liked ? 'Unlike' : 'Like'}
              >
                {detailLikeInner}
              </Pressable>
            )}
            <Pressable
              className="review-card__detail-pill review-card__detail-pill--comment"
              onClick={(e) => { e.stopPropagation(); handleComment() }}
              aria-label={displayedCommentCount > 0 ? `${displayedCommentCount} comments` : 'Comment'}
            >
              <span className="review-card__detail-pill-icon" aria-hidden="true">
                <HiOutlineChat />
              </span>
              <span className="review-card__detail-pill-label">{detailCommentLabel}</span>
            </Pressable>
          </div>
        </>
      ) : variant === 'gamedetail' ? (
        <>
          <ReviewCardShellHeader
            avatar={
              <button
                type="button"
                className="review-card__gd-avatar-btn"
                onClick={handleAuthorClick}
              >
                <Avatar
                  user={review.author}
                  size="sm"
                  className="review-card__gd-avatar"
                />
              </button>
            }
            end={<StarRatingDisplay rating={review.rating} size="xs" />}
          >
            <button
              type="button"
              className="review-card__gd-name"
              onClick={handleAuthorClick}
            >
              {review.author.displayName || review.author.username || 'Anonymous'}
            </button>
            <PlusBadge active={review.author.plusActive} />
            <StreakFlair milestoneDays={review.author.highestStreakMilestone} />
            {gdMeta && <span className="review-card__gd-meta">{gdMeta}</span>}
          </ReviewCardShellHeader>

          {bodyContent}

          <div className="review-card__gd-footer">
            {likeButton}
            {commentButton}
          </div>
        </>
      ) : variant === 'cardrow' ? (
        cardrowBare ? (
          <>
            <button
              type="button"
              className="review-card__gd-avatar-btn"
              onClick={handleAuthorClick}
            >
              <Avatar
                user={review.author}
                size="sm"
                className="review-card__gd-avatar"
              />
            </button>
            <div className="review-card__cardrow-main">
              <div className="review-card__cardrow-head">
                <div className="review-card__cardrow-id">
                  <button
                    type="button"
                    className="review-card__gd-name"
                    onClick={handleAuthorClick}
                  >
                    {review.author.displayName || review.author.username || 'Anonymous'}
                  </button>
                  <StreakFlair milestoneDays={review.author.highestStreakMilestone} iconOnly />
                  <PlusBadge active={review.author.plusActive} />
                  {showOwnPill && <span className="review-card__cardrow-you">You</span>}
                  {cardrowWhen && <span className="review-card__gd-meta">{cardrowWhen}</span>}
                </div>
                <StarRatingDisplay rating={review.rating} size="xs" />
              </div>
              {(isOwn || showOwnPill) && (
                <button
                  type="button"
                  className="review-card__cardrow-add"
                  onClick={(e) => {
                    e.stopPropagation()
                    onEdit?.(review)
                  }}
                >
                  <PenLine size={14} strokeWidth={2} aria-hidden="true" />
                  Add a few words
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {/* Name first: the name has its own line (never shares it with
                stars or a date); stars, when and hours sit under it; the
                text runs the full width of the card. */}
            <div className="review-card__cardrow-top">
              <button
                type="button"
                className="review-card__gd-avatar-btn"
                onClick={handleAuthorClick}
              >
                <Avatar
                  user={review.author}
                  size="sm"
                  className="review-card__gd-avatar"
                />
              </button>
              <div className="review-card__cardrow-who">
                <div className="review-card__cardrow-line1">
                  <button
                    type="button"
                    className="review-card__gd-name"
                    onClick={handleAuthorClick}
                  >
                    {review.author.displayName || review.author.username || 'Anonymous'}
                  </button>
                  <StreakFlair milestoneDays={review.author.highestStreakMilestone} iconOnly />
                  <PlusBadge active={review.author.plusActive} />
                  {showOwnPill && <span className="review-card__cardrow-you">You</span>}
                </div>
                <div className="review-card__cardrow-line2">
                  <StarRatingDisplay rating={review.rating} size="xs" />
                  {cardrowMeta && <span className="review-card__gd-meta">{cardrowMeta}</span>}
                </div>
              </div>
            </div>
            {bodyContent}
            <div className="review-card__gd-footer">
              {likeButton}
              {commentButton}
            </div>
          </>
        )
      ) : (
        <>
        <Pressable
          className="review-card__cover-header"
          onClick={goToGame}
          style={dominantStyle}
          aria-label={`View ${review.game.name}`}
        >
          <img
            src={coverThumbUrl}
            className="review-card__cover-thumb"
            alt=""
            loading="lazy"
          />
          <div className="review-card__cover-meta">
            <div className="review-card__game-name">{review.game.name}</div>
            {(review.game.platform || review.game.year || review.game.developer) && (
              <div className="review-card__game-sub">
                {review.game.platform || review.game.year
                  ? [review.game.platform, review.game.year].filter(Boolean).join(' · ')
                  : review.game.developer}
              </div>
            )}
          </div>
          {variant !== 'detail' && (
            <div className="review-card__play-btn" aria-hidden="true">
              <HiPlay size={18} />
            </div>
          )}
        </Pressable>
  
        {review.title && (
          <h3 className="review-card__title">{review.title}</h3>
        )}
  
        <div className="review-card__rating-row">
          <StarRatingDisplay rating={review.rating} size="lg" />
          {review.hoursPlayed > 0 && (
            <span
              className="review-card__hours-chip"
              aria-label={`${review.hoursPlayed} hours played`}
            >
              {formatHours(review.hoursPlayed)}
            </span>
          )}
        </div>
  
        {(review.vibeStamp || review.lifeContext) && (
          <div className="review-card__stamps">
            {review.vibeStamp && (
              <span className="review-card__vibe-pill" data-vibe={review.vibeStamp}>
                {vibeLabel}
              </span>
            )}
            {review.lifeContext && (
              <span className="review-card__life-pill">
                {LIFE_LABELS[review.lifeContext] || review.lifeContext}
              </span>
            )}
          </div>
        )}
  
        {bodyContent}
  
        <button
          type="button"
          className="review-card__author"
          onClick={handleAuthorClick}
        >
          <Avatar user={review.author} size="xs" />
          <span className="review-card__username">
            {review.author.username || review.author.displayName || 'Anonymous'}
          </span>
          <PlusBadge active={review.author.plusActive} />
          <StreakFlair milestoneDays={review.author.highestStreakMilestone} />
        </button>
  
        <div className="review-card__actions">
          <div className="review-card__actions-left">
            {likeButton}
            {commentButton}
          </div>
        </div>
        </>
      )}
    </Root>

    <ReportSheet
      isOpen={reportSheetOpen}
      onClose={() => setReportSheetOpen(false)}
      contentType="review"
      contentId={review.id}
    />
    </>
  )
}

export default ReviewCard
