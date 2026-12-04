import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { ChevronLeft, FileText, PenLine, RefreshCw } from 'lucide-react'
import EmptyState from '../components/EmptyState'
import PulsePost from '../components/home/PulsePosts'
import { openPostComposer } from '../components/composer/ComposerHost'
import { getGameById } from '../services/igdb'
import { coverUrl } from '../services/igdbImage'
import {
  POSTS_UPDATED_EVENT,
  loadPulseSaveCounts,
  postToPulseItem,
  postsForGame,
  readPostPages,
  seedPostStates,
} from '../services/postService'
import './GamePosts.css'

const PAGE_SIZE = 20
// A refresh re-reads as many posts as are on screen, but never more than this.
const REFRESH_MAX = 100

/**
 * All the posts about one game: /game/:gameId/posts. Same post card as Pulse,
 * minus its game row (the page is already about the game).
 */
export default function GamePosts() {
  const { gameId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const stateGame = location.state?.game || null

  const [posts, setPosts] = useState([])
  const [status, setStatus] = useState('loading') // 'loading' | 'ready' | 'error'
  const [hasMore, setHasMore] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [fetchedGame, setFetchedGame] = useState(null)

  const sentinelRef = useRef(null)
  const postsRef = useRef(posts)
  postsRef.current = posts
  const hasMoreRef = useRef(false)
  hasMoreRef.current = hasMore
  const busyRef = useRef(false)
  // Bumped by every first read / refresh so a slow answer for an older one is dropped.
  const readIdRef = useRef(0)

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      if (!gameId) return
      const id = ++readIdRef.current
      if (!quiet) setStatus('loading')
      const keep = Math.min(Math.max(postsRef.current.length, PAGE_SIZE), REFRESH_MAX)
      try {
        const result = await readPostPages(
          (opts) => postsForGame(gameId, opts),
          quiet ? keep : PAGE_SIZE,
          PAGE_SIZE
        )
        if (id !== readIdRef.current) return
        setPosts(result.posts)
        setHasMore(result.hasMore)
        setStatus('ready')
        loadPulseSaveCounts(result.posts.map(postToPulseItem).filter(Boolean), { force: true })
      } catch (err) {
        if (id !== readIdRef.current) return
        console.error('[GamePosts] load failed:', err)
        // A failed refresh keeps what is on screen.
        if (!quiet || postsRef.current.length === 0) setStatus('error')
      }
    },
    [gameId]
  )

  useEffect(() => {
    setPosts([])
    setHasMore(false)
    load()
    return () => {
      readIdRef.current += 1
    }
  }, [load])

  // A post written, edited or deleted anywhere (the composer, a post page).
  useEffect(() => {
    const onUpdated = () => load({ quiet: true })
    window.addEventListener(POSTS_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(POSTS_UPDATED_EVENT, onUpdated)
  }, [load])

  const loadMore = useCallback(async () => {
    if (busyRef.current || !hasMoreRef.current || !gameId) return
    const current = postsRef.current
    if (current.length === 0) return
    busyRef.current = true
    setLoadingMore(true)
    const id = readIdRef.current
    try {
      const page = await postsForGame(gameId, {
        limit: PAGE_SIZE,
        before: current[current.length - 1].createdAt,
      })
      if (id !== readIdRef.current) return
      seedPostStates(page)
      setPosts((prev) => {
        const seen = new Set(prev.map((p) => p.id))
        return [...prev, ...page.filter((p) => !seen.has(p.id))]
      })
      setHasMore(page.length > 0)
      loadPulseSaveCounts(page.map(postToPulseItem).filter(Boolean))
    } catch (err) {
      console.error('[GamePosts] load more failed:', err)
      setHasMore(false)
    } finally {
      busyRef.current = false
      setLoadingMore(false)
    }
  }, [gameId])

  useEffect(() => {
    const node = sentinelRef.current
    if (!node || !hasMore) return undefined
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadMore()
      },
      { rootMargin: '400px' }
    )
    obs.observe(node)
    return () => obs.disconnect()
  }, [hasMore, loadMore, posts.length])

  // ── The game: navigation state, then a post's own copy, then IGDB ───────
  const first = posts[0] || null
  const knownTitle = stateGame?.title || stateGame?.name || first?.gameTitle || fetchedGame?.title || null

  useEffect(() => {
    if (!gameId || knownTitle || status === 'loading') return undefined
    let alive = true
    getGameById(gameId)
      .then((game) => {
        if (alive && game?.title) setFetchedGame(game)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [gameId, knownTitle, status])

  // What the composer needs: id, title and a cover.
  const composerGame = useMemo(() => {
    const id = Number(gameId)
    if (!Number.isInteger(id) || id <= 0) return null
    if (stateGame?.title || stateGame?.name) return { ...stateGame, id, title: stateGame.title || stateGame.name }
    if (first?.gameTitle) {
      return {
        id,
        title: first.gameTitle,
        coverImageId: first.gameCoverImageId,
        image: first.gameCoverImageId ? coverUrl(first.gameCoverImageId, 'cover_big') : null,
      }
    }
    if (fetchedGame?.title) return { ...fetchedGame, id }
    return null
  }, [gameId, stateGame, first, fetchedGame])

  const writePost = () => {
    if (composerGame) openPostComposer({ game: composerGame })
  }

  const items = useMemo(() => posts.map(postToPulseItem).filter(Boolean), [posts])

  // The top button shows once, only where the page has no button of its own:
  // with a list of posts (it arrives with the list) and in the error state
  // (whose own button is "Try again"). Loading shows none; empty shows only
  // the centered one.
  const writeAction = (
    <div className="gp-actions">
      <button
        type="button"
        className="gp-write"
        onClick={writePost}
        disabled={!composerGame}
      >
        <PenLine size={16} aria-hidden="true" />
        Write a post
      </button>
    </div>
  )

  let body
  if (status === 'loading') {
    body = (
      <div className="gp-skeleton" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <div key={i} className="gp-skeleton__card">
            <span className="gp-skeleton__avatar skeleton" />
            <span className="gp-skeleton__box skeleton" />
          </div>
        ))}
      </div>
    )
  } else if (status === 'error') {
    body = (
      <EmptyState
        size="compact"
        icon={RefreshCw}
        title="Couldn't load posts"
        body="Check your connection and try again."
        cta="Try again"
        onCta={() => load()}
        ctaVariant="secondary"
      />
    )
  } else if (items.length === 0) {
    body = (
      <EmptyState
        icon={FileText}
        title="No posts yet"
        cta={composerGame ? 'Write a post' : undefined}
        onCta={composerGame ? writePost : undefined}
      />
    )
  } else {
    body = (
      <div className="gp-list">
        {writeAction}
        {items.map((item, i) => (
          <PulsePost key={item.id} entry={{ kind: 'post', item }} followsReview={i === 0} />
        ))}
        {loadingMore ? (
          <div className="gp-skeleton" aria-hidden="true">
            <div className="gp-skeleton__card">
              <span className="gp-skeleton__avatar skeleton" />
              <span className="gp-skeleton__box skeleton" />
            </div>
          </div>
        ) : null}
        {hasMore ? <div ref={sentinelRef} className="gp-sentinel" aria-hidden="true" /> : null}
      </div>
    )
  }

  return (
    <div className="gp-page" aria-busy={status === 'loading' || undefined}>
      <header className="gp-header">
        <button
          type="button"
          className="gp-header__back"
          onClick={() => navigate(-1)}
          aria-label="Go back"
        >
          <ChevronLeft size={22} aria-hidden="true" />
        </button>
        <div className="gp-header__text">
          <h1 className="gp-header__title">Posts</h1>
          {knownTitle ? <p className="gp-header__game text-caption">{knownTitle}</p> : null}
        </div>
        <span className="gp-header__spacer" aria-hidden="true" />
      </header>

      {status === 'error' ? writeAction : null}

      {body}
    </div>
  )
}
