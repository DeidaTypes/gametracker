import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { UserPlus, WifiOff } from 'lucide-react'
import { useAuth } from '../../contexts/AuthContext'
import useHomeFeed from '../../hooks/useHomeFeed'
import { useSeenOnce } from '../../hooks/useSeenOnce'
import { useMotionPreference } from '../../hooks/useMotionPreference'
import { coverLoadingProps } from '../../services/imageUtils'
import HomeReviewCard from './HomeReviewCard'
import PulsePost from './PulsePosts'
import EmptyState from '../EmptyState'
import FindFriendsModal from '../FindFriendsModal'
import WindowedListItem from '../WindowedListItem'
import { shapePulseFeedEntries } from '../../services/communityService'
import { coarseRelativeBucket } from '../../utils/formatActivityDate'
import { Arrive } from '../motion/ContentSwap'
import PlayingNowStrip from './PlayingNowStrip'
import './HomePulseFeed.css'

// V4-01 — read once per mount, before this same mount's own unmount/
// background handler below overwrites it. This is intentionally the
// *previous* visit's checkpoint, not "now" — it's the baseline the
// subline's "{n} new since ___" count and bucket are computed against.
const LAST_SEEN_KEY = 'pulse:lastSeenAt'

function readLastSeenAt() {
  try {
    return localStorage.getItem(LAST_SEEN_KEY)
  } catch {
    return null
  }
}

function writeLastSeenAt() {
  try {
    localStorage.setItem(LAST_SEEN_KEY, new Date().toISOString())
  } catch {
    // Soft-fail — worst case the subline falls back to a scope-based
    // message next visit instead of a real count.
  }
}

/**
 * Real-data-only subline under "The pulse": a genuine new-activity
 * count against the last time this device saw Home, else a scope line.
 * 'community' is everyone the viewer may see. 'following' and 'mixed'
 * keep the circle wording for when follows-first is switched back on.
 */
function computeSubline({ items, scope, lastSeenAt }) {
  const fromEveryone = scope === 'community'
  if (lastSeenAt) {
    const newCount = items.filter(
      (it) => !it.isOwn && new Date(it.createdAt) > new Date(lastSeenAt)
    ).length
    if (newCount > 0) {
      const bucket = coarseRelativeBucket(lastSeenAt)
      const who = fromEveryone ? 'everyone' : 'your circle'
      return `${newCount} new from ${who}${bucket ? ` since ${bucket}` : ''}`
    }
  }
  if (fromEveryone) return "What everyone's up to"
  if (scope !== 'following') return 'From the community while your circle is quiet'
  return 'What your circle is up to'
}

/**
 * FeedSkeleton — three slim Pulse cards (PulsePosts.css): the same shell
 * and padding, the 46x61 cover, meta line, title and action row.
 */
function FeedSkeleton() {
  return (
    <div className="pulse-feed__skeleton" aria-hidden="true">
      {Array.from({ length: 3 }, (_, i) => (
        <div key={i} className="pulse-card pulse-card--slim pulse-feed__skeleton-card">
          <span className="skeleton pulse-feed__skeleton-cover" />
          <span className="pulse-feed__skeleton-text">
            <span className="pulse-feed__skeleton-meta">
              <span className="skeleton pulse-feed__skeleton-avatar" />
              <span className="skeleton pulse-feed__skeleton-line pulse-feed__skeleton-line--short" />
            </span>
            <span className="skeleton pulse-feed__skeleton-line" />
            <span className="pulse-feed__skeleton-acts">
              <span className="skeleton pulse-feed__skeleton-pill" />
              <span className="skeleton pulse-feed__skeleton-pill" />
            </span>
          </span>
        </div>
      ))}
    </div>
  )
}

const PULSE_GROUP_WINDOW_MS = 24 * 60 * 60 * 1000

function isBacklogAdd(entry) {
  return entry.kind === 'compact' && entry.item.type === 'backlogged' && Boolean(entry.item.game)
}

/**
 * Consecutive Backlog adds (same author, same pulsePage, each within 24h of
 * the previous) become one 'backlogRun', newest first. The same rule as
 * communityService._groupStartedRuns. Never reorders anything else.
 */
function groupBacklogRuns(entries) {
  const out = []
  let i = 0
  while (i < entries.length) {
    const entry = entries[i]
    if (!isBacklogAdd(entry)) {
      out.push(entry)
      i += 1
      continue
    }
    const first = entry.item
    const page = first.pulsePage || 'first'
    const authorId = first.author?.id
    const run = [first]
    let j = i + 1
    while (j < entries.length && isBacklogAdd(entries[j])) {
      const item = entries[j].item
      if ((item.pulsePage || 'first') !== page) break
      if (!authorId || item.author?.id !== authorId) break
      const prevMs = new Date(run[run.length - 1].createdAt).getTime()
      const nextMs = new Date(item.createdAt).getTime()
      if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs)) break
      if (Math.abs(nextMs - prevMs) > PULSE_GROUP_WINDOW_MS) break
      run.push(item)
      j += 1
    }
    if (run.length > 1) {
      run.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      out.push({ kind: 'backlogRun', items: run })
    } else {
      out.push(entry)
    }
    i = j
  }
  return out
}

function pulseEntryKey(entry) {
  switch (entry.kind) {
    case 'review':
      return entry.item.id
    case 'cluster':
      return `cluster-${entry.item.id}`
    case 'sessions':
      return `sessions-${entry.items[0].id}`
    case 'startedRun':
      return `startedrun-${entry.items[0].id}`
    case 'backlogRun':
      return `backlogrun-${entry.items[0].id}`
    case 'post':
      return `post-${entry.item.id}`
    default:
      return entry.item.id
  }
}

/**
 * One feed entry's arrival. The wrapper only carries two data attributes
 * (see useSeenOnce); HomePulseFeed.css and PulsePosts.css do the rest, so
 * the card inside is never re-rendered by the motion. Once per entry id per
 * app session. Reduce Motion: no wrapper state at all, the card is just there.
 */
function PulseArrive({ id, children }) {
  const { reduced } = useMotionPreference()
  const { ref, arrive, shown } = useSeenOnce(id, reduced)
  return (
    <div ref={ref} className="pulse-feed__arrive" data-arrive={arrive} data-shown={shown}>
      {children}
    </div>
  )
}

/**
 * HomePulseFeed — "The pulse" section, lead content of the Home
 * feed-first spine (v3), formerly "Fresh reviews".
 *
 * Thin presentational wrapper around useHomeFeed. See
 * communityService.getHomeFeed for the following/community/mixed scope
 * decision.
 *
 * V4-01 density pass: every fetched item is classified as opinion-
 * bearing (a rating and/or text) or not — see
 * communityService.groupPulseFeedItems, which also collapses runs of
 * same-actor/same-verb non-opinion items within 24h into one grouped
 * row. Opinion-bearing items render through <HomeReviewCard/> (the FULL
 * card); everything else renders through <PulsePost/> (./PulsePosts.jsx)
 * after shapePulseFeedEntries re-packages the feed. This is purely a
 * rendering decision — it doesn't change which rows getHomeFeed
 * selected or reorder them.
 *
 * Infinite scroll via an IntersectionObserver sentinel.
 *
 * Zero items is a real state, not a nothing-state: this is the lead
 * content of Home, so an empty feed keeps its header and explains itself
 * through the shared EmptyState with "Find people to follow" as the next
 * action, rather than vanishing and leaving a brand-new account with a
 * page that ends after the first-game topper. It reaches that state
 * whenever getHomeFeed's community fallback also comes back empty — an
 * early beta where nobody has logged anything yet is exactly that — and a
 * failed fetch gets its own retry copy instead of being indistinguishable
 * from a quiet community.
 *
 * Exposes `refresh` via an imperative handle so Home.jsx's pull-to-
 * refresh can force this feed's own cache-bypassing reload
 * (useHomeFeed's `refresh`) without lifting the hook itself up a level —
 * Home doesn't otherwise need this feed's items/loading/etc, only the
 * ability to trigger a refetch.
 */
const HomePulseFeed = forwardRef(function HomePulseFeed(_props, ref) {
  const { user } = useAuth()
  const { items, loading, loadingMore, hasMore, scope, error, loadMore, refresh } = useHomeFeed({ pageSize: 15 })
  const [findFriendsOpen, setFindFriendsOpen] = useState(false)
  const sentinelRef = useRef(null)

  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  // V4-01 task 5 — captured once on mount, before this same effect's own
  // cleanup (unmount) overwrites the stored value for next visit.
  const [lastSeenAt] = useState(readLastSeenAt)

  // Persist the new checkpoint on unmount and on backgrounding
  // (visibilitychange -> hidden). Best-effort — a killed process with
  // neither event firing just falls back to the scope-based subline
  // next launch instead of a real count, same soft-fail convention as
  // every other localStorage read/write in this file.
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') writeLastSeenAt()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      writeLastSeenAt()
    }
  }, [])

  const subline = useMemo(
    () => computeSubline({ items, scope, lastSeenAt }),
    [items, scope, lastSeenAt]
  )

  // task 1 (classification) + task 4 (grouping) — display-only reshaping
  // of the already-fetched, already-ordered `items`; does not change
  // what getHomeFeed returned or touch stored data. See
  // communityService.groupPulseFeedItems.
  //
  // Posts and polls ride in `items` as type 'post'. The shaper treats any type
  // it does not know as a lone 'compact' row, so those rows are re-tagged here
  // as kind 'post' for PulsePost, and runs of Backlog adds are folded into
  // 'backlogRun' (the order is untouched).
  const displayList = useMemo(
    () =>
      groupBacklogRuns(
        shapePulseFeedEntries(items).map((entry) =>
          entry.kind === 'compact' && entry.item.type === 'post' ? { kind: 'post', item: entry.item } : entry
        )
      ),
    [items]
  )

  useEffect(() => {
    const node = sentinelRef.current
    if (!node || !hasMore || loading) return undefined

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) loadMore()
      },
      { rootMargin: '400px' }
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMore, loading, loadMore, items.length])

  if (!user) return null

  const isEmpty = !loading && items.length === 0

  return (
    <>
      <section className="pulse-feed" aria-label="The pulse">
        <div className="pulse-feed__head">
          <h2 className="pulse-feed__title">The pulse</h2>
          {/* Held back until the fetch resolves the scope: the initial
              value is 'following', which would tell a viewer with no
              follows their circle is up to something. */}
          {(loading || !isEmpty) && (
            <p className="pulse-feed__subline">
              <Arrive as="span" ready={!loading} placeholder={'\u00a0'}>
                {subline}
              </Arrive>
            </p>
          )}
        </div>

        <PlayingNowStrip />

        <Arrive ready={!loading} placeholder={<FeedSkeleton />}>
        {loading ? null : isEmpty ? (
          error ? (
            <EmptyState
              icon={WifiOff}
              size="compact"
              title="Couldn't load the pulse."
              body="Check your connection and try again."
              cta="Try again"
              ctaVariant="secondary"
              onCta={refresh}
            />
          ) : (
            <EmptyState
              icon={UserPlus}
              size="compact"
              title="Nothing on the pulse yet."
              body="Follow a few players and what they rate, review and finish shows up right here."
              cta="Find people to follow"
              onCta={() => setFindFriendsOpen(true)}
            />
          )
        ) : (
          <>
            <div className="pulse-feed__list">
              {displayList.map((entry, index) => {
                const coverPriority = coverLoadingProps(index, 3)
                const key = pulseEntryKey(entry)
                if (entry.kind === 'review') {
                  return (
                    <WindowedListItem key={key} className="pulse-feed__item pulse-feed__item--full">
                      <PulseArrive id={key}>
                        <HomeReviewCard item={entry.item} coverPriority={coverPriority} />
                      </PulseArrive>
                    </WindowedListItem>
                  )
                }
                return (
                  <WindowedListItem key={key} className="pulse-feed__item pulse-feed__item--post">
                    <PulseArrive id={key}>
                      <PulsePost entry={entry} coverPriority={coverPriority} />
                    </PulseArrive>
                  </WindowedListItem>
                )
              })}
            </div>

            {scope !== 'following' && (
              <button
                type="button"
                className="pulse-feed__find-nudge"
                onClick={() => setFindFriendsOpen(true)}
              >
                Find people to follow
              </button>
            )}

            {hasMore && (
              <div ref={sentinelRef} className="pulse-feed__sentinel" aria-hidden="true">
                {loadingMore && <span className="pulse-feed__loading-more">Loading…</span>}
              </div>
            )}
          </>
        )}
        </Arrive>
      </section>

      <FindFriendsModal
        isOpen={findFriendsOpen}
        onClose={() => setFindFriendsOpen(false)}
        currentUserId={user?.id ?? null}
      />
    </>
  )
})

export default HomePulseFeed
