import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { HiOutlineHeart, HiHeart, HiOutlineChat, HiCheck } from 'react-icons/hi'
import { Check, List as ListIcon } from 'lucide-react'
import Avatar from '../Avatar'
import StarRatingDisplay from '../StarRatingDisplay'
import Pressable from '../Pressable'
import { COVER_FALLBACK } from '../../utils/coverFallback'
import { getGameNavStub } from '../../utils/gameNavStub'
import { getSizedImageUrl } from '../../services/imageUtils'
import { useLikeState, publishLikeState } from '../../hooks/useLikeState'
import { useReactions } from '../../hooks/useReactions'
import { useListPreview } from '../../hooks/useListPreview'
import ListArt from '../ListArt'
import { likeReview, unlikeReview } from '../../services/likeService'
import { showToast } from '../Toast'
import { ReviewCardShell } from '../reviews/ReviewCardShell'
import StreakFlair from '../streak/StreakFlair'
import PlusBadge from '../PlusBadge'
import LikedBy from '../LikedBy'
import StatusChip from '../StatusChip'
import { formatActivityDate } from '../../utils/formatActivityDate'
import { hapticImpact } from '../../utils/haptics'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { useViewerGameStatus } from '../../hooks/useViewerGameStatus'
import BacklogPill, { RollingCount, TAP_WINDOW_MS } from './BacklogPill'
import { pulseSaveTarget } from '../../services/postService'
import './HomeReviewCard.css'

// Fixed single emoji so the generic cross-surface reactions table
// (target_type: 'activity' — see supabase/reactions.sql) renders as a
// plain heart control, visually matching the review react button
// (which is backed by review_likes, a different table, for 'reviewed'/
// 'rated' items). Exported so FeedRow.jsx's COMPACT rows react against
// the exact same emoji key — one heart, shared by both card shapes.
export const EVENT_REACTION_EMOJI = '\u2764\uFE0F'

const REVIEW_TYPES = new Set(['reviewed', 'rated'])

// The list-add cover (ListArt) is drawn at this width; its height keeps
// the 59px the old cover row had.
const LIST_ART_PX = 59
// The created-list cover sits in the game cover's 48px-wide slot.
const LIST_CREATED_ART_PX = 48

/**
 * Formats `seconds` as "45m", "2h", or "2h 30m". Returns null below 60s
 * or for missing/invalid values so callers omit the qualifier entirely
 * rather than rendering "for 0m" — never fabricated.
 */
function formatDuration(seconds) {
  const s = Number(seconds)
  if (!Number.isFinite(s) || s < 60) return null
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h === 0) return `${m}m`
  if (m === 0) return `${h}h`
  return `${h}h ${m}m`
}

/**
 * BYLINE verb — deliberately short, fixed vocabulary, and never carries
 * the game/list title or a star rating (those lead the card, in the game
 * zone above). Identical for own vs. others' cards — only the subject
 * differs ("You" vs. the author's name, handled by the caller).
 */
function bylineVerb(item) {
  switch (item.type) {
    case 'reviewed':
      return 'reviewed'
    case 'rated':
      return 'rated'
    case 'listed':
      return item.listKind === 'created' ? 'created a list' : 'added to a list'
    case 'backlogged':
      return 'backlogged'
    case 'finished':
      return 'finished'
    case 'started':
      return 'started'
    case 'played': {
      const duration = formatDuration(item.durationSeconds)
      return duration ? `logged ${duration}` : 'logged a session'
    }
    case 'favorited':
      return 'favorited'
    case 'journaled':
      return 'added a journal entry'
    default:
      return 'did something'
  }
}

/**
 * Status-pill label for the types whose whole content IS their status —
 * finished / backlogged / started / played / favorited / journaled. The
 * pill replaces the old secondary text line, and folds in the playtime a
 * bare "Finished" would otherwise drop. Returns null for the types that
 * lead with a rating, a review body, or a list instead.
 */
function statusPillLabel(item) {
  switch (item.type) {
    case 'backlogged':
      return 'Backlogged'
    case 'finished': {
      const d = formatDuration(item.durationSeconds)
      return d ? `Finished \u00b7 ${d}` : 'Finished'
    }
    case 'started':
      return 'Started playing'
    case 'played': {
      const d = formatDuration(item.durationSeconds)
      return d ? `Played \u00b7 ${d}` : 'Session logged'
    }
    case 'favorited':
      return 'Favorite'
    case 'journaled':
      return 'Journal entry'
    default:
      return null
  }
}

/**
 * Of the six event types statusPillLabel covers, only these three are
 * actual tracker statuses (Backlog / Currently Playing / Played) —
 * the other three (session logged, favorited, journaled) are distinct
 * activity types with no corresponding tracker status, so they keep the
 * plain cobalt pill instead of routing through StatusChip's status map.
 */
const TRACKER_STATUS_BY_TYPE = {
  backlogged: 'want',
  started: 'currently',
  finished: 'played',
}

/**
 * ExpandableBody — the review text, full width and free to grow. Clamped
 * at CLAMP_LINES with an inline "more" that expands the card in place;
 * short reviews render short (the clamp only ever removes height it would
 * otherwise have taken, so nothing reserves empty space). "more" only
 * renders once the text actually overflows the clamp, measured after
 * layout rather than guessed from character count — a 6-line clamp at a
 * fluid width can't be predicted from the string.
 */
function ExpandableBody({ text, onClick }) {
  const ref = useRef(null)
  const [expanded, setExpanded] = useState(false)
  const [overflows, setOverflows] = useState(false)

  useLayoutEffect(() => {
    if (expanded) {
      setOverflows(false)
      return
    }
    const el = ref.current
    if (!el) return
    setOverflows(el.scrollHeight > el.clientHeight + 1)
  }, [text, expanded])

  return (
    <div
      className={`home-review-card__body${onClick ? ' home-review-card__body--clickable' : ''}`}
      onClick={onClick}
    >
      <p
        ref={ref}
        className={
          expanded
            ? 'home-review-card__body-text'
            : 'home-review-card__body-text home-review-card__body-text--clamped'
        }
      >
        {text}
      </p>
      {overflows && (
        <button
          type="button"
          className="home-review-card__more"
          onClick={(e) => {
            e.stopPropagation()
            setExpanded(true)
          }}
        >
          more
        </button>
      )}
    </div>
  )
}

/**
 * ActionRow — one quiet row inside the box, under a hairline: heart,
 * replies, Backlog. Flat buttons, icon + count, each a 44px tap area. A count
 * of zero shows the icon alone.
 *
 * `layout="talk"` is the Pulse card's foot: `lead` (the reply bar) takes the
 * comment button's place, with the heart and Backlog beside it. Those two sit
 * in slots of a set width, so a count arriving never moves the bar.
 *
 * `backlogGame` (null on your own posts) adds the Backlog button;
 * `backlogSaveTarget` is { type, id } for its count. The same row, with the
 * same classes, sits inside the review card and every Pulse box.
 */
export function ActionRow({
  likeActive,
  likeInteractive,
  likeCount,
  commentCount,
  onLike,
  onComment,
  backlogGame,
  backlogSaveTarget = null,
  layout = 'default',
  lead = null,
}) {
  const { reduced } = useMotionPreference()

  // The heart's burst (spring, ring, sparks) plays only when a like turns ON
  // from a tap on this button. A tap on a heart that is off "arms" the burst;
  // the burst plays when likeActive then goes false -> true within
  // TAP_WINDOW_MS. A like that arrives any other way (the card loading, a
  // sync, a refetch, a rollback) was never armed, so nothing plays. Your own
  // hearts are inert and cannot be tapped.
  const burstArmedAtRef = useRef(0)
  // Any tap on the heart (like or unlike) stamps this, so the count rolls for
  // your tap's change and for nobody else's.
  const likeTapAtRef = useRef(0)
  const prevLikeActiveRef = useRef(likeActive)
  const burstCountRef = useRef(0)
  const [burstId, setBurstId] = useState(0)

  // Layout effect: the burst is in the same frame as the filled heart, so
  // there is no frame of a plain filled heart before it springs.
  useLayoutEffect(() => {
    const was = prevLikeActiveRef.current
    prevLikeActiveRef.current = likeActive
    if (!likeActive) {
      // Unliked (or still off): any burst in progress is gone this frame.
      burstArmedAtRef.current = 0
      setBurstId(0)
      return
    }
    if (was) return
    const armedAt = burstArmedAtRef.current
    burstArmedAtRef.current = 0
    if (armedAt > 0 && performance.now() - armedAt <= TAP_WINDOW_MS && likeInteractive && !reduced) {
      burstCountRef.current += 1
      setBurstId(burstCountRef.current)
    }
  }, [likeActive, likeInteractive, reduced])

  // The burst is over by 550ms; take its spans out of the DOM.
  useEffect(() => {
    if (!burstId) return undefined
    const t = window.setTimeout(() => setBurstId(0), 600)
    return () => window.clearTimeout(t)
  }, [burstId])

  const bursting = burstId !== 0 && likeActive

  const likeClass = [
    'home-review-card__fb',
    'home-review-card__fb--like',
    likeActive && likeInteractive ? 'home-review-card__fb--like-active' : '',
    !likeInteractive ? 'home-review-card__fb--inert' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const heartIconClass = ['home-review-card__fb-icon', bursting ? 'home-review-card__fb-icon--burst' : '']
    .filter(Boolean)
    .join(' ')

  const likeInner = (
    <>
      <span className={heartIconClass} aria-hidden="true">
        {bursting && (
          <span key={burstId} className="home-review-card__burst">
            <span className="home-review-card__burst-ring" />
            <span className="home-review-card__burst-sparks" />
          </span>
        )}
        {likeActive ? <HiHeart /> : <HiOutlineHeart />}
      </span>
      <RollingCount value={likeCount} tapAt={likeTapAtRef.current} className="home-review-card__fb-count" />
    </>
  )

  const likeControl = likeInteractive ? (
    <Pressable
      className={likeClass}
      onClick={(e) => {
        const now = performance.now()
        likeTapAtRef.current = now
        if (!likeActive) burstArmedAtRef.current = now
        onLike(e)
        if (e.detail !== 0) e.currentTarget.blur()
      }}
      aria-pressed={likeActive}
      aria-label={likeActive ? 'Remove reaction' : 'Like'}
    >
      {likeInner}
    </Pressable>
  ) : (
    <span
      className={likeClass}
      aria-disabled="true"
      aria-label={likeCount > 0 ? `${likeCount} reactions` : 'Reactions'}
    >
      {likeInner}
    </span>
  )

  const commentControl = (
    <Pressable
      className="home-review-card__fb home-review-card__fb--comment"
      onClick={(e) => {
        onComment(e)
        if (e.detail !== 0) e.currentTarget.blur()
      }}
      aria-label={commentCount > 0 ? `${commentCount} replies` : 'Reply'}
    >
      <span className="home-review-card__fb-icon" aria-hidden="true">
        <HiOutlineChat />
      </span>
      {commentCount > 0 && <span className="home-review-card__fb-count">{commentCount}</span>}
    </Pressable>
  )

  const backlogControl = backlogGame ? (
    <BacklogPill game={backlogGame} saveTarget={backlogSaveTarget} />
  ) : null

  if (layout === 'talk') {
    return (
      <div className="home-review-card__actions home-review-card__actions--talk">
        {lead}
        <div className="home-review-card__action-slot">{likeControl}</div>
        <div className="home-review-card__action-slot">{backlogControl}</div>
      </div>
    )
  }

  const actionsClass =
    layout === 'pulse'
      ? 'home-review-card__actions home-review-card__actions--pulse'
      : 'home-review-card__actions'

  if (layout === 'pulse') {
    return (
      <div className={actionsClass}>
        <div className="home-review-card__action-slot">{likeControl}</div>
        <div className="home-review-card__action-slot">{commentControl}</div>
        <div className="home-review-card__action-slot">{backlogControl}</div>
      </div>
    )
  }

  return (
    <div className={actionsClass}>
      {likeControl}
      {commentControl}
      {backlogControl}
    </div>
  )
}

const VIEWER_STATUS_LINE = {
  played: 'You played this too',
  currently: "You're playing this too",
  want: 'In your Backlog',
}

/**
 * "You played this too" — the viewer's own library status for the game on
 * someone else's card. Nothing for 'dropped', no status, or your own card.
 */
export function ViewerStatusLine({ gameId, isOwn }) {
  const status = useViewerGameStatus(isOwn ? null : gameId)
  const text = VIEWER_STATUS_LINE[status]
  if (!text) return null
  return (
    <p className="home-review-card__viewer-status">
      <Check size={12} strokeWidth={2.4} aria-hidden="true" />
      {text}
    </p>
  )
}

/**
 * GameZone — the card's lead. Cover + game title (the most prominent
 * text on the card) + whichever content zone the event type calls for,
 * stacked directly beneath the title:
 *
 *   rated (no body)  — large stars + the numeric score
 *   reviewed         — small stars (the body carries the weight below)
 *   listed / added   — the destination-list pill
 *   status events    — a status pill (Finished · 4h, Backlogged, …)
 *   listed / created — a cover mosaic in place of the game cover, with
 *                      the list name as the title (no specific game)
 *
 * Deliberately flat: no background, border, or radius of its own, so
 * the card keeps exactly one surface.
 */
function GameZone({
  item,
  img,
  ratingOnly,
  listName,
  listGameCount,
  listPreview,
  onGameClick,
  onListClick,
  coverPriority,
}) {
  const handleImgError = (e) => {
    e.target.src = COVER_FALLBACK
  }

  if (item.type === 'listed' && item.listKind === 'created') {
    return (
      <Pressable
        as="div"
        className="home-review-card__game"
        onClick={onListClick}
        aria-label={`View ${listName || 'list'}`}
      >
        <span className="home-review-card__cover home-review-card__cover--art" aria-hidden="true">
          {listPreview ? (
            <ListArt list={listPreview} size={LIST_CREATED_ART_PX} eager={coverPriority?.loading === 'eager'} />
          ) : (
            <ListIcon size={18} />
          )}
        </span>
        <span className="home-review-card__game-meta">
          <span className="home-review-card__game-title">{listName || 'a list'}</span>
          {listGameCount != null && (
            <span className="home-review-card__pill home-review-card__pill--list">
              <ListIcon size={12} aria-hidden="true" />
              {listGameCount} game{listGameCount === 1 ? '' : 's'}
            </span>
          )}
        </span>
      </Pressable>
    )
  }

  if (!item.game) return null

  // Any rating renders large stars in the header, regardless of event
  // type — only 'reviewed'/'rated' (from `reviews`) and 'finished' (via
  // _attachFinishedRatings) ever carry a `rating`, so this is exactly
  // the FULL-card population (see communityService.pulseItemHasOpinion).
  const showRating = item.rating != null
  // The stored rating is 0.5–5.0; the same value on the 10-point scale is
  // exactly rating × 2 — a rescale of real data, not a second metric.
  const score = showRating ? Math.round(Number(item.rating) * 20) / 10 : null
  const statusLabel = statusPillLabel(item)
  const trackerStatus = TRACKER_STATUS_BY_TYPE[item.type]
  const isListAdd = item.type === 'listed' && item.listKind !== 'created'

  return (
    <div className="home-review-card__game">
      <img
        src={img}
        className="home-review-card__cover"
        alt=""
        width={48}
        height={72}
        onClick={onGameClick}
        onError={handleImgError}
        {...coverPriority}
      />
      <span className="home-review-card__game-meta">
        <button
          type="button"
          className="home-review-card__game-title"
          onClick={onGameClick}
        >
          <span className="home-review-card__game-title-text">{item.game.title}</span>
        </button>

        {showRating && (
          <span className="home-review-card__rating">
            <StarRatingDisplay rating={item.rating} size={14} />
            {ratingOnly && <span className="home-review-card__score">{score} / 10</span>}
          </span>
        )}

        {isListAdd && listName && (
          <span className="home-review-card__pill home-review-card__pill--list">
            <ListIcon size={12} aria-hidden="true" />
            {listName}
            {listGameCount != null && ` \u00b7 ${listGameCount} games`}
          </span>
        )}

        {statusLabel && trackerStatus && (
          <StatusChip
            variant="pill"
            status={trackerStatus}
            label={statusLabel}
            icon={item.type === 'backlogged' || item.type === 'finished' ? (
              <HiCheck aria-hidden="true" />
            ) : null}
          />
        )}

        {statusLabel && !trackerStatus && (
          <span className="home-review-card__pill home-review-card__pill--status">
            {statusLabel}
          </span>
        )}
      </span>
    </div>
  )
}

/**
 * HomeReviewCard — "The pulse"'s per-item card. Renders every unified
 * activity type communityService.getHomeFeed returns — 'reviewed' /
 * 'rated' (from `reviews`) plus 'started' / 'finished' / 'listed' /
 * 'played' / 'backlogged' / 'favorited' (from `activity_events`, for
 * both the viewer and everyone else — see getHomeFeed's doc comment) —
 * through the same content-forward, top-to-bottom shape:
 *
 *   A. GAME ZONE — cover + game title (the largest text on the card) +
 *      the type's content zone (large stars + score, list pill, status
 *      pill). Flat, no inner surface. See <GameZone/>.
 *   B. BODY — the review text at full card width, its own line height,
 *      free to grow. Clamped only at 6 lines with an inline "more" that
 *      expands in place. Absent entirely for types with no text, so a
 *      bare rating is a genuinely short card. See <ExpandableBody/>.
 *      Tap routes to the review's own detail (`/review/:id`) when one
 *      exists, else `/game/:id` — see goToBody.
 *   C. FOOTER — the byline (small avatar + username + the type-colored
 *      verb + compact timestamp).
 *   D. ACTIONS — heart, replies, Backlog in one quiet row inside the
 *      card, under a hairline. See <ActionRow/>.
 *
 * Card height follows content: nothing is fixed-height and nothing
 * reserves space for a zone the event doesn't have.
 *
 * Tap targets: header (cover or title) -> `/game/:id`; actor (avatar
 * or name) -> their profile; body -> the review's own detail, else
 * `/game/:id`; comment icon -> the comment thread. There is no
 * whole-card fallback tap target — every zone routes somewhere
 * specific, or (stars/pills) nowhere.
 *
 * Every type renders inside the identical <ReviewCardShell/> — one
 * surface, one hairline border, one radius/padding — with a 3px left
 * accent bar colored by event type (green = review/rating, purple =
 * list-add, cobalt = every other status event). The shell's shared
 * `--section-gap` is tightened with scoped `.home-review-card`-only
 * overrides in HomeReviewCard.css rather than being changed globally,
 * since that token is also used by other, out-of-scope surfaces
 * (GameDetail, Profile, RecentActivityCard, etc.).
 *
 * Likes: 'reviewed'/'rated' use `review_likes` (via useLikeState); every
 * other type uses the generic cross-surface `reactions` table (via
 * useReactions, target_type: 'activity') — both feed the same heart.
 * Comments: `review_comments` is polymorphic (review_id OR
 * activity_event_id, exactly one set — see commentService.js) so every
 * type gets a real, counted comment affordance routed to the matching
 * thread page (see goToReply).
 *
 * Own cards (`item.isOwn`): "You" replaces the author name in the
 * byline. Review hearts stay tappable (same toggle as the review
 * page). Non-review activity hearts stay read-only on own cards.
 * The comment affordance is untouched by `isOwn`.
 *
 * @param {{ item: object }} props  See communityService.getHomeFeed's
 *   doc comment for the full item shape. Non-review types add: listId,
 *   listKind? ('created'|'added'), listName?, listGameCount?,
 *   reactionTargetId, durationSeconds? (all
 *   optional/omitted rather than fabricated).
 */
export default function HomeReviewCard({
  item,
  linkToThread = true,
  onCommentClick,
  likedBy,
  coverPriority = { loading: 'lazy', decoding: 'async' },
}) {
  const navigate = useNavigate()
  const isReviewType = REVIEW_TYPES.has(item.type)
  const likeState = useLikeState(isReviewType ? item.id : null)
  const eventReactions = useReactions('activity', item.reactionTargetId)
  // Guards the review_likes path against a double-tap firing a second
  // like/unlike write before the first resolves. The activity-reactions
  // path (eventReactions.toggle) is guarded inside useReactions itself.
  const likeInFlightRef = useRef(false)

  const listPreview = useListPreview(item.type === 'listed' ? item.listId : null)
  const listName = item.listName || listPreview?.name || null
  const listGameCount = item.listGameCount ?? listPreview?.gameCount ?? null

  const when = formatActivityDate(item.createdAt, { pulse: true })
  const body = (item.body || '').trim()
  // A rating with no review text renders as the shorter rating-only
  // layout — cover grows, stars render large, since the rating IS the
  // whole content. Not gated to isReviewType: a rated 'finished' item
  // (rating attached via _attachFinishedRatings, no body of its own)
  // reads the same way.
  const ratingOnly = !body && item.rating != null
  // 44x60 (or 56x76 when rating-only) cover — sized down from the full
  // t_cover_big the game data carries, not requested at that size.
  const img = item.game?.image
    ? getSizedImageUrl(item.game.image, 48)
    : COVER_FALLBACK
  const displayedLikeCount = likeState.count || item.likeCount || 0

  const eventReaction = eventReactions.reactions.find((r) => r.emoji === EVENT_REACTION_EMOJI)
  const eventReacted = eventReaction?.reacted || false
  const eventCount = eventReaction?.count || 0

  const heartCount = isReviewType ? displayedLikeCount : eventCount
  const heartActive = isReviewType ? likeState.liked : eventReacted

  // The list-add cover — the destination list's own cover, so the card
  // shows what the game was added *to*. Omitted when the preview read
  // returned nothing rather than padded with placeholders.
  const isListAdd = item.type === 'listed' && item.listKind !== 'created'
  const showListArt = isListAdd && listPreview != null

  const goToAuthor = (e) => {
    e.stopPropagation()
    const { username, id } = item.author
    if (username) navigate(`/user/${encodeURIComponent(username)}`)
    else if (id) navigate(`/user/id/${encodeURIComponent(id)}`)
  }

  const goToGame = (e) => {
    e?.stopPropagation?.()
    if (!item.game) return
    navigate(`/game/${item.game.id}`, { state: getGameNavStub(item.game) })
  }

  const goToList = (e) => {
    e?.stopPropagation?.()
    if (item.listId) navigate(`/list/${item.listId}`)
  }

  // Reviews/ratings route to the existing review-comments thread (same
  // destination ReviewCard.jsx's comment action uses); every other
  // type routes to the equivalent thread keyed by the activity_events
  // row id instead (item.id IS that row's id for non-review items —
  // see communityService._homeFeedItemFromEventRow).
  const goToReply = (e) => {
    e?.stopPropagation?.()
    if (isReviewType) navigate(`/reviews/${item.id}/comments`)
    else navigate(`/activity/${item.id}/comments`)
  }

  const handleComment = (e) => {
    e?.stopPropagation?.()
    if (onCommentClick) {
      onCommentClick()
      return
    }
    goToReply(e)
  }

  // Tapping the body: a review/rating has its own detail page distinct
  // from its comment thread (see App.jsx's /review/:id route); no other
  // event type has one, so those fall back to the game page instead of
  // fabricating a destination. Scoped to `linkToThread` (the Home-feed
  // context) — ReviewComments.jsx renders this same component with
  // linkToThread=false while already showing that exact detail, where
  // tapping the body to navigate to itself would be a dead loop.
  const goToBody = (e) => {
    e?.stopPropagation?.()
    if (isReviewType) navigate(`/review/${item.id}`)
    else goToGame(e)
  }

  const handleReviewReact = async (e) => {
    e.stopPropagation()
    if (likeInFlightRef.current) return
    likeInFlightRef.current = true

    const prev = likeState
    const wasLiked = prev.liked
    if (!wasLiked) hapticImpact('Light')
    publishLikeState(item.id, {
      liked: !wasLiked,
      count: wasLiked ? Math.max(0, prev.count - 1) : prev.count + 1,
    })
    try {
      if (wasLiked) await unlikeReview(item.id)
      else await likeReview(item.id)
    } catch (err) {
      publishLikeState(item.id, prev)
      showToast(wasLiked ? "Couldn't unreact" : "Couldn't react", 'error', null, null, null, {
        sub: err?.message || 'Try again',
      })
    } finally {
      likeInFlightRef.current = false
    }
  }

  const handleHeartClick = (e) => {
    if (isReviewType) handleReviewReact(e)
    else {
      e.stopPropagation()
      eventReactions.toggle(EVENT_REACTION_EMOJI)
    }
  }

  return (
    <ReviewCardShell
      className={`home-review-card home-review-card--${item.type}${
        ratingOnly ? ' home-review-card--rating-only' : ''
      }`}
    >
      {/* A — GAME ZONE: cover + title + the type's content zone. */}
      <GameZone
        item={item}
        img={img}
        ratingOnly={ratingOnly}
        listName={listName}
        listGameCount={listGameCount}
        listPreview={listPreview}
        onGameClick={goToGame}
        onListClick={goToList}
        coverPriority={coverPriority}
      />

      {showListArt && (
        <Pressable
          as="div"
          className="home-review-card__mosaic"
          onClick={goToList}
          aria-label={`View ${listName || 'list'}`}
        >
          <ListArt list={listPreview} size={LIST_ART_PX} />
        </Pressable>
      )}

      {/* B — BODY: full width, expands to fit, clamps at 6 lines. Tap
          routes to the review's own detail (else /game/:id) — only
          wired in the Home-feed context (linkToThread), see goToBody. */}
      {body && <ExpandableBody text={body} onClick={linkToThread ? goToBody : undefined} />}

      <div className="home-review-card__footer">
        <div className="home-review-card__byline">
          <button
            type="button"
            className="home-review-card__avatar-btn"
            onClick={goToAuthor}
            tabIndex={-1}
            aria-hidden="true"
          >
            <Avatar user={item.author} size="xs" />
          </button>
          <button type="button" className="home-review-card__author-name" onClick={goToAuthor}>
            {item.isOwn ? 'You' : item.author.displayName}
          </button>
          {!item.isOwn && <PlusBadge active={item.author.plusActive} />}
          {!item.isOwn && <StreakFlair milestoneDays={item.author.highestStreakMilestone} />}
          <span className="home-review-card__verb">{bylineVerb(item)}</span>
          <span className="home-review-card__dot" aria-hidden="true">
            {'\u00b7'}
          </span>
          <span className="home-review-card__time">{when}</span>
        </div>
      </div>

      <LikedBy total={likedBy?.total} likers={likedBy?.likers} />

      <ViewerStatusLine gameId={item.game?.id} isOwn={item.isOwn} />

      <ActionRow
        likeActive={heartActive}
        likeInteractive={!item.isOwn}
        likeCount={heartCount}
        commentCount={item.commentCount}
        onLike={handleHeartClick}
        onComment={handleComment}
        backlogGame={!item.isOwn ? item.game : null}
        backlogSaveTarget={!item.isOwn ? pulseSaveTarget(item) : null}
      />
    </ReviewCardShell>
  )
}
