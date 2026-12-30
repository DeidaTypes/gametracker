import React, { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { useParams, useNavigate, useSearchParams, useLocation } from 'react-router-dom'
import { PenLine } from 'lucide-react'
import { LuInfo } from 'react-icons/lu'
import { getGameById } from '../services/igdb'
import { getDominantColor, peekDominantColor, getGameSwatches } from '../services/colorExtract'
import { useGameColor } from '../contexts/GameColorContext'
import { useTransitionComplete } from '../components/PageTransition'
import { runAfterSlide } from '../motion/xMotion'
import TopReviewsCard, { pickTopReviewRows } from '../components/reviews/TopReviewsCard'
import { STATUS_TILES } from '../components/AddToListButton'
import StatusChip, { STATUS_META } from '../components/StatusChip'
import SharedCover, { getRecentCoverImage } from '../components/SharedCover'
import RatingDistributionSheet from '../components/RatingDistributionSheet'
import TimeToBeatSheet from '../components/TimeToBeatSheet'
import GameInfoSheet from '../components/GameInfoSheet'
import SimilarGamesRow from '../components/SimilarGamesRow'
import ReservedSlot from '../components/ReservedSlot'
import WhereToBuy from '../components/WhereToBuy'
import { Arrive } from '../components/motion/ContentSwap'
import { getSizedImageUrl } from '../services/imageUtils'
import { getReviewsForGame, getRatingDistributionForGame, getCachedUserReviews } from '../services/reviewService'
import { getCirclePulseForGame, getFollowedRatingsForGame } from '../services/communityService'
import { prefetchLikeStatesForReviews } from '../hooks/useLikeState'
import { getCommentCountsForReviews } from '../services/commentService'
import { useAuth } from '../contexts/AuthContext'
import { addViewedGame } from '../services/userPreferences'
import { getGameStatus, setGameStatus, getLastLibraryError } from '../services/libraryService'
import { getGameNavStub } from '../utils/gameNavStub'
import { completeGameWithRating } from '../services/completionService'
import { COVER_FALLBACK } from '../utils/coverFallback'
import { shouldShowCount } from '../utils/formatSocialCount'
import { hapticSuccess } from '../utils/haptics'
import { maybeOpenRateItSheet } from '../services/ratePrompt'
import { getCurrentCelebration } from '../services/celebrationService'
import { getCachedTimeToBeatSync, getTimeToBeat, isPlausibleTimeToBeat } from '../services/timeToBeatService'
import { getManualSessionsForGame } from '../services/sessionService'
import { getTotalHoursForGame } from '../services/hoursService'
import ActionSheet from '../components/ActionSheet'
import JournalEntryModal from '../components/JournalEntryModal'
import { openReviewComposer as openReviewBox } from '../components/composer/ComposerHost'
import ShareMenu from '../components/ShareMenu'
import Avatar from '../components/Avatar'
import { showToast } from '../components/Toast'
import { APP_RESUMED_EVENT, isLongAbsence } from '../hooks/useAppResume'
import { getSWR, peekSWR } from '../services/swrCache'
import { GAME_TTL_MS, gameKey, peekWarmGame } from '../services/gameWarm'
import { useCachedResource } from '../hooks/useCachedResource'
import GameDetailQuestionsRow from '../components/GameDetailQuestionsRow'
import GameDetailPostsRow from '../components/GameDetailPostsRow'
import PullToRefresh from '../components/PullToRefresh'
import { qaGame, qaGameKey } from '../services/qaService'
import { POSTS_UPDATED_EVENT, postsGameSummary } from '../services/postService'

/**
 * Game metadata from IGDB barely changes, so it is held longer than the
 * social data on the same page (reviews, ratings, pulse) which is
 * deliberately left uncached and always current.
 */
import './GameDetail.css'

// Display-only, shorter labels for the status tile grid below the title.
// STATUS_TILES.label itself is left untouched — it still drives the fuller
// wording used inside AddToListButton's bottom sheet.
const GD_STATUS_LABELS = {
  want: STATUS_META.want.label,
  currently: 'Playing',
  played: STATUS_META.played.label,
  dropped: STATUS_META.dropped.label,
}

// ── Dominant-color helpers ──────────────────────────────────────────────────
// Relative luminance per WCAG 2.1 (linearised sRGB)
function getLuminance(r, g, b) {
  const lin = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

// If the extracted swatch is near-black (dark game covers like XCOM 2) use a
// slightly-lifted navy so the gradient doesn't disappear into the background.
function getEffectiveColor(color) {
  if (!color) return null
  const { r, g, b } = color
  if (getLuminance(r, g, b) < 0.15) {
    // ~6% lightness lift over --color-bg-primary (#0C1322 ≈ HSL 220,57%,9%)
    return { r: 24, g: 42, b: 70 }
  }
  return { r, g, b }
}

// "45m", "1.5h", "6h", "38h" — the header's played tag.
function formatPlayedTime(hours) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`
  if (hours < 10) return `${Math.round(hours * 10) / 10}h`
  return `${Math.round(hours)}h`
}

// "999", "1.2k", "12k". Rounds down so a count is never overstated.
function formatCompactCount(n) {
  if (n >= 10000) return `${Math.floor(n / 1000)}k`
  if (n >= 1000) return `${Math.floor(n / 100) / 10}k`
  return String(n)
}

function formatToBeatHours(seconds) {
  const h = Math.round(seconds / 3600)
  return h < 1 ? '<1h' : `${h}h`
}

function socialHasCircle(social) {
  if (!social) return false
  const pulse = social.circlePulse
  const pulseRows =
    !!pulse && ((pulse.activePresence?.length || 0) > 0 || pulse.circleRank != null)
  const people = (social.followedRatings?.followers?.length || 0) > 0
  return pulseRows || people
}

/**
 * Your Circle card. Rendered in its normal slot when that slot was known
 * before paint (or is still below the fold), and at the end of the page
 * when inserting it would push something the user can already see.
 */
function GameCircle({ circlePulse, followedPeople }) {
  return (
    <>
      <div className="gd-divider" />
      <div className="gd-section">
        <p className="gd-section-label">Your Circle</p>
        <div className="gd-pulse-card">
          {circlePulse && circlePulse.activePresence.length > 0 && (
            <div className="gd-pulse-row">
              <div className="gd-pulse-live-dot" aria-hidden="true" />
              <div className="gd-pulse-avatars" aria-hidden="true">
                {circlePulse.activePresence.slice(0, 5).map((p) => (
                  <Avatar
                    key={p.userId}
                    user={p}
                    size="xs"
                    className="gd-pulse-avatar"
                  />
                ))}
                {circlePulse.activePresence.length > 5 && (
                  <div className="gd-pulse-avatar-overflow">
                    +{circlePulse.activePresence.length - 5}
                  </div>
                )}
              </div>
              <p className="gd-pulse-label">
                {circlePulse.activePresence.length === 1
                  ? `${circlePulse.activePresence[0].displayName} is playing`
                  : shouldShowCount(circlePulse.activePresence.length)
                    ? `${circlePulse.activePresence.length} friends playing now`
                    : 'Friends playing now'}
              </p>
            </div>
          )}

          {circlePulse && circlePulse.circleRank != null && (
            <div className="gd-pulse-row">
              <div className="gd-pulse-icon" aria-hidden="true">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="18 15 12 9 6 15" />
                </svg>
              </div>
              <p className="gd-pulse-label">
                <span className="gd-pulse-rank-num">#{circlePulse.circleRank}</span>
                {' '}in your circle
              </p>
              <span className="gd-pulse-sub">of {circlePulse.circleTotalGames}</span>
            </div>
          )}

          {followedPeople.length > 0 && (
            <>
              <p className="gd-circle-sub">People you follow</p>
              {followedPeople.map((f) => (
                <div key={f.userId} className="gd-circle-person">
                  <Avatar
                    user={f}
                    size="sm"
                    className="gd-circle-person__avatar"
                  />
                  <span className="gd-circle-person__name">{f.displayName}</span>
                  <span
                    className="gd-circle-person__rating"
                    aria-label={`Rated ${f.rating.toFixed(1)} out of 5`}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                    </svg>
                    {f.rating.toFixed(1)}
                  </span>
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </>
  )
}

// ── Review shape adapter ───────────────────────────────────────────────────
// Maps a raw Supabase review row (joined with users) into the canonical
// ReviewCard prop shape expected by src/components/ReviewCard.jsx.
function toReviewCardShape(row, game, likeCounts, commentCounts) {
  return {
    id: row.id,
    // Keep user_id on the shape so callers can derive isOwn without
    // additional lookups.
    userId: row.user_id,
    game: {
      id: String(row.igdb_game_id || game?.id || ''),
      name: row.game_title || game?.title || 'Unknown Game',
      coverUrl: row.game_image || game?.image || '',
      developer: game?.developers?.[0] || '',
    },
    author: {
      username: row.users?.username || null,
      displayName: row.users?.display_name || 'Anonymous',
      userId: row.user_id,
      avatarUrl: row.users?.avatar_url || '',
      highestStreakMilestone: row.users?.highest_streak_milestone ?? null,
      plusActive: row.users?.plus_active === true,
    },
    title: null,
    body: row.body || '',
    rating: Number(row.rating) || 0,
    hoursPlayed: Number(row.hours_played) || 0,
    liked: !!row.liked,
    hasSpoilers: !!row.has_spoilers,
    vibeStamp: row.vibe_stamp || null,
    lifeContext: row.life_context || null,
    likeCount: likeCounts?.get(row.id) || 0,
    commentCount: commentCounts?.get(row.id) || 0,
    createdAt: row.created_at,
  }
}

const EMPTY_LIKE_COUNTS = new Map()

async function loadGameSocial(gameId) {
  const reviews = await getReviewsForGame(gameId)
  const ids = reviews.map((r) => r.id)
  const [likeCounts, commentCounts, ratingDist, circlePulse, followedRatings] = await Promise.all([
    prefetchLikeStatesForReviews(ids).catch((err) => {
      console.error('[gameDetail] like/comment count prefetch failed:', err)
      return new Map()
    }),
    getCommentCountsForReviews(ids).catch((err) => {
      console.error('[gameDetail] like/comment count prefetch failed:', err)
      return new Map()
    }),
    getRatingDistributionForGame(gameId),
    getCirclePulseForGame(gameId).catch(() => null),
    getFollowedRatingsForGame(gameId).catch((err) => {
      console.error('[gameDetail] failed to load followed ratings:', err)
      return { average: null, count: 0, followers: [] }
    }),
  ])
  return { reviews, likeCounts, commentCounts, ratingDist, circlePulse, followedRatings }
}

function GameDetail() {
  const { gameId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const targetReviewId = searchParams.get('review')
  const { user } = useAuth()
  // perf: gates every non-critical mount effect below (social bundle,
  // color extraction, SimilarGamesRow) so none of it competes with the
  // page's own 220ms entrance tween for the main thread — see
  // useTransitionComplete's docstring in PageTransition.jsx. Resolves
  // immediately when motion is reduced (there's no tween to wait for).
  const transitionComplete = useTransitionComplete()
  // Source cover image for the shared-element flight. Comes either from
  // the navigation state (if the caller passed it) or from a small
  // module-level cache of the most recently rendered cover for this
  // gameId. Used as the hero img src until the higher-res IGDB
  // cover_big has loaded — keeps the flight target from being empty.
  const placeholderCover =
    location.state?.coverImage || getRecentCoverImage(gameId)
  // Seed from the shared cache so reopening a game the user just backed out
  // of renders the hero, title and metadata immediately rather than showing
  // a skeleton while we re-confirm details that have not changed.
  // …or from the copy read ahead while its cover was on screen (gameWarm.js).
  const cachedGame = peekSWR(gameKey(gameId)) ?? peekWarmGame(gameId)
  // The "game stub" — title, year, developer, cover — that whichever grid/
  // card/row the user just tapped already had on screen and passed through
  // via router state (see src/utils/gameNavStub.js). getGameNavStub() safely
  // omits whatever field a given caller doesn't have, so this is built as
  // long as there's *anything* to seed with (a title, a coverImage on
  // location.state, or a cached cover from a prior visit) — it no longer
  // requires a title specifically. Callers that only pass `coverImage` (or
  // nothing at all, relying on the recent-cover cache) used to fall through
  // to a "cover-only" skeleton branch built for the old centered hero — that
  // branch rendered the cover inside .gd-hero with no title-section, no
  // status tiles, no About/reviews below, and never fell through to the
  // real headrow layout. That branch has been removed; this partial stub
  // now flows straight into the real render below (see the headrow hero at
  // .gd-title-section), with a skeleton title shown wherever the caller
  // didn't have one yet. Every field a full IGDB game exposes gets a safe
  // empty default here so downstream reads like `game.developers.length`
  // never crash on a partially-known game.
  const navSeed = getGameNavStub(location.state)
  // Always a shell, even when the caller passed nothing (a notification).
  // The real headrow renders on the first frame with reserved subtitle and
  // tag rows; a missing title shimmers in place instead of a separate
  // skeleton page that would swap the whole layout when the game arrives.
  const navStub = {
    id: gameId,
    title: navSeed.title || null,
    year: navSeed.year ?? null,
    image: navSeed.coverImage || placeholderCover || null,
    developers: navSeed.developer ? [navSeed.developer] : [],
    publishers: [],
    genres: [],
    genreIds: [],
    themes: [],
    themeIds: [],
    platforms: [],
    screenshots: [],
    description: null,
    rating: navSeed.ratingAverage ?? null,
  }
  const [game, setGame] = useState(cachedGame ?? navStub)
  const [loading, setLoading] = useState(cachedGame === undefined)
  const [error, setError] = useState(null)
  // Social block — one session cache entry. A warm peek paints reviews,
  // the rating distribution, circle pulse, and followed ratings on the
  // first frame. A cold read starts with the page, not after it has landed:
  // the request costs the slide nothing, and what it brings back is held
  // until the landing (socialPaint below).
  const socialKey = gameId ? `game:social:${gameId}` : null
  const loadSocial = useCallback(() => loadGameSocial(gameId), [gameId])
  const { data: social, error: socialError, refresh: refreshSocial } = useCachedResource(socialKey, loadSocial, {
    enabled: !!gameId,
  })
  // The hook applies a cold payload as soon as it arrives, which can be
  // while the page is still sliding. Paint from this copy instead: a warm
  // peek is in state before the first frame, and anything that arrives
  // later waits until the slide has finished.
  const [socialPaint, setSocialPaint] = useState(() =>
    socialKey ? peekSWR(socialKey) : undefined
  )
  const socialKeySeen = useRef(socialKey)
  if (socialKeySeen.current !== socialKey) {
    socialKeySeen.current = socialKey
    setSocialPaint(socialKey ? peekSWR(socialKey) : undefined)
  }
  useEffect(() => {
    if (social === undefined) return undefined
    let alive = true
    runAfterSlide(() => {
      if (alive) setSocialPaint(social)
    }, { placeholder: false })
    return () => { alive = false }
  }, [social])
  const qaPreviewKey = gameId ? qaGameKey(gameId, 'answered', 'helpful') : null
  const loadQaPreview = useCallback(
    () => qaGame(gameId, { filter: 'answered', sort: 'helpful', limit: 1 }),
    [gameId]
  )
  const { data: qaPreview, refresh: refreshQaPreview } = useCachedResource(
    qaPreviewKey,
    loadQaPreview,
    { enabled: !!gameId }
  )
  const qaHeader = qaPreview?.header
  const qaCountsReady = qaPreview !== undefined
  // Posts row — { count, openPolls }. Read with the page, like Questions. A
  // failed read leaves
  // the row's line blank; the row still opens the posts page.
  const postsSummaryKey = gameId ? `game:posts-summary:${gameId}` : null
  const loadPostsSummary = useCallback(() => postsGameSummary(gameId), [gameId])
  const { data: postsSummary, refresh: refreshPostsSummary } = useCachedResource(
    postsSummaryKey,
    loadPostsSummary,
    { enabled: !!gameId }
  )
  const postsCountsReady = postsSummary !== undefined
  const reviews = socialPaint?.reviews ?? []
  const reviewLikeCounts = socialPaint?.likeCounts ?? EMPTY_LIKE_COUNTS
  const reviewCommentCounts = socialPaint?.commentCounts ?? EMPTY_LIKE_COUNTS
  const ratingDist = socialPaint?.ratingDist ?? null
  const [status, setStatus] = useState(null)
  // Known already when the game was read ahead or opened before: the wash is
  // then on the first frame instead of arriving after the landing.
  const [dominantColor, setDominantColor] = useState(
    () => peekDominantColor(cachedGame?.image) ?? null
  )
  // The resolved (real IGDB, not stub) cover URL, set once getGameById
  // settles. Color extraction keys off this rather than `game.image`
  // directly so it never runs against the nav-stub placeholder — same
  // "needs the resolved cover" requirement the old inline code had.
  const [resolvedImage, setResolvedImage] = useState(cachedGame?.image ?? null)
  // The blurred hero keeps the first cover it painted. Swapping it for the
  // same cover at another size, when the full record lands, blanked the top
  // of the page for the frames the new file took to decode.
  const heroBlurSrc = useRef(null)
  if (!heroBlurSrc.current && game.image) heroBlurSrc.current = game.image
  const { setSwatches: setGlobalSwatches } = useGameColor()
  const [lightboxSrc, setLightboxSrc] = useState(null)
  const circlePulse = socialPaint?.circlePulse ?? null
  // Followed users who rated this game — the "People you follow" rows inside
  // the Your Circle card. Nothing renders when no one followed has rated it.
  const followedRatings = socialPaint?.followedRatings ?? null
  const statusChangeInFlight = useRef(false)
  const reviewScrollAttempted = useRef(false)

  const [ttb, setTtb] = useState(() => {
    const cached = getCachedTimeToBeatSync(gameId)
    return cached === undefined ? null : cached
  })
  // Time-to-beat arrives on its own request. A value already in the
  // memory/localStorage cache is on the first frame; only a miss stays pending.
  const [ttbPending, setTtbPending] = useState(
    () => getCachedTimeToBeatSync(gameId) === undefined
  )
  // Subtitle line and tags row keep their height from the first frame.
  // They collapse only after the slide, and only when the status row
  // under them is still below the fold — otherwise a collapse would
  // pull visible content up.
  const [subtitleHold, setSubtitleHold] = useState(true)
  const [tagsHold, setTagsHold] = useState(true)
  const belowHeroRef = useRef(null)
  const circleSlotRef = useRef(null)
  const [circleSpot, setCircleSpot] = useState(() =>
    socialHasCircle(socialKey ? peekSWR(socialKey) : undefined) ? 'slot' : 'undecided'
  )
  const circleKeySeen = useRef(socialKey)
  if (circleKeySeen.current !== socialKey) {
    circleKeySeen.current = socialKey
    setCircleSpot(socialHasCircle(socialKey ? peekSWR(socialKey) : undefined) ? 'slot' : 'undecided')
    setSubtitleHold(true)
    setTagsHold(true)
  }

  const refreshFromStore = useCallback(() => {
    setStatus(getGameStatus(gameId))
  }, [gameId])

  useEffect(() => {
    // perf/exit — getGameById itself is the one thing on this page that is
    // NOT deferred behind the transition (the hero needs it, or already
    // has a stub to render meanwhile), but it's still a network round-trip
    // that can outlive a fast back-navigation. `cancelled` stops its
    // resolution from writing state into a GameDetail that already
    // unmounted — the request itself isn't aborted since the SWR cache
    // benefits from letting it finish for the next visit.
    let cancelled = false

    async function fetchGame() {
      let placeholder = false
      try {
        const warm = peekSWR(gameKey(gameId)) ?? peekWarmGame(gameId)
        // A warm game revalidates behind the already-rendered page; only a
        // cold one is allowed to blank the screen out to a skeleton.
        if (warm === undefined) setLoading(true)
        setError(null)
        // Captured before the request resolves — getSWR writes the cache,
        // so a peek afterwards would always look warm.
        placeholder = warm === undefined && !navStub

        // A copy read ahead becomes this page's cache entry; no request.
        const gameData = await getSWR(gameKey(gameId), async () => peekWarmGame(gameId) ?? getGameById(gameId), {
          ttlMs: GAME_TTL_MS,
        })
        if (cancelled) return
        // A stub or cached hero is already painted. Hold the fuller payload
        // until the slide ends so the page doesn't reflow mid-travel.
        // A cold open with nothing to show applies immediately.
        runAfterSlide(() => {
          if (cancelled) return
          setGame(gameData)
          setResolvedImage(gameData.image)
          addViewedGame(gameId, gameData.title, gameData.image)
          refreshFromStore()
          setLoading(false)
        }, { placeholder })
        if (!placeholder) return
      } catch (err) {
        if (cancelled) return
        console.error('Error fetching game:', err)
        setError('Failed to load game details.')
        setLoading(false)
      } finally {
        if (!cancelled && placeholder) setLoading(false)
      }
    }

    if (gameId) {
      fetchGame()
    }

    return () => { cancelled = true }
  }, [gameId])

  // perf — dominant-color + swatch extraction. Canvas pixel work, purely
  // cosmetic (the poster glow + backdrop tint), and cached after the first
  // run — but that first run is real main-thread work with no reason to
  // compete with the page's own entrance tween, on a warm visit or a cold
  // one. Waits for BOTH the resolved cover (can't extract from nothing)
  // AND the transition to finish (immediately, under reduced motion).
  useEffect(() => {
    if (!resolvedImage || !transitionComplete) return
    let cancelled = false
    getDominantColor(resolvedImage)
      .then((color) => { if (!cancelled) setDominantColor(color) })
      .catch(() => {})
    getGameSwatches(resolvedImage, gameId)
      .then((sw) => { if (!cancelled) setGlobalSwatches(sw) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [resolvedImage, gameId, transitionComplete, setGlobalSwatches])

  useEffect(() => {
    const handleLibraryUpdate = () => {
      if (!statusChangeInFlight.current) {
        refreshFromStore()
      }
    }
    // Refresh the in-page review list after the composer saves a review.
    // ReviewComposer dispatches this event while this page stays mounted.
    const handleReviewAdded = () => {
      refreshSocial().catch(() => {})
      refreshFromStore()
    }
    window.addEventListener('libraryUpdated', handleLibraryUpdate)
    window.addEventListener('storage', handleLibraryUpdate)
    window.addEventListener('reviewAdded', handleReviewAdded)
    return () => {
      window.removeEventListener('libraryUpdated', handleLibraryUpdate)
      window.removeEventListener('storage', handleLibraryUpdate)
      window.removeEventListener('reviewAdded', handleReviewAdded)
    }
  }, [refreshFromStore, refreshSocial])

  // Revert chrome tint when navigating away from this page.
  useEffect(() => {
    return () => {
      setGlobalSwatches(null)
    }
  }, [setGlobalSwatches])

  // Best-effort scroll to a deep-linked review (e.g. from the Explore feed).
  // If the review id isn't present locally (e.g. it was a mock community
  // review), we silently no-op and just leave the user on the game detail
  // page. We try once after reviews have rendered.
  useEffect(() => {
    if (!targetReviewId || reviewScrollAttempted.current) return
    if (loading || reviews.length === 0) return

    reviewScrollAttempted.current = true
    // Defer a frame so the review nodes are mounted before we measure.
    const id = window.requestAnimationFrame(() => {
      const el = document.getElementById(`review-${targetReviewId}`)
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' })
        el.classList.add('gd-review-card--highlight')
      }
    })
    return () => window.cancelAnimationFrame(id)
  }, [targetReviewId, loading, reviews])

  // ── Log session state ─────────────────────────────────────────────────────
  const [sessions, setSessions] = useState([])
  // False until this game's first sessions read settles, so the header
  // tags never draw "no time played" before the real total is known.
  const [sessionsReady, setSessionsReady] = useState(false)
  const [composeSheetOpen, setComposeSheetOpen] = useState(false)
  const [journalModalOpen, setJournalModalOpen] = useState(false)
  const [dmShareOpen, setDmShareOpen] = useState(false)
  const [ratingDistSheetOpen, setRatingDistSheetOpen] = useState(false)
  const [ttbSheetOpen, setTtbSheetOpen] = useState(false)
  const [gameInfoOpen, setGameInfoOpen] = useState(false)

  const refreshSessions = useCallback(async () => {
    const data = await getManualSessionsForGame(gameId).catch(() => [])
    setSessions(data)
  }, [gameId])

  // Time to Beat + this game's play_sessions, for every game regardless
  // of library status. Card and Session History both sum those rows via
  // getTotalHoursForGame — do not re-derive hours here.
  useEffect(() => {
    let cancelled = false
    const cachedTtb = getCachedTimeToBeatSync(gameId)
    if (cachedTtb === undefined) setTtbPending(true)
    else {
      setTtb(cachedTtb)
      setTtbPending(false)
    }
    setSessionsReady(false)
    getTimeToBeat(gameId)
      .catch(() => null)
      .then((b) => {
        if (cancelled) return
        // The row is already reserved. A miss can fill in during the slide;
        // a value already on screen waits so a revalidate doesn't swap mid-travel.
        runAfterSlide(() => {
          if (cancelled) return
          setTtb(b)
          setTtbPending(false)
        }, { placeholder: cachedTtb === undefined })
      })
    getManualSessionsForGame(gameId)
      .catch(() => [])
      .then((data) => {
        if (cancelled) return
        runAfterSlide(() => {
          if (cancelled) return
          setSessions(data || [])
          setSessionsReady(true)
        }, { placeholder: true })
      })
    return () => { cancelled = true }
  }, [gameId])

  // Resume revalidation. Deliberately NOT a re-run of the mount-time
  // fetchGame(): the IGDB metadata it loads (title, cover, summary) can't have
  // changed while we were suspended, and re-running it would flip `loading`
  // back on and flash the skeleton over content the user is looking at. Only
  // the parts other people can move — reviews, ratings, pulse — plus local
  // status and sessions are reloaded.
  useEffect(() => {
    if (!gameId) return undefined
    const onResume = (e) => {
      if (!isLongAbsence(e)) return
      refreshFromStore()
      refreshSocial().catch(() => {})
      refreshQaPreview().catch(() => {})
      refreshPostsSummary().catch(() => {})
      // A failed read must not replace the sessions already on screen.
      getManualSessionsForGame(gameId).then((data) => setSessions(data)).catch(() => {})
    }
    window.addEventListener(APP_RESUMED_EVENT, onResume)
    return () => window.removeEventListener(APP_RESUMED_EVENT, onResume)
  }, [
    gameId,
    refreshFromStore,
    refreshSocial,
    refreshQaPreview,
    refreshPostsSummary,
  ])

  // A post written, edited or deleted (the composer, the posts page, a post
  // page) moves the count and the open polls: re-read them in place.
  useEffect(() => {
    if (!gameId) return undefined
    const onPostsUpdated = () => {
      refreshPostsSummary().catch(() => {})
    }
    window.addEventListener(POSTS_UPDATED_EVENT, onPostsUpdated)
    return () => window.removeEventListener(POSTS_UPDATED_EVENT, onPostsUpdated)
  }, [gameId, refreshPostsSummary])

  const handlePullToRefresh = useCallback(async () => {
    if (!gameId) return
    refreshFromStore()
    const tasks = [
      refreshSocial().catch(() => {}),
      refreshSessions(),
      getTimeToBeat(gameId)
        .catch(() => null)
        .then((b) => {
          setTtb(b)
          setTtbPending(false)
        }),
      getSWR(gameKey(gameId), () => getGameById(gameId), {
        ttlMs: GAME_TTL_MS,
        force: true,
      })
        .then((gameData) => {
          if (!gameData) return
          setGame(gameData)
          setResolvedImage(gameData.image)
          refreshFromStore()
        })
        .catch(() => {}),
    ]
    tasks.push(refreshQaPreview().catch(() => {}))
    tasks.push(refreshPostsSummary().catch(() => {}))
    await Promise.all(tasks)
  }, [
    gameId,
    refreshFromStore,
    refreshSocial,
    refreshQaPreview,
    refreshPostsSummary,
    refreshSessions,
  ])

  // Opens the review box over this page. No navigation: the page keeps its
  // scroll position and refreshes in place when `reviewAdded` fires.
  const openReviewComposer = useCallback((reviewShape) => {
    openReviewBox({ game, gameId, editReview: reviewShape || null })
  }, [gameId, game])

  const openJournalComposer = useCallback(() => {
    setJournalModalOpen(true)
  }, [])

  const openGameQuestions = useCallback(() => {
    navigate(`/qa/game/${gameId}`, { state: { game } })
  }, [navigate, gameId, game])

  const openGamePosts = useCallback(() => {
    navigate(`/game/${gameId}/posts`, { state: { game } })
  }, [navigate, gameId, game])

  // Mirrors AddToListButton's internal handleStatusTap exactly — same
  // store call + same libraryUpdated dispatch — so the inline pills and
  // the sheet stay in sync via the one unchanged status store. 'played'
  // writes immediately (Finish), then the shared Rate it? sheet opens
  // after the celebration closes if this user has no rating.
  const handleStatusPillTap = useCallback((statusKey) => {
    if (!game || status === statusKey) return
    if (statusKey === 'played') {
      completeGameWithRating({ gameId: game.id, game, rating: 0 }).then(({ ok }) => {
        if (!ok) {
          // A quota failure already showed its own distinct, honest toast
          // from saveLibrary() (libraryService.js) — don't stack a second,
          // contradictory "try again" on top of it.
          if (getLastLibraryError()?.code !== 'quota') {
            showToast("Couldn't update that game", 'error', null, null, null, { sub: 'Try again' })
          }
          return
        }
        hapticSuccess()
        refreshFromStore()
        const head = getCurrentCelebration()
        if (!head || String(head.igdbGameId) !== String(game.id)) {
          maybeOpenRateItSheet(game)
        }
      })
      return
    }
    // Light haptic comes from StatusChip on the tap itself.
    const ok = setGameStatus(game.id, statusKey, game)
    refreshFromStore()
    if (!ok) {
      // See the completeGameWithRating branch above — same reasoning.
      if (getLastLibraryError()?.code !== 'quota') {
        showToast("Couldn't update that game", 'error', null, null, null, { sub: 'Try again' })
      }
      return
    }
    window.dispatchEvent(new Event('libraryUpdated'))
  }, [game, status, refreshFromStore])

  const openMoreMenu = () => {
    setDmShareOpen(true)
  }

  // Only the truly-cold path (no SWR cache AND no usable stub — a deep
  // link, or a navigation with no title, no coverImage, and nothing in the
  // recent-cover cache) still gates the whole page on `loading`. The moment
  // `game` is set — whether from cache or from a passed-through stub, full
  // or partial — we fall through to the real return below and render the
  // real headrow hero immediately; `loading` from that point on only
  // affects the sections further down the page that a stub genuinely can't
  // provide (see the screenshots + similar-games gates further down). A caller that only had a cover
  // (no title) no longer has a separate branch here — `navStub` above
  // already builds a partial stub for that case, so it renders through the
  // same real layout as a full stub, just with a skeleton title until
  // getGameById resolves.
  // game.genreIds is built in the same order as game.genres (formatGameDetails),
  // so a chip's id is the id at its index. A length mismatch means the lists
  // can't be trusted to line up, so no chip gets an id rather than a wrong one.
  const genreIdAt = (i) =>
    game?.genreIds?.length === game?.genres?.length ? (game.genreIds[i] ?? null) : null

  // Genre chips and Similar "See all" open the genre by IGDB id. The name
  // rides along in navigation state so the results title is there at once.
  const openGenre = (i) => {
    const id = genreIdAt(i)
    if (id == null) return
    navigate(`/browse/genre-${id}`, { state: { genreName: game.genres[i] } })
  }

  const hasSubtitle = !!(game?.year || game?.developers?.length)
  const totalHours = getTotalHoursForGame(sessions)
  const hasPlayed = sessionsReady && totalHours > 0
  // The rating pill only ever shows Checkpoint's own average, from the
  // rating distribution. An outside score (IGDB) must never stand in for it
  // first, or the number visibly changes once the distribution lands.
  const socialSettled = socialPaint !== undefined || !!socialError
  const distAverage =
    socialPaint && !ratingDist?.error && ratingDist?.average != null && (ratingDist?.totalCount || 0) > 0
      ? Number(ratingDist.average)
      : null
  const ratingAverageShown = distAverage
  const ratingCount = distAverage != null ? (ratingDist?.totalCount || 0) : 0
  const hasRatings = ratingAverageShown != null
  const showRatingCount = hasRatings && shouldShowCount(ratingCount)
  const hasTtb = !ttbPending && isPlausibleTimeToBeat(ttb)
  const mainStorySeconds = hasTtb && ttb.normallySeconds > 0 ? ttb.normallySeconds : null
  const tagsSettled = sessionsReady && !ttbPending && socialSettled
  // Pills arrive together, once, in their final order. Showing them one at
  // a time makes the later ones push the earlier ones sideways.
  const hasAnyTag = tagsSettled && (hasPlayed || hasRatings || hasTtb)
  const circleHasRows =
    !!circlePulse &&
    (circlePulse.activePresence.length > 0 || circlePulse.circleRank != null)
  const followedPeople = followedRatings?.followers?.slice(0, 3) ?? []
  const showCircleCard = circleHasRows || followedPeople.length > 0

  // Empty reserved rows drop only after the slide, and only when the
  // status row under the hero is still below the fold.
  useLayoutEffect(() => {
    if (!transitionComplete || loading || !game) return
    const rect = belowHeroRef.current?.getBoundingClientRect()
    const onScreen = !rect || (rect.top < window.innerHeight && rect.bottom > 0)
    if (onScreen) return
    if (!hasSubtitle) setSubtitleHold(false)
    if (tagsSettled && !hasAnyTag) setTagsHold(false)
  }, [transitionComplete, loading, game, hasSubtitle, tagsSettled, hasAnyTag])

  // Circle was not on the first frame. If its slot is already on screen,
  // appending it there would push Screenshots. Park it at the end instead.
  useLayoutEffect(() => {
    if (circleSpot !== 'undecided' || !showCircleCard) return
    const rect = circleSlotRef.current?.getBoundingClientRect()
    const belowFold = !!rect && rect.top >= window.innerHeight
    setCircleSpot(belowFold ? 'slot' : 'end')
  }, [circleSpot, showCircleCard])

  if (loading && !game) {
    return (
      <div className="game-detail margins-style" aria-hidden="true">
        <div className="gd-sk-hero skeleton" />
        <div className="gd-sk-body">
          <div className="gd-sk-cover skeleton" />
          <div className="gd-sk-title skeleton" />
          <div className="gd-sk-subtitle skeleton" />
          <div className="gd-sk-meta">
            <div className="gd-sk-pill skeleton" />
            <div className="gd-sk-pill skeleton" />
            <div className="gd-sk-pill skeleton" />
          </div>
          <div className="gd-sk-desc skeleton" />
          <div className="gd-sk-desc gd-sk-desc--short skeleton" />
        </div>
      </div>
    )
  }

  // A stub-seeded `game` is enough to keep rendering the real page even if
  // the getGameById fetch that would have filled in the rest fails — the
  // hero the user is looking at is already correct, so an IGDB hiccup
  // shouldn't blow it away in favor of an error screen. Only show the
  // error page when there's truly nothing to show.
  if (error && !game?.title && !game?.image) {
    return (
      <div className="game-detail margins-style">
        <div className="error-container">
          <p>{error || 'Game not found'}</p>
          <button onClick={() => navigate('/')} className="back-button">
            Go Back Home
          </button>
        </div>
      </div>
    )
  }

  const fallbackCover = COVER_FALLBACK

  const subtitleLine = hasSubtitle
    ? [game.year, game.developers[0]].filter(Boolean).join(' · ')
    : ''

  // The viewer's own review for this game. The page's list holds only the 20
  // newest reviews, so on a busy game it can miss theirs: fall back to the
  // viewer's own cached reviews (loaded at sign-in, same row shape).
  const ownReviewRow =
    reviews.find((r) => r.user_id === user?.id) ??
    getCachedUserReviews().find((r) => String(r.igdb_game_id) === String(gameId)) ??
    null
  const myRating = Number(ownReviewRow?.rating) > 0 ? Number(ownReviewRow.rating) : null
  const ownReviewShape = ownReviewRow
    ? toReviewCardShape(ownReviewRow, game, reviewLikeCounts, reviewCommentCounts)
    : null
  // Own entry stays in the card even when the newest-20 list missed it.
  // Nothing is picked until the social block has actually arrived, so a
  // cold load holds a blank row instead of the empty state.
  const shapedReviews = reviews.map((row) =>
    toReviewCardShape(row, game, reviewLikeCounts, reviewCommentCounts)
  )
  const shapedPool =
    ownReviewShape && !shapedReviews.some((row) => row.id === ownReviewShape.id)
      ? [ownReviewShape, ...shapedReviews]
      : shapedReviews
  const topReviewRows = socialPaint ? pickTopReviewRows(shapedPool, user?.id) : []
  const reviewsPending = socialPaint === undefined
  const reviewsEmpty = socialPaint != null && topReviewRows.length === 0

  const effectiveColor = getEffectiveColor(dominantColor)

  // Small poster glow — radial bloom directly behind the cover art
  const glowStyle = effectiveColor
    ? { background: `radial-gradient(ellipse 180px 240px at center, rgba(${effectiveColor.r},${effectiveColor.g},${effectiveColor.b},0.30) 0%, transparent 80%)` }
    : {}

  // Full-bleed backdrop: two gradient layers stacked.
  //   Layer A (color, on top): continuous linear fade 0 → 100% of the 640px height
  //   Layer B (radial vignette): soft bloom centered on the poster at 28% opacity
  // Both fade to transparent so the body's fixed navy gradient shows through with no seam.
  const backdropStyle = effectiveColor ? {
    background: [
      `radial-gradient(ellipse at 50% 200px, rgba(${effectiveColor.r},${effectiveColor.g},${effectiveColor.b},0.28) 0%, transparent 60%)`,
      `linear-gradient(180deg, rgba(${effectiveColor.r},${effectiveColor.g},${effectiveColor.b},0.55) 0%, transparent 100%)`,
    ].join(', '),
  } : {}

  return (
    <PullToRefresh onRefresh={handlePullToRefresh}>
    <div className="game-detail margins-style">

      {/* ── Color gradient backdrop ── Absolutely positioned 0→640px. Two
           stacked layers: dominant color fading out + radial vignette centred
           on the poster. Fades to transparent so the body's fixed navy
           gradient shows through with no seam. pointer-events: none so it
           never blocks taps.

           Paints with the page. The old opacity fade fought the push slide. */}
      <div
        className="gd-color-backdrop"
        style={backdropStyle}
        aria-hidden="true"
      />

      {/* ── Hero Section ── */}
      <div className="gd-hero">
        <div
          className="gd-hero-blur"
          style={{ backgroundImage: `url(${heroBlurSrc.current || ''})` }}
        />
        <div className="gd-hero-overlay" />

        <div className="gd-hero-topbar">
          <button className="gd-glass-btn" onClick={() => navigate(-1)} aria-label="Go back">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <button className="gd-glass-btn" onClick={openMoreMenu} aria-label="More">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="5" r="1" />
              <circle cx="12" cy="12" r="1" />
              <circle cx="12" cy="19" r="1" />
            </svg>
          </button>
        </div>
      </div>

      {/* ── Poster (in hero above) + Title ── */}
      <div className="gd-title-section">
        <div className="gd-hero-cover-wrapper">
          {/* Poster glow — radial dominant-color bloom behind the cover art */}
          <div className="gd-poster-glow" style={glowStyle} aria-hidden="true" />
          <div className="gd-hero-cover">
            <SharedCover gameId={gameId} imageSrc={game.image}>
              <img
                src={getSizedImageUrl(game.image, 96) || game.image || fallbackCover}
                alt={game.title || 'Game cover'}
                width={96}
                height={144}
                loading="eager"
                fetchPriority="high"
                decoding="async"
                onError={(e) => { e.target.src = fallbackCover }}
              />
            </SharedCover>
          </div>
        </div>
        <div className="gd-title-text">
          {/* Callers that navigated in with only a cover (no title in
              router state, and nothing in the recent-cover cache for this
              gameId) seed a partial stub whose `title` is null — shimmer a
              placeholder here rather than rendering an empty <h1> until
              getGameById resolves the real title. */}
          {game.title ? (
            <h1 className="gd-title">{game.title}</h1>
          ) : (
            <span className="gd-title-skel skeleton" aria-hidden="true" />
          )}
          <ReservedSlot open={subtitleHold || hasSubtitle}>
            <Arrive
              ready={!!subtitleLine}
              placeholder={<p className="gd-subtitle">{'\u00a0'}</p>}
            >
              <p className="gd-subtitle">{subtitleLine}</p>
            </Arrive>
          </ReservedSlot>
          <ReservedSlot open={tagsHold || hasAnyTag} className="gd-title-tags-slot">
              <div className="gd-title-tags">
                {tagsSettled && hasPlayed && (
                  <button
                    type="button"
                    className="gd-tag"
                    onClick={() => navigate(`/game/${gameId}/sessions`)}
                    aria-label={`${formatPlayedTime(totalHours)} played. View sessions`}
                  >
                    <span className="gd-tag__pill">
                      {formatPlayedTime(totalHours)}
                      <span className="gd-tag__muted">played</span>
                    </span>
                  </button>
                )}
                {tagsSettled && hasRatings && (
                  <button
                    type="button"
                    className="gd-tag"
                    onClick={() => {
                      if (distAverage != null) setRatingDistSheetOpen(true)
                    }}
                    aria-label={`Community rating ${ratingAverageShown.toFixed(1)} out of 5${
                      showRatingCount ? ` from ${ratingCount.toLocaleString()} ratings` : ''
                    }. View ratings`}
                  >
                    <span className="gd-tag__pill">
                      <svg className="gd-tag__star" width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                      </svg>
                      {ratingAverageShown.toFixed(1)}
                      {showRatingCount && (
                        <span className="gd-tag__muted">{formatCompactCount(ratingCount)}</span>
                      )}
                    </span>
                  </button>
                )}
                {tagsSettled && hasTtb && (
                  <button
                    type="button"
                    className="gd-tag"
                    onClick={() => setTtbSheetOpen(true)}
                    aria-label={
                      mainStorySeconds
                        ? `Time to beat ${formatToBeatHours(mainStorySeconds)} main story. View all times`
                        : 'Time to beat. View all times'
                    }
                  >
                    <span className="gd-tag__pill">
                      {mainStorySeconds ? (
                        <>
                          {formatToBeatHours(mainStorySeconds)}
                          <span className="gd-tag__muted">to beat</span>
                        </>
                      ) : (
                        'Time to beat'
                      )}
                    </span>
                  </button>
                )}
              </div>
          </ReservedSlot>
        </div>
      </div>

      {/* ── Status tiles — the existing four-way, mutually-exclusive status
           control. Same STATUS_TILES data and the same setGameStatus /
           getGameStatus store AddToListButton's sheet uses (imported, not
           duplicated) — UNCHANGED logic, just rendered as a square-tile
           grid (instead of scrolling pills) directly under the title,
           above the fold. GD_STATUS_LABELS below is a display-only label
           override for this compact layout; STATUS_TILES.label (used by
           AddToListButton's sheet) is untouched. ── */}
      <div className="gd-status-row" role="group" aria-label="Game status" ref={belowHeroRef}>
        <div className="gd-status-grid">
          {STATUS_TILES.map((tile) => {
            const active = status === tile.key
            return (
              <StatusChip
                key={tile.key}
                as="button"
                variant="tile"
                status={tile.key}
                icon={tile.icon}
                label={GD_STATUS_LABELS[tile.key] || tile.label}
                active={active}
                onClick={() => handleStatusPillTap(tile.key)}
                aria-pressed={active}
              />
            )
          })}
        </div>
      </div>

      {/* ── Add a Review / Journal Entry quick-action buttons ── */}
      <div className="gd-action-pair">
        <button
          className="gd-action-pair-btn gd-action-pair-btn--review"
          onClick={() => openReviewComposer()}
          aria-label="Add a review"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
          <span>Add a Review</span>
        </button>
        <button
          className="gd-action-pair-btn gd-action-pair-btn--journal"
          onClick={openJournalComposer}
          aria-label="Journal entry"
        >
          {/* Lucide Book — closed notebook glyph */}
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />
          </svg>
          <span>Journal</span>
        </button>
      </div>

      {/* ── Questions / Posts — two quiet links, one row ── */}
      <div className="gd-talk-row">
        <GameDetailQuestionsRow
          compact
          header={qaHeader}
          ready={qaCountsReady}
          onOpen={openGameQuestions}
        />
        <GameDetailPostsRow
          compact
          summary={postsSummary}
          ready={postsCountsReady}
          onOpen={openGamePosts}
        />
      </div>

      <WhereToBuy gameId={gameId} />

      {/* ── Content Area ── */}
      <div className="gd-content">

        <div className="gd-divider" />

        {/* Reviews — promoted here per the new section order */}
        <div className="gd-section">
          <div className="gd-section-header-row">
            <p className="gd-section-label">Top Reviews</p>
            {/* No "See all" until there's a second page worth of reviews to
                see — on an unreviewed game it only led to another empty
                state. */}
            {/* Always in the row so the header keeps one height; it only
                shows, and only takes taps, once there are reviews. */}
            {(
              <button
                className="gd-see-all-link"
                onClick={() => navigate(`/game/${gameId}/reviews`)}
                aria-label="See all reviews"
                style={reviews.length > 0 ? undefined : { visibility: 'hidden' }}
                tabIndex={reviews.length > 0 ? undefined : -1}
                aria-hidden={reviews.length > 0 ? undefined : true}
              >
                See all
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6" />
                </svg>
              </button>
            )}
          </div>

          {reviewsPending ? (
            <div className="gd-reviews-empty" aria-hidden="true">
              <span className="gd-reviews-empty-tile" />
            </div>
          ) : reviewsEmpty ? (
            <div className="gd-reviews-empty">
              <span className="gd-reviews-empty-tile" aria-hidden="true">
                <PenLine size={20} strokeWidth={1.8} />
              </span>
              <span className="gd-reviews-empty-text">
                <span className="gd-reviews-empty-title">No reviews yet</span>
                <span className="gd-reviews-empty-sub">Be the first</span>
              </span>
              <button
                className="gd-reviews-empty-cta"
                onClick={() => setComposeSheetOpen(true)}
              >
                Write a review
              </button>
            </div>
          ) : (
            <TopReviewsCard
              rows={topReviewRows}
              ratingDist={ratingDist}
              ownRating={myRating}
              userId={user?.id}
              onEdit={openReviewComposer}
            />
          )}
        </div>

        {/* Your Circle sits between reviews and screenshots when it was
            known before paint, or when that slot is still below the fold.
            The anchor is what we measure; it takes no space. */}
        <div ref={circleSlotRef} />
        {showCircleCard && circleSpot === 'slot' && (
          <GameCircle circlePulse={circlePulse} followedPeople={followedPeople} />
        )}

        {/* Screenshots — scroll-snap + lightbox. Another field a stub
             genuinely can't provide, so it skeletons (a row of blank
             screenshot-sized tiles) instead of hiding while getGameById is
             still in flight; collapses away entirely if the loaded game
             turns out to have none. */}
        <ReservedSlot open={loading || (game.screenshots && game.screenshots.length > 0)}>
          <>
            <div className="gd-divider" />
            <div className="gd-section">
              <p className="gd-section-label">Screenshots</p>
              <Arrive
                ready={!loading && !!(game.screenshots && game.screenshots.length > 0)}
                placeholder={
                  <div className="gd-screenshots-scroll">
                    {[0, 1, 2].map((i) => (
                      <div key={i} className="gd-screenshot skeleton" aria-hidden="true" />
                    ))}
                  </div>
                }
              >
              <div className="gd-screenshots-scroll">
                {!loading && game.screenshots && game.screenshots.length > 0 ? (
                  game.screenshots.slice(0, 8).map((screenshot, index) => (
                    <button
                      key={index}
                      className="gd-screenshot-btn"
                      onClick={() => setLightboxSrc(screenshot)}
                      aria-label={`View screenshot ${index + 1} fullscreen`}
                    >
                      <img
                        src={screenshot}
                        alt={`${game.title} screenshot ${index + 1}`}
                        className="gd-screenshot"
                        width={240}
                        height={135}
                        loading="lazy"
                        decoding="async"
                      />
                    </button>
                  ))
                ) : null}
              </div>
              </Arrive>
            </div>
          </>
        </ReservedSlot>

        {showCircleCard && circleSpot === 'end' && (
          <div className="gd-circle--late">
            <GameCircle circlePulse={circlePulse} followedPeople={followedPeople} />
          </div>
        )}

        {/* More Like This — deliberately held back until the real
             genreIds/themeIds/similarGameIds land: SimilarGamesRow's own
             fetch effect only re-runs on gameId/genreIds/themeIds/
             similarGameIds, so mounting it early against the stub's empty
             values would fetch once with nothing to resolve/filter on and
             never correct itself once the real ones arrive.
             SimilarGamesRow self-fetches (and shows its own cover-skeleton
             row) in parallel with the rest of the page once mounted, and
             renders null (incl. header/divider) if it comes back empty.
             similarGameIds is IGDB's own `similar_games` relation for this
             game — already fetched by getGameById as part of the normal
             game load, never re-fetched here — and is the primary source
             fetchSimilarGamesForRow resolves from, falling back to the
             genre/theme query only when it's sparse/empty.
             "See all" reuses the same /browse/:categoryKey destination as
             the Genres chips above (CategoryResults) — there is no
             dedicated "all similar games" page today, so this is the
             closest real destination rather than a dead link.

             perf: also held back until the page transition completes —
             mounting fires SimilarGamesRow's own IGDB fetch (which can
             retry a second time internally if its first query comes back
             empty, see fetchSimilarGamesForRow), so on a cold game this
             used to start competing with the entrance tween for the main
             thread on top of everything else. */}
        <SimilarGamesRow
          gameId={gameId}
          genreIds={game.genreIds || []}
          themeIds={game.themeIds || []}
          similarGameIds={game.similarGameIds || []}
          fetchEnabled={!loading && transitionComplete}
          onSeeAll={
            genreIdAt(0) != null ? () => openGenre(0) : undefined
          }
        />

      </div>

      {/* ── Compose action sheet: Write review / Add to journal ── */}
      <ActionSheet
        isOpen={composeSheetOpen}
        onClose={() => setComposeSheetOpen(false)}
        items={[
          {
            label: 'Write a review',
            onClick: () => { setComposeSheetOpen(false); openReviewComposer() },
          },
          {
            label: 'Add to journal',
            onClick: () => { setComposeSheetOpen(false); openJournalComposer() },
          },
        ]}
      />

      {/* ── Journal Entry Modal — inline pop-up, no route change ── */}
      <JournalEntryModal
        isOpen={journalModalOpen}
        onClose={() => setJournalModalOpen(false)}
        game={game}
      />

      <RatingDistributionSheet
        isOpen={ratingDistSheetOpen}
        onClose={() => setRatingDistSheetOpen(false)}
        ratingDist={ratingDist}
        followedRatings={followedRatings}
        myRating={myRating}
        onRate={() => {
          setRatingDistSheetOpen(false)
          openReviewComposer(ownReviewShape || undefined)
        }}
        onEdit={() => {
          setRatingDistSheetOpen(false)
          openReviewComposer(ownReviewShape || undefined)
        }}
      />

      <TimeToBeatSheet
        isOpen={ttbSheetOpen}
        onClose={() => setTtbSheetOpen(false)}
        ttb={ttb}
      />

      <GameInfoSheet
        isOpen={gameInfoOpen}
        onClose={() => setGameInfoOpen(false)}
        game={game}
        onOpenGenre={openGenre}
      />

      <ShareMenu
        isOpen={dmShareOpen}
        onClose={() => setDmShareOpen(false)}
        kind="game"
        id={gameId}
        title={game.title}
        subtitle={[game.year, game.developers?.[0]].filter(Boolean).join(' \u00b7 ')}
        covers={[game.image]}
        text={`${game.title} on Checkpoint`}
        canLink
        attachment={{
          type: 'game',
          id: gameId,
          title: game.title,
          cover_url: game.image || null,
          subtitle: game.developers?.length ? game.developers[0] : null,
          url_path: `/game/${gameId}`,
        }}
        menuTitle={game.title || undefined}
        extraItems={[
          {
            icon: <LuInfo size={18} />,
            label: 'Game info',
            onClick: () => setGameInfoOpen(true),
          },
        ]}
      />

      {/* ── Screenshot Lightbox ── */}
      {lightboxSrc && (
        <div
          className="gd-lightbox"
          onClick={() => setLightboxSrc(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Screenshot fullscreen view"
        >
          <img
            src={lightboxSrc}
            alt="Screenshot fullscreen"
            className="gd-lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
          <button
            className="gd-lightbox-close"
            onClick={() => setLightboxSrc(null)}
            aria-label="Close fullscreen"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

    </div>
    </PullToRefresh>
  )
}

export default GameDetail
