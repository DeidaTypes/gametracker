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

function FollowsListPage({ mode: routeMode }) {
  const navigate = useNavigate()
  const { username, userId: paramUserId } = useParams()
  const { user: authUser } = useAuth()
  const currentUserId = authUser?.id || null

  // Followers / Following is in-page UI state: a tap must not navigate or
  // replace the URL (a new location key replays the route transition). The
  // route only seeds the first tab.
  const [mode, setMode] = useState(routeMode)
  useEffect(() => {
    setMode(routeMode)
  }, [routeMode])

  // Resolved target user (the profile whose followers/following we're listing).
  const [targetUserId, setTargetUserId] = useState(null)
  const [resolvedUser, setResolvedUser] = useState(null)
  const [resolveError, setResolveError] = useState(false)

  // List state
  const [rows, setRows] = useState([])
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const [page, setPage] = useState(0)
  const [loading, setLoading] = useState(true)
  const [endReached, setEndReached] = useState(false)
  const sentinelRef = useRef(null)

  // Per-row "am I following this user?" cache. Built lazily as rows
  // come in so each Follow button can render its initial state without
  // an N+1 spinner storm.
  const [followingMap, setFollowingMap] = useState({})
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

  const decodedUsername = decodeURIComponent(username || '')
  const decodedUserId = decodeURIComponent(paramUserId || '')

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
          } else {
            setResolveError(true)
            setLoading(false)
          }
        } catch (err) {
          console.error('[follows-page] user resolve (by id) failed:', err)
          if (!cancelled) {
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
        if (!cancelled) {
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
        } else {
          setResolveError(true)
          setLoading(false)
        }
      } catch (err) {
        console.error('[follows-page] user resolve failed:', err)
        if (!cancelled) {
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

  /* ── Reset list when target / mode changes ────────────────── */

  useEffect(() => {
    setRows([])
    setPage(0)
    setEndReached(false)
    setFollowingMap({})
    if (targetUserId) {
      setLoading(true)
    }
  }, [targetUserId, mode])

  /* ── Fetch a page ─────────────────────────────────────────── */

  const fetchPage = useCallback(
    async (pageIdx, { quiet = false } = {}) => {
      if (!targetUserId) return
      const offset = pageIdx * PAGE_SIZE
      const fetcher = mode === 'followers' ? getFollowers : getFollowing
      try {
        const data = await fetcher(targetUserId, PAGE_SIZE, offset)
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
          if (pageIdx !== 0) return [...prev, ...normalized]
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
            .filter((id) => id && id !== currentUserId && !(id in followingMap))
          if (ids.length > 0) {
            const followed = await getFollowingSet(ids)
            const nextMap = {}
            ids.forEach((id) => {
              nextMap[id] = followed.has(id)
            })
            setFollowingMap((prev) => ({ ...prev, ...nextMap }))
          }
        }
      } catch (err) {
        console.error('[follows-page] page fetch failed:', err)
        if (!quiet) setEndReached(true)
      } finally {
        setLoading(false)
      }
    },
    [targetUserId, mode, currentUserId, followingMap]
  )

  // First page on mount / mode-change.
  useEffect(() => {
    if (!targetUserId) return
    if (page !== 0) return
    fetchPage(0)
    // We deliberately don't include fetchPage in the deps to avoid
    // re-triggering when followingMap rebuilds. The intent is "fetch
    // the first page once after target/mode resolves" and
    // page-change-driven fetches are handled by the next effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetUserId, mode])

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
                  following={!!followingMap[row.id]}
                  pending={pendingSet.has(row.id)}
                  live={liveSet.has(row.id)}
                  onToggle={() => toggleFollow(row.id)}
                  onTap={() => {
                    if (row.username) {
                      navigate(`/user/${encodeURIComponent(row.username)}`)
                    } else if (row.id) {
                      navigate(`/user/id/${encodeURIComponent(row.id)}`)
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
            following ? ' follow-row__follow--following' : ''
          }`}
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
          disabled={pending}
          aria-pressed={following}
          aria-label={
            following
              ? `Unfollow ${row.username || row.displayName}`
              : `Follow ${row.username || row.displayName}`
          }
        >
          {following ? 'Following' : 'Follow'}
        </button>
      )}
    </div>
  )
}

export default FollowsListPage
