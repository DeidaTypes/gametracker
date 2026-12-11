import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft } from 'react-icons/lu'
import { UserPlus, UserMinus } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { getProfile } from '../services/profileService'
import { getUserByUsername, getUserById } from '../services/userService'
import {
  followUser,
  unfollowUser,
  getFollowingSet,
  getFollowers,
  getFollowing,
  FOLLOW_CHANGED_EVENT,
} from '../services/followService'
import { usePresence } from '../hooks/usePresence'
import { shareContent } from '../utils/share'
import { siteLink } from '../config/site'
import { hapticImpact } from '../utils/haptics'
import { showToast } from './Toast'
import EmptyState from './EmptyState'
import FindFriendsModal from './FindFriendsModal'
import PulseDot from './PulseDot'
import Avatar from './Avatar'
import WindowedListItem from './WindowedListItem'
import ContentSwap from './motion/ContentSwap'
import { APP_RESUMED_EVENT, isLongAbsence } from '../hooks/useAppResume'
import '../pages/UserFollows.css'

/**
 * Shared screen for /user/:username/followers|following AND
 * /user/id/:userId/followers|following. The routes mount this
 * component with a different `mode` prop — keeps row/header/tab/
 * pagination logic in one place.
 *
 * Resolution flow mirrors Profile.jsx: fast-path the signed-in user's
 * local profile when the URL matches, otherwise hit Supabase via
 * getUserByUsername (username route) or getUserById (id route — most
 * real accounts never set a username, so without this fallback the
 * username-only lookup would resolve to nothing and every visit to a
 * usernameless user's Followers/Following list would render "User not
 * found."). We never crash on a missing user — we render an empty
 * list with a friendly message.
 *
 * Pagination is offset/limit based against followService. We keep an
 * `endReached` flag so the IntersectionObserver stops firing once the
 * server returns a short page.
 */
const PAGE_SIZE = 20

// Session memory only — not localStorage. Keyed by the route target
// (user id, or lowercased username) plus the list mode, so a second
// open or a tab switch paints the rows we already had instead of
// loading bars. Quiet refresh still hits the network.
const followsMemory = new Map()

function followsMemoryKey(userId, username, mode) {
  const id = (userId || '').trim()
  const name = (username || '').trim().toLowerCase()
  const target = id || name
  if (!target) return null
  return `${mode}\0${target}`
}

function FollowsListPage({ mode: routeMode }) {
  const navigate = useNavigate()
  const { username, userId: paramUserId } = useParams()
  const { user: authUser } = useAuth()
  const currentUserId = authUser?.id || null

  const decodedUsername = decodeURIComponent(username || '')
  const decodedUserId = decodeURIComponent(paramUserId || '')
  const initialKey = followsMemoryKey(decodedUserId, decodedUsername, routeMode)
  const initialEntry = initialKey ? followsMemory.get(initialKey) : null

  // Followers / Following is in-page UI state: a tap must not navigate or
  // replace the URL (a new location key replays the route transition). The
  // route only seeds the first tab.
  const [mode, setMode] = useState(routeMode)
  useEffect(() => {
    setMode(routeMode)
  }, [routeMode])

  // Resolved target user (the profile whose followers/following we're listing).
  const [targetUserId, setTargetUserId] = useState(initialEntry?.targetUserId ?? null)
  const [resolvedUser, setResolvedUser] = useState(initialEntry?.resolvedUser ?? null)
  const [resolveError, setResolveError] = useState(false)

  // List state. A remembered list is the first paint — loading bars only
  // when this route+mode has never been fetched in this session.
  const [rows, setRows] = useState(initialEntry?.rows ?? [])
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const listGenRef = useRef({ mode, targetUserId: initialEntry?.targetUserId ?? null })
  listGenRef.current = { mode, targetUserId }
  const [page, setPage] = useState(0)
  const [loading, setLoading] = useState(!initialEntry)
  const [endReached, setEndReached] = useState(initialEntry?.endReached ?? false)
  const sentinelRef = useRef(null)
  const appliedMemoryKeyRef = useRef(initialKey)

  // Per-row "am I following this user?" cache. Built lazily as rows
  // come in so each Follow button can render its initial state without
  // an N+1 spinner storm.
  const [followingMap, setFollowingMap] = useState(initialEntry?.followingMap ?? {})
  // Per-row "mutation in flight" set — guards a double-tap/rapid-toggle
  // from firing a second follow/unfollow write before the first resolves.
  // Mirrors the pendingMap guard in FindFriendsModal.jsx.
  const [pendingSet, setPendingSet] = useState(() => new Set())

  // Find Friends user-search popup (replaces the old "go to Explore" CTA).
  const [findFriendsOpen, setFindFriendsOpen] = useState(false)

  // Presence — dots for opted-in followees currently playing something.
  // usePresence filters to the signed-in user's follow graph, so we only
  // ever surface dots for people the current user already follows.
  const { playingNow } = usePresence()
  const liveSet = useMemo(
    () => new Set(playingNow.map((p) => p.userId)),
    [playingNow]
  )

  // Mode switch (or a new route target on the same instance): paint the
  // remembered list before the browser paints, or clear to loading bars
  // when this mode has never been opened.
  const memoryKey = followsMemoryKey(decodedUserId, decodedUsername, mode)
  if (memoryKey && appliedMemoryKeyRef.current !== memoryKey) {
    appliedMemoryKeyRef.current = memoryKey
    const entry = followsMemory.get(memoryKey)
    if (entry) {
      setTargetUserId(entry.targetUserId ?? null)
      setResolvedUser(entry.resolvedUser ?? null)
      setRows(entry.rows ?? [])
      setFollowingMap(entry.followingMap ?? {})
      setEndReached(!!entry.endReached)
      setPage(0)
      setLoading(false)
      setResolveError(false)
    } else {
      setRows([])
      setFollowingMap({})
      setEndReached(false)
      setPage(0)
      setLoading(true)
      setResolveError(false)
    }
  }

  /* ── Resolve username|userId -> user_id ───────────────────── */

  useEffect(() => {
    let cancelled = false

    async function resolve() {
      // /user/id/:userId route — resolve by UUID directly, no username
      // lookup involved. Most real accounts have no username set, so
      // this path is the common case, not just a fallback.
      if (decodedUserId) {
        if (currentUserId && decodedUserId === currentUserId) {
          const localProfile = getProfile()
          if (!cancelled) {
            setTargetUserId(currentUserId)
            setResolvedUser({
              id: currentUserId,
              username: localProfile?.username || '',
              display_name: localProfile?.displayName || '',
              avatar_url: null,
            })
            setResolveError(false)
          }
          return
        }
        try {
          const row = await getUserById(decodedUserId)
          if (cancelled) return
          if (row?.id) {
            setTargetUserId(row.id)
            setResolvedUser(row)
            setResolveError(false)
          } else if (!targetUserId) {
            setResolveError(true)
            setLoading(false)
          }
        } catch (err) {
          console.error('[follows-page] user resolve (by id) failed:', err)
          if (!cancelled && !targetUserId) {
            setResolveError(true)
            setLoading(false)
          }
        }
        return
      }

      const localProfile = getProfile()
      const localUsername =
        localProfile?.username || localProfile?.displayName || ''

      // Fast-path: own profile via local blob (avoids a round-trip).
      if (
        currentUserId &&
        decodedUsername &&
        localUsername &&
        decodedUsername.toLowerCase() === localUsername.toLowerCase()
      ) {
        if (!cancelled) {
          setTargetUserId(currentUserId)
          setResolvedUser({
            id: currentUserId,
            username: localProfile.username || '',
            display_name: localProfile.displayName || '',
            avatar_url: null,
          })
          setResolveError(false)
        }
        return
      }

      if (!decodedUsername) {
        if (!cancelled && !targetUserId) {
          setResolveError(true)
          setLoading(false)
        }
        return
      }

      try {
        const row = await getUserByUsername(decodedUsername)
        if (cancelled) return
        if (row?.id) {
          setTargetUserId(row.id)
          setResolvedUser(row)
          setResolveError(false)
        } else if (!targetUserId) {
          setResolveError(true)
          setLoading(false)
        }
      } catch (err) {
        console.error('[follows-page] user resolve failed:', err)
        if (!cancelled && !targetUserId) {
          setResolveError(true)
          setLoading(false)
        }
      }
    }

    resolve()
    return () => {
      cancelled = true
    }
  }, [decodedUsername, decodedUserId, currentUserId])

  /* ── Fetch a page ─────────────────────────────────────────── */

  const fetchPage = useCallback(
    async (pageIdx, { quiet = false } = {}) => {
      if (!targetUserId) return
      const requestMode = mode
      const requestTarget = targetUserId
      const offset = pageIdx * PAGE_SIZE
      const fetcher = mode === 'followers' ? getFollowers : getFollowing
      const stillCurrent = () =>
        listGenRef.current.mode === requestMode &&
        listGenRef.current.targetUserId === requestTarget
      try {
        const data = await fetcher(targetUserId, PAGE_SIZE, offset)
        if (!stillCurrent()) return
        const normalized = data.map((row) => {
          const u = mode === 'followers' ? row.follower : row.followee
          return {
            id: u?.id || (mode === 'followers' ? row.follower_id : row.followee_id),
            username: u?.username || '',
            displayName: u?.display_name || '',
            avatarUrl: u?.avatar_url || null,
          }
        })
        setRows((prev) => {
          if (pageIdx !== 0) {
            const seen = new Set(prev.map((r) => r.id))
            const extra = normalized.filter((r) => r.id && !seen.has(r.id))
            return extra.length === 0 ? prev : [...prev, ...extra]
          }
          if (!quiet || prev.length === 0) return normalized
          const freshIds = new Set(normalized.map((r) => r.id))
          const tail = prev.filter((r) => r.id && !freshIds.has(r.id))
          return [...normalized, ...tail]
        })
        if (!quiet && normalized.length < PAGE_SIZE) {
          setEndReached(true)
        }

        // Hydrate the per-row follow state for the *current* user so
        // the Follow button on each row renders correctly. Skip rows
        // that represent the signed-in user themselves.
        if (currentUserId) {
          const ids = normalized
            .map((r) => r.id)
            .filter((id) => id && id !== currentUserId && (quiet || !(id in followingMap)))
          if (ids.length > 0) {
            const followed = await getFollowingSet(ids)
            if (!stillCurrent()) return
            const nextMap = {}
            ids.forEach((id) => {
              nextMap[id] = followed.has(id)
            })
            setFollowingMap((prev) => ({ ...prev, ...nextMap }))
          }
        }
      } catch (err) {
        console.error('[follows-page] page fetch failed:', err)
        if (!quiet && stillCurrent()) setEndReached(true)
      } finally {
        if (stillCurrent()) setLoading(false)
      }
    },
    [targetUserId, mode, currentUserId, followingMap]
  )

  // First page on mount / mode-change. A remembered list refreshes in
  // place (no loading bars); a first visit loads page 0 the usual way.
  useEffect(() => {
    if (!targetUserId) return
    if (page !== 0) return
    const key = followsMemoryKey(decodedUserId, decodedUsername, mode)
    fetchPage(0, { quiet: !!(key && followsMemory.has(key)) })
    // We deliberately don't include fetchPage in the deps to avoid
    // re-triggering when followingMap rebuilds. The intent is "fetch
    // the first page once after target/mode resolves" and
    // page-change-driven fetches are handled by the next effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetUserId, mode])

  // Keep the in-memory list current so the next open paints it.
  useEffect(() => {
    if (!memoryKey || !targetUserId || loading) return
    followsMemory.set(memoryKey, {
      targetUserId,
      resolvedUser,
      rows,
      followingMap,
      endReached,
    })
  }, [memoryKey, targetUserId, resolvedUser, rows, followingMap, endReached, loading])

  // Subsequent pages whenever `page` advances.
  useEffect(() => {
    if (!targetUserId) return
    if (page === 0) return
    fetchPage(page)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page])

  /* ── Resume revalidation ──────────────────────────────────── */

  // A follower list can move while you're away, and the WebView isn't
  // remounted on resume so the effects above never re-run. A long absence
  // refreshes the first page in place: rows already on screen stay, scroll
  // stays, and an empty list loads the first page the usual way.
  useEffect(() => {
    if (!targetUserId) return undefined
    function onResume(e) {
      if (!isLongAbsence(e)) return
      if (rowsRef.current.length === 0) {
        setPage(0)
        setEndReached(false)
        fetchPage(0)
        return
      }
      fetchPage(0, { quiet: true })
    }
    window.addEventListener(APP_RESUMED_EVENT, onResume)
    return () => window.removeEventListener(APP_RESUMED_EVENT, onResume)
    // fetchPage omitted for the same reason as the first-page effect above —
    // it rebuilds whenever followingMap does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetUserId, mode, currentUserId])

  /* ── Infinite-scroll sentinel ─────────────────────────────── */

  useEffect(() => {
    if (endReached || loading) return undefined
    const node = sentinelRef.current
    if (!node) return undefined
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) {
          setPage((p) => p + 1)
        }
      },
      { rootMargin: '400px' }
    )
    obs.observe(node)
    return () => obs.disconnect()
  }, [endReached, loading])

  /* ── Cross-surface follow events ──────────────────────────── */

  // When a follow is toggled anywhere (Profile, Search, even a row on
  // this page), update our local map so every visible Follow button
  // stays consistent.
  useEffect(() => {
    function handleChange(e) {
      const { followeeId, following: newState } = e.detail || {}
      if (!followeeId) return
      setFollowingMap((prev) =>
        followeeId in prev ? { ...prev, [followeeId]: !!newState } : prev
      )
    }
    window.addEventListener(FOLLOW_CHANGED_EVENT, handleChange)
    return () => {
      window.removeEventListener(FOLLOW_CHANGED_EVENT, handleChange)
    }
  }, [])

  /* ── Per-row follow toggle ────────────────────────────────── */

  const toggleFollow = useCallback(
    async (rowUserId) => {
      if (!rowUserId || !currentUserId || rowUserId === currentUserId) return
      if (!(rowUserId in followingMap)) return
      if (pendingSet.has(rowUserId)) return
      const wasFollowing = !!followingMap[rowUserId]
      hapticImpact('Light')
      setFollowingMap((prev) => ({ ...prev, [rowUserId]: !wasFollowing }))
      setPendingSet((prev) => new Set(prev).add(rowUserId))
      try {
        if (wasFollowing) {
          await unfollowUser(rowUserId)
        } else {
          await followUser(rowUserId)
        }
      } catch (err) {
        setFollowingMap((prev) => ({ ...prev, [rowUserId]: wasFollowing }))
        console.error('[follows-page] toggle failed:', err)
        showToast(
          "Couldn't update follow status",
          'error',
          4000,
          { label: 'Retry', onClick: () => toggleFollow(rowUserId) },
          null,
          { sub: err?.message || 'Try again' }
        )
      } finally {
        setPendingSet((prev) => {
          const next = new Set(prev)
          next.delete(rowUserId)
          return next
        })
      }
    },
    [currentUserId, followingMap, pendingSet]
  )

  /* ── Render ───────────────────────────────────────────────── */

  const titleHandle =
    resolvedUser?.username || resolvedUser?.display_name || decodedUsername || 'user'

  const isOwnProfile = currentUserId && targetUserId && currentUserId === targetUserId

  const handleShareProfile = async () => {
    // Link only for a real username; otherwise the text is shared on its own.
    await shareContent({
      title: `${titleHandle} on Checkpoint`,
      text: 'Check out my Checkpoint profile!',
      url: siteLink('profile', resolvedUser?.username, {
        title: resolvedUser?.display_name,
        subtitle: resolvedUser?.username ? `@${resolvedUser.username} on Checkpoint` : '',
      }),
    })
  }

  const switchTab = (next) => {
    if (next === mode) return
    setMode(next)
  }

  return (
    <div className="follows-page">
      <header className="follows-page__header">
        <button
          type="button"
          className="follows-page__back"
          onClick={() => navigate(-1)}
          aria-label="Go back"
        >
          <LuChevronLeft size={22} aria-hidden="true" />
        </button>
        <h1 className="follows-page__title">{titleHandle}</h1>
        <button
          type="button"
          className="follows-page__find"
          onClick={() => setFindFriendsOpen(true)}
          aria-label="Find friends"
        >
          <UserPlus size={20} aria-hidden="true" />
        </button>
      </header>

      <div
        className="follows-page__tabs"
        role="tablist"
        aria-label="Followers and following"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'followers'}
          className={`follows-page__tab${
            mode === 'followers' ? ' follows-page__tab--active' : ''
          }`}
          onClick={() => switchTab('followers')}
        >
          Followers
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'following'}
          className={`follows-page__tab${
            mode === 'following' ? ' follows-page__tab--active' : ''
          }`}
          onClick={() => switchTab('following')}
        >
          Following
        </button>
      </div>

      <div className="follows-page__body">
        <ContentSwap
          swapKey={`${mode}:${loading && rows.length === 0 ? 'loading' : 'ready'}`}
          className="follows-page__swap"
        >
        {resolveError ? (
          <p className="follows-page__error">User not found.</p>
        ) : loading && rows.length === 0 ? (
          <>
            <span className="skeleton follows-page__loading-row" aria-hidden="true" />
            <span className="skeleton follows-page__loading-row" aria-hidden="true" />
            <span className="skeleton follows-page__loading-row" aria-hidden="true" />
          </>
        ) : rows.length === 0 ? (
          mode === 'followers' ? (
            <EmptyState
              icon={UserPlus}
              title="No followers yet."
              body={isOwnProfile ? 'Share your profile to start growing your audience.' : undefined}
              cta={isOwnProfile ? 'Share profile' : undefined}
              onCta={isOwnProfile ? handleShareProfile : undefined}
            />
          ) : (
            <EmptyState
              icon={UserMinus}
              title="Not following anyone yet."
              body={isOwnProfile ? 'Find people to follow and their activity will show up on your home feed.' : undefined}
              cta={isOwnProfile ? 'Find friends' : undefined}
              onCta={isOwnProfile ? () => setFindFriendsOpen(true) : undefined}
            />
          )
        ) : (
          <>
            {rows.map((row) => (
              <WindowedListItem key={row.id}>
                <FollowRow
                  row={row}
                  currentUserId={currentUserId}
                  following={
                    row.id != null && Object.prototype.hasOwnProperty.call(followingMap, row.id)
                      ? !!followingMap[row.id]
                      : null
                  }
                  pending={pendingSet.has(row.id)}
                  live={liveSet.has(row.id)}
                  onToggle={() => toggleFollow(row.id)}
                  onTap={() => {
                    const stub = {
                      id: row.id,
                      username: row.username || '',
                      display_name: row.displayName || '',
                      avatar_url: row.avatarUrl || null,
                    }
                    if (
                      row.id != null &&
                      Object.prototype.hasOwnProperty.call(followingMap, row.id)
                    ) {
                      stub.amFollowing = !!followingMap[row.id]
                    }
                    const state = { profileStub: stub }
                    if (row.username) {
                      navigate(`/user/${encodeURIComponent(row.username)}`, { state })
                    } else if (row.id) {
                      navigate(`/user/id/${encodeURIComponent(row.id)}`, { state })
                    }
                  }}
                />
              </WindowedListItem>
            ))}
            {!endReached && (
              <div
                ref={sentinelRef}
                className="follows-page__sentinel"
                aria-hidden="true"
              />
            )}
          </>
        )}
        </ContentSwap>
      </div>

      <FindFriendsModal
        isOpen={findFriendsOpen}
        onClose={() => setFindFriendsOpen(false)}
        currentUserId={currentUserId}
      />
    </div>
  )
}

function FollowRow({ row, currentUserId, following, pending = false, live = false, onToggle, onTap }) {
  const isSelf = currentUserId && row.id === currentUserId
  const followKnown = following != null
  const name = row.username || row.displayName || 'this person'
  return (
    <div className="follow-row">
      <button type="button" className="follow-row__main" onClick={onTap}>
        <div className="follow-row__avatar-wrap">
          <Avatar user={row} size="md" />
          {live && (
            <PulseDot
              size="sm"
              live
              label="Playing now"
              className="follow-row__pulse"
            />
          )}
        </div>
        <div className="follow-row__text">
          <span className="follow-row__username">
            {row.username || row.displayName || 'Unknown'}
          </span>
          {row.displayName && row.username && (
            <span className="follow-row__display">{row.displayName}</span>
          )}
        </div>
      </button>
      {!isSelf && currentUserId && (
        <button
          type="button"
          className={`follow-row__follow${
            !followKnown
              ? ' follow-row__follow--unknown'
              : following
                ? ' follow-row__follow--following'
                : ''
          }`}
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
          disabled={pending || !followKnown}
          aria-pressed={followKnown ? following : undefined}
          aria-busy={!followKnown || undefined}
          aria-label={
            !followKnown
              ? `Follow status for ${name}`
              : following
                ? `Unfollow ${name}`
                : `Follow ${name}`
          }
        >
          <span
            className={!followKnown ? 'follow-row__follow-label--hidden' : undefined}
            aria-hidden={!followKnown || undefined}
          >
            {!followKnown || following ? 'Following' : 'Follow'}
          </span>
        </button>
      )}
    </div>
  )
}

export default FollowsListPage
