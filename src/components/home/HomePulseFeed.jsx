import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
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
import { pulseDayBuckets } from '../../utils/pulseShape'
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
 * One day section's label ("Today", "This week", "Earlier"). It eases in once
 * per app session like a card (useSeenOnce), but the attributes sit on the
 * label itself, not on a wrapper: a sticky element only sticks inside its
 * parent, and a label-sized wrapper would leave it nowhere to travel.
 * `onEased` fires when the rise ends so the stuck state can be read again.
 */
function DayLabel({ id, onEased, children }) {
  const { reduced } = useMotionPreference()
  const { ref, arrive, shown } = useSeenOnce(id, reduced)
  return (
    <h3
      ref={ref}
      className="pulse-feed__day-label"
      data-arrive={arrive}
      data-shown={shown}
      onAnimationEnd={onEased}
    >
      {children}
    </h3>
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
  // as kind 'post' for PulsePost (the order is untouched). Runs of starts and of
  // Backlog adds are already folded by shapePulseFeedEntries (pulseShape.groupRuns).
  const displayList = useMemo(
    () =>
      shapePulseFeedEntries(items).map((entry) =>
        entry.kind === 'compact' && entry.item.type === 'post' ? { kind: 'post', item: entry.item } : entry
      ),
    [items]
  )

  // Day sections: Today / This week / Earlier, only the ones that have entries.
  const dayBuckets = useMemo(() => pulseDayBuckets(displayList), [displayList])

  // Sticky labels. `.is-stuck` (the glass look) is toggled straight on the
  // elements, so a scroll never re-renders the feed. One passive, rAF-throttled
  // scroll listener on the app's one scroll container; the check itself reads
  // at most three label rects per frame.
  const feedRef = useRef(null)
  const checkStuck = useCallback(() => {
    const root = feedRef.current
    const main = document.querySelector('.main-content')
    if (!root || !main) return
    const labels = root.querySelectorAll('.pulse-feed__day-label')
    if (!labels.length) return
    const edge = main.getBoundingClientRect().top
    labels.forEach((label) => {
      const stickyTop = parseFloat(window.getComputedStyle(label).top) || 0
      label.classList.toggle('is-stuck', label.getBoundingClientRect().top <= edge + stickyTop + 1)
    })
  }, [])

  useEffect(() => {
    const main = document.querySelector('.main-content')
    if (!main) return undefined
    let frame = 0
    const onScroll = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        checkStuck()
      })
    }
    main.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      main.removeEventListener('scroll', onScroll)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [checkStuck])

  // After every render of the sections (first paint, refresh, load more).
  useEffect(() => {
    checkStuck()
  }, [dayBuckets, loading, checkStuck])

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
  // Position in the whole feed (not the day), for the first covers' loading priority.
  let flatIndex = 0

  return (
    <>
      <section ref={feedRef} className="pulse-feed" aria-label="The pulse">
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
              {dayBuckets.map((bucket) => (
                <section key={bucket.key} className="pulse-feed__day">
                  <DayLabel id={`day-${bucket.key}`} onEased={checkStuck}>
                    {bucket.label}
                  </DayLabel>
                  {bucket.entries.map((entry) => {
                    const index = flatIndex
                    flatIndex += 1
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
                </section>
              ))}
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
