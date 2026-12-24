import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { getHomeFeed } from '../services/communityService'
import { qaPulse } from '../services/qaService'
import { coverUrlFromImageId } from '../services/igdb'
import { isQaQuestionHidden, useQaHides } from '../pages/qa/qaHides'
import { ACTIVITY_EVENT_LOGGED, PULSE_ITEM_REMOVED, emitPulseItemRemoved } from '../services/activityEventsService'
import { prefetchLikeStatesForReviews } from './useLikeState'
import { prefetchReactionsBatch } from './useReactions'
import {
  POSTS_UPDATED_EVENT,
  clearPostStates,
  clearPulseSaveStates,
  loadPulseSaveCounts,
  postsPulse,
  seedPostStates,
} from '../services/postService'
import { clearPulseTalk } from '../services/pulseTalk'
import { APP_RESUMED_EVENT, isLongAbsence } from './useAppResume'
import { getSWR, peekSWR, updateSWR } from '../services/swrCache'
import { isDuplicateCompletionOrReview, isRepeatMoment } from '../utils/homeFeedDedupe'

const REVIEW_ITEM_TYPES = new Set(['reviewed', 'rated'])

/**
 * Drop a Pulse item from the page-1 SWR cache and notify a mounted
 * useHomeFeed to splice it out of `items`. Call this from the delete
 * path *before* navigating back — Home may be unmounted, so the
 * window event alone would miss the cache.
 */
export function removePulseFeedItem(userId, itemId, pageSize = 15) {
  if (!itemId) return
  if (userId) {
    updateSWR(`home:feed:${userId}:${pageSize}`, (data) => {
      if (!data?.items) return data
      return { ...data, items: data.items.filter((it) => it.id !== itemId) }
    })
  }
  emitPulseItemRemoved(itemId)
}

/**
 * Batch-load the like and reaction state a page of cards needs, in two
 * round-trips each instead of one per card.
 *
 * Must be called *before* the items are put into state: both prefetches
 * mark their ids in-flight synchronously, which is what stops the
 * about-to-mount cards from firing their own individual queries.
 */
function prefetchRowInteractions(pageItems, { force = false } = {}) {
  const reviewRows = pageItems.filter((it) => REVIEW_ITEM_TYPES.has(it.type))
  const reviewIds = reviewRows.map((it) => it.id)
  if (reviewIds.length) {
    // getHomeFeed already batched these counts onto every item, so handing
    // them over avoids re-running the identical `review_likes` count query
    // the feed just finished.
    const knownCounts = new Map(reviewRows.map((it) => [it.id, it.likeCount || 0]))
    prefetchLikeStatesForReviews(reviewIds, { knownCounts }).catch(() => {})
  }

  // Only non-review rows carry a reactionTargetId (see getHomeFeed).
  const activityIds = pageItems.map((it) => it.reactionTargetId).filter(Boolean)
  if (activityIds.length) prefetchReactionsBatch('activity', activityIds)

  // The Backlog count on each box: one pulse_save_counts call for the whole
  // page. It does not hold the page back; the counts fill in when they land.
  loadPulseSaveCounts(pageItems, { force })
}


/* ------------------------------------------------------------------ */
/* Q&A rows                                                            */
/* ------------------------------------------------------------------ */

/** Pulse item types for Q&A rows. Neither is a review type and neither carries a reactionTargetId. */
const QA_ITEM_TYPES = new Set(['qa_asked', 'qa_best'])

/** At most this many Q&A rows per Pulse load, and never two in a row. */
const QA_PULSE_MAX = 2

export function isQaPulseItem(item) {
  return QA_ITEM_TYPES.has(item?.type)
}

/** One qa_pulse event -> a Pulse item FeedRow's Q&A row can render. Null when a field it needs is missing. */
function qaEventToItem(event) {
  if (!event?.question_id || !event.title || !event.event_at || !event.actor?.id) return null
  if (event.kind !== 'asked' && event.kind !== 'best') return null
  return {
    id: `qa:${event.kind}:${event.question_id}`,
    type: event.kind === 'best' ? 'qa_best' : 'qa_asked',
    createdAt: event.event_at,
    isOwn: false,
    author: {
      id: event.actor.id,
      username: event.actor.username || null,
      displayName: event.actor.display_name || event.actor.username || null,
      avatarUrl: event.actor.avatar_url || null,
    },
    game: {
      id: event.igdb_game_id,
      title: event.game_title || '',
      image: event.game_cover_image_id
        ? coverUrlFromImageId(String(event.game_cover_image_id), 'cover_big')
        : null,
    },
    qa: {
      questionId: event.question_id,
      title: event.title,
      igdbGameId: event.igdb_game_id,
      gameTitle: event.game_title || '',
      gameCoverImageId: event.game_cover_image_id || null,
    },
  }
}

/**
 * Drop up to QA_PULSE_MAX Q&A rows into page 1 by recency, one row per
 * question, with a feed row between any two of them. Done before the page is
 * cached, so the rows are part of the first paint and never inserted after it.
 * A Q&A row that cannot be separated from the previous one (the feed is too
 * short) is dropped rather than shown back to back.
 */
function mergeQaIntoFeed(feedItems, qaEvents) {
  if (!qaEvents?.length) return feedItems
  const seen = new Set()
  const qa = qaEvents
    .map(qaEventToItem)
    .filter((item) => {
      if (!item || seen.has(item.qa.questionId)) return false
      seen.add(item.qa.questionId)
      return true
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, QA_PULSE_MAX)
  if (!qa.length) return feedItems

  const out = [...feedItems]
  let lastQaIndex = -2
  for (const item of qa) {
    const at = new Date(item.createdAt).getTime()
    let index = out.findIndex((it) => new Date(it.createdAt).getTime() < at)
    if (index === -1) index = out.length
    index = Math.max(index, lastQaIndex + 2)
    if (index > out.length) break
    out.splice(index, 0, item)
    lastQaIndex = index
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Posts and polls                                                     */
/* ------------------------------------------------------------------ */

/** Posts come ten at a time (posts_pulse), newest first, paged by created_at. */
const POSTS_PAGE = 10

export function isPostPulseItem(item) {
  return item?.type === 'post'
}

/** One post -> a Pulse item PostPost can render. Null for a post that cannot be shown. */
function postToItem(post) {
  if (!post?.id || post.removed || !post.createdAt) return null
  return {
    id: post.id,
    type: 'post',
    createdAt: post.createdAt,
    isOwn: post.isOwn,
    // A deleted author arrives as null; PostPost shows "[deleted user]".
    author: post.author,
    game:
      post.igdbGameId != null && post.gameTitle
        ? { id: post.igdbGameId, title: post.gameTitle, image: post.coverUrl }
        : null,
    post,
  }
}

/**
 * One page of posts, or null when the read fails. A failure here must never
 * cost the feed anything, so callers treat null as "no posts this time".
 */
async function fetchPosts(before) {
  try {
    const posts = await postsPulse({ limit: POSTS_PAGE, before })
    // Fresh from the server: their votes and hearts replace what was held.
    seedPostStates(posts)
    return posts
  } catch {
    return null
  }
}

function feedFloorMs(feedItems, feedHasMore) {
  if (!feedHasMore) return -Infinity
  let floor = Infinity
  for (const it of feedItems) {
    const ms = new Date(it.createdAt).getTime()
    if (Number.isFinite(ms) && ms < floor) floor = ms
  }
  return Number.isFinite(floor) ? floor : -Infinity
}

/**
 * Which of a page of posts belong on screen next to this page of feed rows.
 * While the feed has more pages, only posts as new as its oldest row show:
 * an older post would sit above feed rows that are newer than it, and those
 * arrive on the next page. The cursor is the oldest post shown, so a post
 * held back here is asked for again next time (and dedupes by id if it was
 * already on screen).
 */
function placePosts({ posts, feedItems, feedHasMore, prevBefore }) {
  const floor = feedFloorMs(feedItems, feedHasMore)
  const items = []
  let held = 0
  for (const post of posts) {
    const ms = new Date(post.createdAt).getTime()
    if (Number.isFinite(ms) && ms >= floor) {
      const item = postToItem(post)
      if (item) items.push(item)
    } else {
      held += 1
    }
  }
  return {
    items,
    before: items.length ? items[items.length - 1].createdAt : prevBefore,
    more: posts.length >= POSTS_PAGE || held > 0,
  }
}

/** Drop each post into `list` at its place by time. Returns a new array. */
function insertPostsByTime(list, postItems) {
  if (!postItems.length) return list
  const out = [...list]
  const sorted = [...postItems].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
  for (const item of sorted) {
    const at = new Date(item.createdAt).getTime()
    let index = out.findIndex((it) => new Date(it.createdAt).getTime() < at)
    if (index === -1) index = out.length
    out.splice(index, 0, item)
  }
  return out
}

/**
 * Page 1: the feed, the Q&A events and the posts load in parallel and are
 * cached as one. A posts failure leaves a plain feed.
 */
async function fetchPageOne(pageSize) {
  const [feed, qaEvents, posts] = await Promise.all([
    getHomeFeed({ limit: pageSize }),
    qaPulse(),
    fetchPosts(null),
  ])
  const placed = posts
    ? placePosts({ posts, feedItems: feed.items, feedHasMore: feed.hasMore, prevBefore: null })
    : { items: [], before: null, more: false }
  return {
    ...feed,
    items: insertPostsByTime(mergeQaIntoFeed(feed.items, qaEvents), placed.items),
    hasMore: feed.hasMore || placed.more,
    feedHasMore: feed.hasMore,
    postsBefore: placed.before,
    postsMore: placed.more,
  }
}

/** How long page 1 of the feed is reused before the next entry revalidates. */
const FEED_TTL_MS = 60 * 1000

/** A long-absence resume only prepends new posts when the feed is this close to the top. */
const RESUME_NEAR_TOP_PX = 200

function feedIsNearTop() {
  if (typeof document === 'undefined') return true
  const main = document.querySelector('.main-content')
  const top = main ? main.scrollTop : window.scrollY || 0
  return top <= RESUME_NEAR_TOP_PX
}

/**
 * useHomeFeed — pagination + scope tracking for "The pulse", Home's
 * unified activity feed (see communityService.getHomeFeed /
 * HomeReviewCard). Items span reviewed/rated (from `reviews`) plus
 * started/finished/listed/played (from `activity_events`) — every
 * `item.id` is only guaranteed to be a `reviews` row id for
 * REVIEW_ITEM_TYPES ('reviewed'/'rated'); every other type's `id` is an
 * `activity_events` row id, which is why the like-state prefetch below
 * filters to REVIEW_ITEM_TYPES before hitting `review_likes`.
 *
 * Mirrors useCircleActivity's shape ({ items, loading, loadingMore,
 * hasMore, loadMore, refresh }) plus a `scope` field the UI can use to
 * label the section ('following' | 'community' | 'mixed').
 *
 * Pagination contract: the `scope` decided on page 1 is pinned and
 * passed back on every `loadMore` call so the feed doesn't re-decide
 * its source mid-scroll (see getHomeFeed's doc comment).
 *
 * Every page's review ids are pushed into the shared like-state cache
 * via prefetchLikeStatesForReviews so HomeReviewCard's react button
 * renders the correct liked/count on first paint without an extra
 * per-card round-trip.
 *
 * Seamless own-activity updates: every mutation Home cares about
 * (create list, add to list, rate/review, mark finished, add to
 * backlog) already fire-and-forgets `logActivityEvent` AFTER its
 * primary write succeeds (see activityEventsService.js), which only
 * then dispatches ACTIVITY_EVENT_LOGGED. That ordering means a failed
 * mutation never fires the event — the feed is simply never touched,
 * so there's nothing to roll back. On success, this hook re-fetches
 * page 1 (the mutation is already committed, so getHomeFeed already
 * includes it) and splices in only the ids it hasn't already
 * rendered, prepended to the top — no loading-flag flip, so the rest
 * of the list never flashes/reloads.
 */
export function useHomeFeed({ pageSize = 15 } = {}) {
  const { user } = useAuth()
  const { tick: qaHideTick } = useQaHides()

  // Page 1 goes through the shared cache so returning to Home shows the
  // feed the user was just looking at instead of rebuilding it from an
  // empty list. Later pages are deliberately uncached: they're only
  // reachable by scrolling, which means the user is already on the screen
  // and there is no navigation flash to avoid.
  const pageOneKey = user?.id ? `home:feed:${user.id}:${pageSize}` : null
  const cachedPageOne = pageOneKey ? peekSWR(pageOneKey) : undefined

  const [items, setItems] = useState(cachedPageOne?.items ?? [])
  const [loading, setLoading] = useState(cachedPageOne === undefined)
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(cachedPageOne?.hasMore ?? true)
  const [scope, setScope] = useState(cachedPageOne?.scope ?? 'following')
  const [error, setError] = useState(null)

  // The saved flags belong to whoever is signed in.
  const lastUserIdRef = useRef(user?.id ?? null)
  useEffect(() => {
    const id = user?.id ?? null
    if (lastUserIdRef.current !== id) {
      clearPulseSaveStates()
      clearPostStates()
      clearPulseTalk()
    }
    lastUserIdRef.current = id
  }, [user?.id])

  const cursorRef = useRef(cachedPageOne?.nextCursor ?? null)
  const scopeRef = useRef(cachedPageOne?.scope ?? null)
  // The feed and the posts page on their own cursors. The feed's is
  // `cursorRef`; the posts' is the created_at of the oldest post shown.
  const feedMoreRef = useRef(cachedPageOne?.feedHasMore ?? cachedPageOne?.hasMore ?? true)
  const postsMoreRef = useRef(cachedPageOne?.postsMore ?? false)
  const postsBeforeRef = useRef(cachedPageOne?.postsBefore ?? null)

  const loadPageOne = useCallback(async ({ force }) => {
    if (!user?.id) {
      setItems([])
      setHasMore(false)
      setLoading(false)
      return
    }
    const key = `home:feed:${user.id}:${pageSize}`
    const warm = force ? undefined : peekSWR(key)
    // Only show the spinner when we have nothing at all to render;
    // a warm feed revalidates silently underneath the existing list.
    if (warm === undefined) setLoading(true)
    setError(null)
    if (!warm) {
      cursorRef.current = null
      scopeRef.current = null
    }
    try {
      const result = await getSWR(key, () => fetchPageOne(pageSize), {
        ttlMs: FEED_TTL_MS,
        force,
      })
      prefetchRowInteractions(result.items, { force })
      setItems(result.items)
      setHasMore(result.hasMore)
      setScope(result.scope)
      cursorRef.current = result.nextCursor
      scopeRef.current = result.scope
      feedMoreRef.current = result.feedHasMore ?? result.hasMore
      postsMoreRef.current = !!result.postsMore
      postsBeforeRef.current = result.postsBefore ?? null
    } catch (err) {
      setError(err)
      setHasMore(false)
    } finally {
      setLoading(false)
    }
  }, [user?.id, pageSize])

  // Pull-to-refresh skips the cache. A resume does not call this — it uses
  // silentRefresh so the feed already on screen never flips to a skeleton.
  const refresh = useCallback(() => loadPageOne({ force: true }), [loadPageOne])

  const loadMore = useCallback(async () => {
    if (!user?.id) return
    if (loadingMore || !hasMore) return
    const feedMore = feedMoreRef.current && !!cursorRef.current
    const postsMore = postsMoreRef.current
    if (!feedMore && !postsMore) return
    setLoadingMore(true)
    try {
      const [result, posts] = await Promise.all([
        feedMore
          ? getHomeFeed({ cursor: cursorRef.current, scope: scopeRef.current, limit: pageSize })
          : { items: [], hasMore: false, nextCursor: null },
        postsMore ? fetchPosts(postsBeforeRef.current) : null,
      ])
      // Posts ask for the page older than the oldest post already shown, so
      // one on screen is not asked for again; `seen` below is the backstop.
      // A failed read changes nothing and is retried on the next scroll.
      const placed = posts
        ? placePosts({
            posts,
            feedItems: result.items,
            feedHasMore: result.hasMore,
            prevBefore: postsBeforeRef.current,
          })
        : null
      const loaded = placed ? [...result.items, ...placed.items] : result.items
      prefetchRowInteractions(loaded)
      setItems((prev) => {
        const seen = new Set(prev.map((it) => it.id))
        const merged = [...prev]
        for (const item of result.items) {
          if (seen.has(item.id)) continue
          // Same gap as silentRefresh, reachable on scroll: a page-2+
          // row can be a 'finished'/'reviewed' twin of something already
          // rendered from an earlier page (id-based `seen` never catches
          // this — see isDuplicateCompletionOrReview's doc comment).
          if (isDuplicateCompletionOrReview(item, merged)) continue
          if (isRepeatMoment(item, merged)) continue
          merged.push(item)
        }
        if (!placed) return merged
        // New posts go in by time among the rows this scroll added, never
        // above them: nothing the reader has already scrolled past moves.
        const added = merged.splice(prev.length)
        const fresh = placed.items.filter((it) => !seen.has(it.id))
        return [...merged, ...insertPostsByTime(added, fresh)]
      })
      if (feedMore) {
        feedMoreRef.current = result.hasMore
        cursorRef.current = result.nextCursor
      }
      if (placed) {
        postsMoreRef.current = placed.more
        postsBeforeRef.current = placed.before
      }
      setHasMore(feedMoreRef.current || postsMoreRef.current)
    } catch (err) {
      setError(err)
      setHasMore(false)
    } finally {
      setLoadingMore(false)
    }
  }, [user?.id, pageSize, loadingMore, hasMore])

  const silentRefresh = useCallback(async () => {
    if (!user?.id) return
    try {
      // Forced through the cache rather than around it: this runs right
      // after the user's own mutation, so the cached page 1 must end up
      // holding the new row too — otherwise navigating away and back
      // within the TTL would serve a page 1 that predates their action.
      const result = await getSWR(
        `home:feed:${user.id}:${pageSize}`,
        () => fetchPageOne(pageSize),
        { ttlMs: FEED_TTL_MS, force: true }
      )
      prefetchRowInteractions(result.items)
      setItems((prev) => {
        const seen = new Set(prev.map((it) => it.id))
        // BUG 2 fix: id alone doesn't catch a finish + a same-session
        // review for the same game — an activity_events row and a
        // reviews row for the same completion have two different ids,
        // so both used to pass this filter and both sat on screen until
        // the next full re-fetch replaced the list wholesale.
        // Q&A rows are skipped: this refresh answers the viewer's own
        // mutation, and a Q&A row prepended here would break the page's
        // "two at most, never adjacent" placement. The cached page 1 above
        // already holds them for the next entry.
        const fresh = result.items.filter(
          (it) =>
            !isQaPulseItem(it) &&
            !isPostPulseItem(it) &&
            !seen.has(it.id) &&
            !isDuplicateCompletionOrReview(it, prev) &&
            !isRepeatMoment(it, prev)
        )
        const base = fresh.length ? [...fresh, ...prev] : prev

        // Posts: one already on screen takes its fresh copy (an edit shows
        // up), and a new one goes in by time, so a post the viewer just
        // wrote lands at the top without pushing older rows above it.
        const freshPosts = result.items.filter(isPostPulseItem)
        if (!freshPosts.length) return base
        const copies = new Map(freshPosts.map((it) => [it.id, it]))
        const updated = base.map((it) => (isPostPulseItem(it) && copies.has(it.id) ? copies.get(it.id) : it))
        return insertPostsByTime(updated, freshPosts.filter((it) => !seen.has(it.id)))
      })
      setScope(result.scope)
    } catch {
      // Soft-fail — the next natural refresh (mount / app resume) still
      // picks the new row up eventually.
    }
  }, [user?.id, pageSize])

  useEffect(() => {
    loadPageOne({ force: false })
  }, [loadPageOne])

  useEffect(() => {
    function onResume(e) {
      if (!isLongAbsence(e)) return
      // Further down the feed, prepending would shift what the reader is on.
      if (!feedIsNearTop()) return
      // Drop a skeleton only if a load was already in flight. This never
      // turns a feed that is on screen into one.
      silentRefresh().then(() => setLoading(false))
    }
    window.addEventListener(APP_RESUMED_EVENT, onResume)
    return () => window.removeEventListener(APP_RESUMED_EVENT, onResume)
  }, [silentRefresh])

  useEffect(() => {
    function onActivityLogged(e) {
      if (e?.detail?.actor_user_id === user?.id) silentRefresh()
    }
    window.addEventListener(ACTIVITY_EVENT_LOGGED, onActivityLogged)
    return () => window.removeEventListener(ACTIVITY_EVENT_LOGGED, onActivityLogged)
  }, [user?.id, silentRefresh])

  // A post was written or edited (postService fires this after the write
  // lands): pick it up without flipping the feed to a skeleton.
  useEffect(() => {
    window.addEventListener(POSTS_UPDATED_EVENT, silentRefresh)
    return () => window.removeEventListener(POSTS_UPDATED_EVENT, silentRefresh)
  }, [silentRefresh])

  useEffect(() => {
    function onPulseItemRemoved(e) {
      const id = e?.detail?.id
      if (!id) return
      setItems((prev) => prev.filter((it) => it.id !== id))
      if (user?.id) {
        updateSWR(`home:feed:${user.id}:${pageSize}`, (data) => {
          if (!data?.items) return data
          return { ...data, items: data.items.filter((it) => it.id !== id) }
        })
      }
    }
    window.addEventListener(PULSE_ITEM_REMOVED, onPulseItemRemoved)
    return () => window.removeEventListener(PULSE_ITEM_REMOVED, onPulseItemRemoved)
  }, [user?.id, pageSize])

  // Q&A rows ride in the cached page, so reporting a question has to take
  // effect here rather than wait for a refetch.
  const visibleItems = useMemo(
    () =>
      items.some(isQaPulseItem)
        ? items.filter((it) => !isQaPulseItem(it) || !isQaQuestionHidden(it.qa.questionId))
        : items,
    [items, qaHideTick]
  )

  return { items: visibleItems, loading, loadingMore, hasMore, scope, error, refresh, loadMore }
}

export default useHomeFeed
