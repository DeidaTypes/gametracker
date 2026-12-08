import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft } from 'react-icons/lu'
import { Gamepad2 } from 'lucide-react'
import { useAuth } from '../contexts/AuthContext'
import { useProfileRouteUser } from '../hooks/useProfileRouteUser'
import { getProfile } from '../services/profileService'
import { peekSWR } from '../services/swrCache'
import { runAfterSlide } from '../motion/xMotion'
import {
  getCoversByIgdbIdsCached,
  getPlatformGamesCached,
  getPlatformSummaryCached,
  getPlatformUnlocksCached,
  peekPlatformCovers,
  peekPlatformGames,
  peekPlatformSummary,
  peekPlatformUnlocks,
} from '../services/platformService'
import {
  ACHIEVEMENT_PROVIDERS,
  PLATFORM_NAMES,
  RARITY_LABEL,
  formatCount,
  formatHours,
  formatLastPlayed,
  formatPercent,
  filterGames,
  formatSyncedAgo,
  headline,
  pageGrid,
  rarityTier,
  sortGames,
} from '../utils/platformDisplay'
import { PLATFORM_ICONS } from '../components/platformIcons'
import MenuSheet from '../components/MenuSheet'
import AchievementViewModal, { GAME_SORTS } from '../components/AchievementViewModal'
import { AchIconButton, AchTextAction } from '../components/AchUi'
import useAchievementsViewState from '../hooks/useAchievementsViewState'
import Skeleton from '../components/Skeleton'
import InlineErrorBanner from '../components/InlineErrorBanner'
import ContentSwap, { Arrive } from '../components/motion/ContentSwap'
import { AchievementSplit } from '../components/ProfileAchievementsCard'
import AchievementRow from '../components/AchievementRow'
import AchievementDetailModal, {
  AchievementIcon,
  rarityClass,
} from '../components/AchievementDetailModal'
import '../components/ProfileAchievementsCard.css'
import './AchievementsPage.css'

const UNLOCKS_PAGE = 50
const GAMES_PAGE = 60
const RARE_COUNT = 5
const LOAD_ERROR = "Couldn't load. Tap to retry."

const UNLOCK_SORTS = [
  { id: 'rarest', label: 'Rarest first' },
  { id: 'recent', label: 'Most recent' },
  { id: 'game', label: 'By game' },
]

const NO_FLAGS = { inProgress: false, complete: false, thisYear: false }

/** Saved filter flags as a full { inProgress, complete, thisYear } object. */
function validFlags(saved) {
  const out = { ...NO_FLAGS }
  Object.keys(NO_FLAGS).forEach((id) => {
    out[id] = saved?.[id] === true
  })
  return out
}

function unlockedOf(row) {
  const n = Number(row?.unlocked)
  return Number.isFinite(n) ? n : 0
}

function httpsOrNull(url) {
  return typeof url === 'string' && url.startsWith('https://') ? url : null
}

/** The app's one scroller (see App.jsx). */
function mainScrollTop() {
  return document.querySelector('.main-content')?.scrollTop ?? 0
}

/** A saved sort id, or the default when it is missing or no longer offered. */
function validSort(list, id, fallback) {
  return list.some((s) => s.id === id) ? id : fallback
}

/** True when two fetched values hold the same data (so a revalidation changes nothing). */
export function sameData(a, b) {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value || '')
  } catch {
    return ''
  }
}

/**
 * useProfileRouteUser, plus the user id on the very first render when this
 * screen already has cached data for them.
 *
 * The route hook answers `userId: null, resolving: true` on a fresh mount for
 * an id route and for the signed-in user's own username (it settles in an
 * effect), which would put the skeleton back on screen on every back
 * navigation even with a warm cache. The id is already in the route (id
 * routes), the handle cache (other users' username routes) or the signed-in
 * user (own routes), so it is read from there, and only when `hasCache(id)`
 * says there is something to paint. Otherwise this is the plain hook.
 *
 * @param {(userId: string) => boolean} hasCache
 */
export function useRouteUserWithCache(hasCache) {
  const route = useProfileRouteUser()
  const { username, userId: paramUserId } = useParams()
  const { user: authUser } = useAuth()
  if (route.userId || route.notFound) return route

  const routeId = safeDecode(paramUserId)
  const routeName = safeDecode(username)
  const ownId = authUser?.id || null
  let seedId = null
  if (routeId) {
    seedId = routeId
  } else if (!routeName) {
    seedId = ownId
  } else {
    const local = getProfile()
    const localName = local?.username || local?.displayName || ''
    if (ownId && localName && routeName.toLowerCase() === localName.toLowerCase()) seedId = ownId
    else seedId = peekSWR(`profile:handle:${routeName.trim().toLowerCase()}`)?.id || null
  }

  if (!seedId || !hasCache(seedId)) return route
  return { ...route, userId: seedId, resolving: false, isOwnProfile: seedId === ownId }
}

/** Calls onNear whenever the node scrolls into (or near) view. */
export function useNearView(node, onNear) {
  useEffect(() => {
    if (!node || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onNear()
      },
      { rootMargin: '400px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [node, onNear])
}

// ── All tab ─────────────────────────────────────────────────────────────────

function UnlockRowSkeletons({ count = 6 }) {
  return (
    <div className="ach-page__box" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="ach-page__row ach-page__row--sk">
          <Skeleton width={40} height={40} style={{ borderRadius: 10 }} />
          <span className="ach-page__row-text">
            <Skeleton width="55%" height={15} />
            <Skeleton width="40%" height={13} />
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * The unlock pages already in the cache for this sort, rebuilt in order up to
 * `target` rows (a back navigation shows the rows that were loaded, so the
 * restored scroll offset fits). null when the first page has never loaded.
 */
function cachedUnlocks(userId, sort, target) {
  const first = peekPlatformUnlocks(userId, { sort, limit: UNLOCKS_PAGE, offset: 0 })
  if (!first) return null
  let items = first
  let done = first.length < UNLOCKS_PAGE
  while (!done && items.length < target) {
    const page = peekPlatformUnlocks(userId, { sort, limit: UNLOCKS_PAGE, offset: items.length })
    if (!page) break
    items = [...items, ...page]
    done = page.length < UNLOCKS_PAGE
  }
  return { items, done }
}

function AllTab({ rows, userId, onSelectTab, onOpenItem, initialSort, initialCount, onViewChange }) {
  const [sort, setSort] = useState(() => validSort(UNLOCK_SORTS, initialSort, 'rarest'))
  const [sortOpen, setSortOpen] = useState(false)
  const [retry, setRetry] = useState(0)
  const key = `${userId}:${sort}:${retry}`
  // A remount (back navigation) starts from the cached rows, not a skeleton.
  const [list, setList] = useState(() => {
    const target =
      Number.isFinite(initialCount) && initialCount > UNLOCKS_PAGE ? Math.floor(initialCount) : UNLOCKS_PAGE
    const warm = cachedUnlocks(userId, sort, target)
    return warm
      ? { key, ...warm, error: false }
      : { key: '', items: [], done: false, error: false }
  })
  const [sentinel, setSentinel] = useState(null)
  const busy = useRef(false)
  const listRef = useRef(list)
  listRef.current = list

  const total = rows.reduce((sum, row) => sum + unlockedOf(row), 0)

  useEffect(() => {
    onViewChange({ allSort: sort })
  }, [sort, onViewChange])

  useEffect(() => {
    if (list.key === key && !list.error && list.items.length > 0) {
      onViewChange({ allCount: list.items.length })
    }
  }, [list, key, onViewChange])

  useEffect(() => {
    let alive = true
    const first = { sort, limit: UNLOCKS_PAGE, offset: 0 }
    const warm = peekPlatformUnlocks(userId, first) !== undefined
    // With rows already on screen the next page may load while this revalidates.
    busy.current = !warm
    getPlatformUnlocksCached(userId, first, { force: retry > 0 })
      .then((items) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setList((prev) =>
              prev.key === key && !prev.error && sameData(prev.items.slice(0, UNLOCKS_PAGE), items)
                ? prev
                : { key, items, done: items.length < UNLOCKS_PAGE, error: false },
            )
          },
          { placeholder: listRef.current.key !== key },
        )
      })
      .catch((err) => {
        console.error('[achievements] list failed:', err)
        // Rows already on screen stay; the error banner is only for an empty page.
        if (alive) {
          setList((prev) =>
            prev.key === key && !prev.error ? prev : { key, items: [], done: true, error: true },
          )
        }
      })
      .finally(() => {
        if (alive && !warm) busy.current = false
      })
    return () => {
      alive = false
    }
  }, [userId, sort, key, retry])

  const loadMore = useCallback(() => {
    if (busy.current || list.key !== key || list.done || list.error) return
    busy.current = true
    const offset = list.items.length
    getPlatformUnlocksCached(userId, { sort, limit: UNLOCKS_PAGE, offset })
      .then((items) => {
        setList((prev) =>
          prev.key !== key || prev.items.length !== offset
            ? prev
            : { ...prev, items: [...prev.items, ...items], done: items.length < UNLOCKS_PAGE },
        )
      })
      .catch((err) => {
        console.error('[achievements] next page failed:', err)
        setList((prev) => (prev.key !== key ? prev : { ...prev, done: true }))
      })
      .finally(() => {
        busy.current = false
      })
  }, [userId, sort, key, list])

  useNearView(sentinel, loadMore)

  const ready = list.key === key
  const sortLabel = UNLOCK_SORTS.find((s) => s.id === sort)?.label

  return (
    <>
      <div className="ach-page__summary">
        <p className="ach-page__summary-total">
          <b>{formatCount(total)}</b>
          <span> across {rows.length} platforms</span>
        </p>
        <AchievementSplit rows={rows} onSelect={onSelectTab} />
      </div>

      <div className="ach-page__section">
        <h2 className="ach-page__section-title">Every achievement</h2>
        <AchTextAction onClick={() => setSortOpen(true)}>{sortLabel}</AchTextAction>
      </div>

      {ready && list.error ? (
        <div className="ach-page__inline">
          <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
        </div>
      ) : (
        <Arrive ready={ready} placeholder={<UnlockRowSkeletons />}>
          {list.items.length > 0 ? (
            <div className="ach-page__box">
              {list.items.map((item, i) => (
                <AchievementRow
                  key={`${item.provider}:${item.gameId}:${item.achievementId}:${i}`}
                  item={item}
                  onOpen={onOpenItem}
                />
              ))}
              {!list.done ? <div ref={setSentinel} className="ach-page__sentinel" aria-hidden="true" /> : null}
            </div>
          ) : null}
        </Arrive>
      )}

      <MenuSheet
        isOpen={sortOpen}
        onClose={() => setSortOpen(false)}
        title="Sort"
        items={UNLOCK_SORTS.map((s) => ({
          label: s.label,
          selected: s.id === sort,
          onClick: () => setSort(s.id),
        }))}
      />
    </>
  )
}

// ── Platform tab ────────────────────────────────────────────────────────────

function statusLine(row) {
  const name = PLATFORM_NAMES[row.provider] || row.provider
  switch (row.syncStatus) {
    case 'ok':
      return { dot: true, text: `${name} · ${formatSyncedAgo(row.lastSyncedAt)}` }
    case 'private':
      return {
        dot: false,
        text: row.provider === 'psn' ? 'Trophies are private' : 'Achievements are private',
      }
    case 'pending':
    case 'syncing':
      return { dot: false, text: 'Syncing...' }
    case 'error':
      return { dot: false, text: "Couldn't sync" }
    default:
      return { dot: false, text: name }
  }
}

function Identity({ row }) {
  const Icon = PLATFORM_ICONS[row.provider]
  const avatar = httpsOrNull(row.avatarUrl)
  const status = statusLine(row)
  return (
    <div className="ach-page__identity">
      {avatar ? (
        <img className="ach-page__avatar" src={avatar} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="ach-page__avatar ach-page__avatar--well" aria-hidden="true">
          {Icon ? <Icon size={22} strokeWidth={1.75} /> : null}
        </span>
      )}
      <span className="ach-page__identity-text">
        <b className="ach-page__handle">{row.handle || PLATFORM_NAMES[row.provider]}</b>
        <span className="ach-page__status">
          {status.dot ? <span className="ach-page__status-dot" aria-hidden="true" /> : null}
          {status.text}
        </span>
      </span>
    </div>
  )
}

function HeadlineBox({ row }) {
  const head = headline(row)
  const grid = pageGrid(row)
  const progressNum = Number(head.progress)
  const hasProgress = head.progress !== undefined && Number.isFinite(progressNum)
  return (
    <div className="ach-page__box ach-page__headline">
      <p className="ach-page__headline-label">{head.label}</p>
      <p className="ach-page__headline-value">
        <b>{head.value}</b>
        {head.sub ? <span>{head.sub}</span> : null}
      </p>
      {hasProgress ? (
        <>
          <span className="ach-page__progress" aria-hidden="true">
            <span
              className="ach-page__progress-fill"
              style={{ width: `${Math.max(0, Math.min(100, progressNum))}%` }}
            />
          </span>
          {head.progressText ? <p className="ach-page__progress-text">{head.progressText}</p> : null}
        </>
      ) : null}
      <div className="ach-page__grid">
        {grid.map(([value, label]) => (
          <span key={label} className="ach-page__grid-cell">
            <b>{value}</b>
            <span>{label}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

function RareSkeletons() {
  return (
    <div className="ach-page__rare" aria-hidden="true">
      {Array.from({ length: RARE_COUNT }, (_, i) => (
        <Skeleton key={i} className="ach-page__rcard-sk" />
      ))}
    </div>
  )
}

function GameRowSkeletons() {
  return (
    <div className="ach-page__box" aria-hidden="true">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="ach-page__game ach-page__game--sk">
          <Skeleton className="ach-page__cover-sk" />
          <span className="ach-page__game-text">
            <Skeleton width="60%" height={15} />
            <Skeleton width="45%" height={13} />
          </span>
        </div>
      ))}
    </div>
  )
}

function GameRow({ game, cover, onOpen }) {
  const total = Number(game.total) || 0
  const unlocked = Number(game.unlocked) || 0
  const hasAchievements = total > 0
  const complete = hasAchievements && unlocked === total
  const pct = hasAchievements ? Math.min(100, Math.floor((unlocked / total) * 100)) : 0
  const hours = formatHours(game.minutes)
  const last = formatLastPlayed(game.lastPlayedAt)

  return (
    <button type="button" className="ach-page__game ach-page__game--tap" onClick={() => onOpen(game)}>
      {cover ? (
        <img className="ach-page__cover" src={cover} alt="" loading="lazy" decoding="async" />
      ) : (
        <span className="ach-page__cover ach-page__cover--empty" aria-hidden="true">
          <Gamepad2 size={18} />
        </span>
      )}
      <span className="ach-page__game-text">
        <span className="ach-page__game-title">{game.title}</span>
        <span className="ach-page__game-sub">
          {hasAchievements ? (
            <>
              {formatCount(unlocked)} of {formatCount(total)} · {pct}%
              {complete ? <b className="ach-page__done"> · Completed</b> : null}
            </>
          ) : (
            'No achievements'
          )}
        </span>
        {hasAchievements ? (
          <span className="ach-page__game-bar" aria-hidden="true">
            <span
              className={`ach-page__game-bar-fill${complete ? ' ach-page__game-bar-fill--done' : ''}`}
              style={{ width: `${pct}%` }}
            />
          </span>
        ) : null}
      </span>
      {hours || last ? (
        <span className="ach-page__game-side">
          {hours ? <b className="ach-page__game-hours">{hours}</b> : null}
          {last ? <span className="ach-page__game-last">{last}</span> : null}
        </span>
      ) : null}
    </button>
  )
}

function PlatformTab({
  row,
  userId,
  onOpenItem,
  initialSort,
  initialFlags,
  initialCount,
  onViewChange,
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const provider = row.provider
  const [retry, setRetry] = useState(0)
  const [gamesSort, setGamesSort] = useState(() => validSort(GAME_SORTS, initialSort, 'recent'))
  const [gameFlags, setGameFlags] = useState(() => validFlags(initialFlags))
  const [viewOpen, setViewOpen] = useState(false)
  const [count, setCount] = useState(() =>
    Number.isFinite(initialCount) && initialCount > GAMES_PAGE ? Math.floor(initialCount) : GAMES_PAGE,
  )
  const key = `${userId}:${provider}:${retry}`

  // Everything the cache already holds is on the first render, so a remount
  // (back navigation) paints the full list at its restored size, no skeleton.
  const rareOptions = { provider, sort: 'rarest', limit: RARE_COUNT }
  const [rare, setRare] = useState(() => {
    const warm = peekPlatformUnlocks(userId, rareOptions)
    return warm ? { key, items: warm } : { key: '', items: [] }
  })
  const [games, setGames] = useState(() => {
    const warm = peekPlatformGames(userId, provider)
    return warm ? { key, items: warm, error: false } : { key: '', items: [], error: false }
  })
  const [covers, setCovers] = useState(() => {
    const warm = peekPlatformGames(userId, provider)
    if (!warm) return new Map()
    const ids = sortGames(filterGames(warm, gameFlags), gamesSort)
      .slice(0, count)
      .map((g) => g.igdbGameId)
    return peekPlatformCovers(ids)
  })
  const [sentinel, setSentinel] = useState(null)
  const requested = useRef(new Set())
  const mounted = useRef(true)
  const shown = useRef({ rare, games })
  shown.current = { rare, games }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let alive = true
    const force = retry > 0
    getPlatformUnlocksCached(userId, rareOptions, { force })
      .then((items) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setRare((prev) => (prev.key === key && sameData(prev.items, items) ? prev : { key, items }))
          },
          { placeholder: shown.current.rare.key !== key },
        )
      })
      .catch((err) => {
        console.error('[achievements] rarest failed:', err)
        // A shelf already on screen stays as it is.
        if (alive) setRare((prev) => (prev.key === key ? prev : { key, items: [] }))
      })
    getPlatformGamesCached(userId, provider, { force })
      .then((items) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setGames((prev) =>
              prev.key === key && !prev.error && sameData(prev.items, items)
                ? prev
                : { key, items, error: false },
            )
          },
          { placeholder: shown.current.games.key !== key },
        )
      })
      .catch((err) => {
        console.error('[achievements] games failed:', err)
        // Games already on screen stay; the error banner is only for an empty list.
        if (alive) {
          setGames((prev) => (prev.key === key && !prev.error ? prev : { key, items: [], error: true }))
        }
      })
    return () => {
      alive = false
    }
  }, [userId, provider, key, retry])

  const sorted = useMemo(
    () => (games.key === key ? sortGames(filterGames(games.items, gameFlags), gamesSort) : []),
    [games, key, gamesSort, gameFlags],
  )
  const visibleGames = useMemo(() => sorted.slice(0, count), [sorted, count])

  // Covers only for the rows on screen, so a long library is not 20 IGDB calls.
  useEffect(() => {
    const ids = visibleGames
      .map((g) => g.igdbGameId)
      .filter((id) => id && !requested.current.has(id))
    if (ids.length === 0) return
    ids.forEach((id) => requested.current.add(id))
    getCoversByIgdbIdsCached(ids).then((found) => {
      if (!mounted.current || found.size === 0) return
      setCovers((prev) => {
        for (const [id, url] of found) {
          if (prev.get(id) !== url) return new Map([...prev, ...found])
        }
        return prev
      })
    })
  }, [visibleGames])

  useEffect(() => {
    onViewChange({ gamesSort, gameFlags, count })
  }, [gamesSort, gameFlags, count, onViewChange])

  const showMore = useCallback(() => {
    setCount((n) => n + GAMES_PAGE)
  }, [])
  useNearView(sentinel, showMore)

  const rareReady = rare.key === key
  const gamesReady = games.key === key
  const hasGames = gamesReady && !games.error && games.items.length > 0
  const filterCount = Object.values(gameFlags).filter(Boolean).length
  const gameViewLabel = `${GAME_SORTS.find((s) => s.id === gamesSort)?.label}${
    filterCount > 0 ? ` · ${filterCount} ${filterCount === 1 ? 'filter' : 'filters'}` : ''
  }`

  return (
    <>
      <Identity row={row} />
      <HeadlineBox row={row} />

      {!rareReady || rare.items.length > 0 ? (
        <>
          <div className="ach-page__section">
            <h2 className="ach-page__section-title">Rarest</h2>
          </div>
          <Arrive ready={rareReady} placeholder={<RareSkeletons />}>
            <div className="ach-page__rare">
              {rare.items.map((item) => (
                <button
                  key={`${item.gameId}:${item.achievementId}`}
                  type="button"
                  className="ach-page__rcard"
                  onClick={() => onOpenItem(item)}
                >
                  <AchievementIcon iconUrl={item.iconUrl} size={28} radius={8} trophySize={16} />
                  <span className="ach-page__rcard-name">{item.name}</span>
                  {item.gameTitle ? <span className="ach-page__rcard-game">{item.gameTitle}</span> : null}
                  {item.percent !== null ? (
                    <span className={`ach-page__rcard-pct ${rarityClass(item.percent)}`}>
                      {RARITY_LABEL[rarityTier(item.percent)]} · {formatPercent(item.percent)}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </Arrive>
        </>
      ) : null}

      {gamesReady && !games.error && games.items.length === 0 ? null : (
        <>
          <div className="ach-page__section">
            <h2 className="ach-page__section-title">Games</h2>
            {gamesReady && !games.error ? (
              <AchTextAction onClick={() => setViewOpen(true)}>{gameViewLabel}</AchTextAction>
            ) : null}
          </div>
          {gamesReady && games.error ? (
            <div className="ach-page__inline">
              <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
            </div>
          ) : (
            <Arrive ready={gamesReady} placeholder={<GameRowSkeletons />}>
              <div className="ach-page__box">
                {hasGames && sorted.length === 0 ? (
                  <div className="ach-page__nomatch">
                    <p className="ach-page__nomatch-text">No games match this view</p>
                    <AchTextAction
                      onClick={() => {
                        setGameFlags(NO_FLAGS)
                        setCount(GAMES_PAGE)
                      }}
                    >
                      Clear
                    </AchTextAction>
                  </div>
                ) : null}
                {visibleGames.map((game) => (
                  <GameRow
                    key={game.gameId}
                    game={game}
                    cover={game.igdbGameId ? covers.get(String(game.igdbGameId)) : null}
                    onOpen={(opened) => {
                      // Record where the list is before leaving, so Back lands here.
                      onViewChange({ scrollTop: mainScrollTop() })
                      navigate(
                        `${location.pathname.replace(/\/+$/, '')}/${provider}/${encodeURIComponent(opened.gameId)}`,
                        { state: { game: opened } },
                      )
                    }}
                  />
                ))}
                {count < sorted.length ? (
                  <div ref={setSentinel} className="ach-page__sentinel" aria-hidden="true" />
                ) : null}
              </div>
            </Arrive>
          )}
        </>
      )}

      <AchievementViewModal
        isOpen={viewOpen}
        onClose={() => setViewOpen(false)}
        games={games.key === key ? games.items : []}
        value={{ sort: gamesSort, flags: gameFlags }}
        onApply={({ sort, flags }) => {
          setGamesSort(sort)
          setGameFlags(validFlags(flags))
          setCount(GAMES_PAGE)
        }}
      />
    </>
  )
}

// ── Page ────────────────────────────────────────────────────────────────────

function PageSkeleton() {
  return (
    <div aria-busy="true">
      <div className="ach-page__tabs">
        <Skeleton width={40} height={16} className="ach-page__tab-sk" />
        <Skeleton width={56} height={16} className="ach-page__tab-sk" />
        <Skeleton width={72} height={16} className="ach-page__tab-sk" />
      </div>
      <Skeleton className="ach-page__box-sk" />
      <UnlockRowSkeletons count={4} />
    </div>
  )
}

/** A cached summary with something to show (own and visitor views alike). */
function hasVisibleAchievements(userId) {
  const rows = peekPlatformSummary(userId)
  return Array.isArray(rows)
    && rows.some((row) => row.achievementsVisible && ACHIEVEMENT_PROVIDERS.includes(row.provider))
}

function AchievementsPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { userId, user, isOwnProfile, resolving } = useRouteUserWithCache(hasVisibleAchievements)

  // Back navigation: the cached summary is on the first render, so the page is
  // full-height before App.jsx restores the scroll offset.
  const [fetched, setFetched] = useState(() => {
    const cached = userId ? peekPlatformSummary(userId) : undefined
    return cached ? { userId, rows: cached, error: false } : { userId: null, rows: [], error: false }
  })
  const [reload, setReload] = useState(0)
  // Back from a game returns to the same tab, sorts and loaded rows. The value
  // is per history entry; a fresh visit finds none and starts as it always did.
  const { saved, save } = useAchievementsViewState(location.key)
  const restoreRef = useRef(saved)
  const [picked, setPicked] = useState(() => (typeof saved?.tab === 'string' ? saved.tab : null))
  const [selected, setSelected] = useState(null)

  // Scroll offset: App.jsx already puts .main-content back on a back navigation
  // (it records the offset as the page is left), so it is only recorded here
  // for a reload. App resets the scroller to 0 before this page unmounts, so
  // an unmount that reads 0 does not overwrite the real offset.
  useEffect(() => {
    const saveScroll = () => save({ scrollTop: mainScrollTop() })
    window.addEventListener('pagehide', saveScroll)
    return () => {
      window.removeEventListener('pagehide', saveScroll)
      const top = mainScrollTop()
      if (top > 0) save({ scrollTop: top })
    }
  }, [save])

  useEffect(() => {
    if (!userId) return undefined
    let alive = true
    const painted = peekPlatformSummary(userId) !== undefined
    // A retry tap (reload > 0) always refetches.
    getPlatformSummaryCached(userId, { force: reload > 0 })
      .then((rows) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setFetched((prev) =>
              prev.userId === userId && !prev.error && sameData(prev.rows, rows)
                ? prev
                : { userId, rows, error: false },
            )
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => {
        console.error('[achievements] summary failed:', err)
        // Cached numbers already on screen stay; no error banner swap.
        if (alive) {
          setFetched((prev) =>
            prev.userId === userId && !prev.error ? prev : { userId, rows: [], error: true },
          )
        }
      })
    return () => {
      alive = false
    }
  }, [userId, reload])

  const hasData = Boolean(userId) && fetched.userId === userId
  const loading = resolving || (Boolean(userId) && !hasData)
  const failed = hasData && fetched.error

  const rows = useMemo(
    () => (hasData ? fetched.rows : []).filter((row) => ACHIEVEMENT_PROVIDERS.includes(row.provider)),
    [hasData, fetched.rows],
  )
  const visibleRows = useMemo(() => rows.filter((row) => row.achievementsVisible), [rows])

  const hasAll = visibleRows.length >= 2
  const isTab = (tab) =>
    typeof tab === 'string' &&
    ((tab === 'all' && hasAll) || visibleRows.some((row) => row.provider === tab))

  let defaultTab = 'all'
  const mainRow = visibleRows.find((row) => row.isMain)
  if (isTab(location.state?.tab)) defaultTab = location.state.tab
  else if (mainRow) defaultTab = mainRow.provider
  else if (!hasAll && visibleRows[0]) defaultTab = visibleRows[0].provider
  const tab = isTab(picked) ? picked : defaultTab

  // The saved sorts and count belong to the saved tab only, and only until the
  // user picks another tab (the new tab then starts with its own defaults).
  const restored = restoreRef.current && restoreRef.current.tab === tab ? restoreRef.current : null

  const pick = (next) => {
    if (next === tab) return
    restoreRef.current = null
    setPicked(next)
    save({
      tab: next,
      allSort: 'rarest',
      allCount: UNLOCKS_PAGE,
      gamesSort: 'recent',
      gameFlags: NO_FLAGS,
      count: GAMES_PAGE,
    })
  }

  const settled = !loading && !failed && visibleRows.length > 0
  useEffect(() => {
    if (settled) save({ tab })
  }, [settled, tab, save])

  const total = visibleRows.reduce((sum, row) => sum + unlockedOf(row), 0)
  let subtitle = null
  if (visibleRows.length >= 2) subtitle = `${formatCount(total)} across ${visibleRows.length} platforms`
  else if (visibleRows.length === 1) {
    subtitle = `${formatCount(total)} ${visibleRows[0].provider === 'psn' ? 'trophies' : 'achievements'}`
  }

  const name = user?.display_name || user?.username || 'This player'
  const activeRow = visibleRows.find((row) => row.provider === tab) || null

  let content = null
  if (failed) {
    content = (
      <div className="ach-page__inline">
        <InlineErrorBanner
          message={LOAD_ERROR}
          onRetry={() => {
            setFetched({ userId: null, rows: [], error: false })
            setReload((n) => n + 1)
          }}
        />
      </div>
    )
  } else if (visibleRows.length === 0) {
    content = isOwnProfile ? null : (
      <p className="ach-page__private">{name} keeps achievements private.</p>
    )
  } else {
    content = (
      <>
        <div className="ach-page__tabs" role="tablist" aria-label="Platforms">
          {hasAll ? (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'all'}
              className={`ach-page__tab${tab === 'all' ? ' ach-page__tab--active' : ''}`}
              onClick={() => pick('all')}
            >
              All
            </button>
          ) : null}
          {visibleRows.map((row) => (
            <button
              key={row.provider}
              type="button"
              role="tab"
              aria-selected={tab === row.provider}
              className={`ach-page__tab${tab === row.provider ? ' ach-page__tab--active' : ''}`}
              onClick={() => pick(row.provider)}
            >
              {PLATFORM_NAMES[row.provider]}
            </button>
          ))}
        </div>
        <ContentSwap swapKey={`${userId}:${tab}`} className="ach-page__pane">
          {tab === 'all' ? (
            <AllTab
              rows={visibleRows}
              userId={userId}
              onSelectTab={pick}
              onOpenItem={setSelected}
              initialSort={restored?.allSort}
              initialCount={restored?.allCount}
              onViewChange={save}
            />
          ) : activeRow ? (
            <PlatformTab
              row={activeRow}
              userId={userId}
              onOpenItem={setSelected}
              initialSort={restored?.gamesSort}
              initialFlags={restored?.gameFlags}
              initialCount={restored?.count}
              onViewChange={save}
            />
          ) : null}
        </ContentSwap>
      </>
    )
  }

  return (
    <div className="ach-page">
      <header className="ach-page__header">
        <AchIconButton
          label="Go back"
          icon={<LuChevronLeft aria-hidden="true" />}
          onClick={() => navigate(-1)}
        />
        <div className="ach-page__header-center">
          <h1 className="ach-page__title text-title">Achievements</h1>
          {!loading && !failed && subtitle ? (
            <p className="ach-page__subtitle text-caption">{subtitle}</p>
          ) : null}
        </div>
        <span className="ach-page__spacer" aria-hidden="true" />
      </header>

      <div className="ach-page__body">
        <Arrive ready={!loading} placeholder={<PageSkeleton />}>
          {content}
        </Arrive>
      </div>

      <AchievementDetailModal
        item={selected}
        isOpen={!!selected}
        onClose={() => setSelected(null)}
        gamePath={
          selected?.provider && selected.gameId
            ? `${location.pathname.replace(/\/+$/, '')}/${selected.provider}/${encodeURIComponent(selected.gameId)}`
            : undefined
        }
      />
    </div>
  )
}

export default AchievementsPage
