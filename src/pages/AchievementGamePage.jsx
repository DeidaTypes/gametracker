import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu'
import { Gamepad2 } from 'lucide-react'
import { runAfterSlide } from '../motion/xMotion'
import useAchievementsViewState from '../hooks/useAchievementsViewState'
import {
  getCoversByIgdbIdsCached,
  getPlatformGameAchievementsCached,
  getPlatformGamesCached,
  peekPlatformCover,
  peekPlatformGameAchievements,
  peekPlatformGames,
} from '../services/platformService'
import {
  ACHIEVEMENT_PROVIDERS,
  PLATFORM_NAMES,
  filterAchievements,
  formatCount,
  formatHours,
  formatLastPlayed,
  gameProgress,
  nextUp,
} from '../utils/platformDisplay'
import { AchButton, AchChip, AchIconButton, AchSegment } from '../components/AchUi'
import AchievementRow from '../components/AchievementRow'
import AchievementDetailModal from '../components/AchievementDetailModal'
import InlineErrorBanner from '../components/InlineErrorBanner'
import Skeleton from '../components/Skeleton'
import { Arrive } from '../components/motion/ContentSwap'
import { sameData, useNearView, useRouteUserWithCache } from './AchievementsPage'
import './AchievementsPage.css'
import './AchievementGamePage.css'

const PAGE_SIZE = 30
const LOAD_ERROR = "Couldn't load. Tap to retry."

const TAB_OPTIONS = ['unlocked', 'locked']
const CHIP_OPTIONS = ['all', 'rare']

function decode(value) {
  try {
    return decodeURIComponent(value || '')
  } catch {
    return ''
  }
}

/** 'Dec 2, 2026', or null when the date is missing or invalid. */
function formatDate(iso) {
  if (!iso) return null
  const when = new Date(iso)
  if (Number.isNaN(when.getTime())) return null
  return when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/** The text under an achievement's name: its description, else the unlock date. */
function rowSub(item) {
  if (item.description) return item.description
  const when = item.unlocked ? formatDate(item.unlockedAt) : null
  return when ? `Unlocked ${when}` : ''
}

function Cover({ url, loading }) {
  if (url) {
    return (
      <img
        className="ach-page__cover ach-game__cover"
        src={url}
        alt=""
        loading="lazy"
        decoding="async"
      />
    )
  }
  return (
    <span className="ach-page__cover ach-page__cover--empty ach-game__cover" aria-hidden="true">
      {loading ? null : <Gamepad2 size={24} />}
    </span>
  )
}

function Hero({ game, cover, coverLoading }) {
  const progress = gameProgress(game)
  const last = formatLastPlayed(game.lastPlayedAt)
  const state = progress.complete ? 'Completed' : `${formatCount(progress.left)} to go`
  const line = [state, last ? `last played ${last}` : null].filter(Boolean).join(' · ')
  const hasAchievements = progress.total > 0

  return (
    <div className="ach-game__hero">
      <Cover url={cover} loading={coverLoading} />
      <div className="ach-game__hero-text">
        {hasAchievements ? (
          <>
            <p className="ach-game__count">
              <span className="ach-game__count-main">
                <b>{formatCount(progress.unlocked)}</b>
                <span>of {formatCount(progress.total)}</span>
              </span>
              <span className="ach-game__pct">{progress.pct}%</span>
            </p>
            <span className="ach-game__bar" aria-hidden="true">
              <span className="ach-game__bar-fill" style={{ width: `${progress.pct}%` }} />
            </span>
            <p className="ach-game__line">{line}</p>
          </>
        ) : (
          <>
            <p className="ach-game__count">
              <span className="ach-game__count-main">
                <span>No achievements</span>
              </span>
            </p>
            {last ? <p className="ach-game__line">{`last played ${last}`}</p> : null}
          </>
        )}
      </div>
    </div>
  )
}

function RowSkeletons({ count }) {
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

function PageSkeleton() {
  return (
    <div className="ach-game" aria-busy="true">
      <div className="ach-game__hero">
        <Skeleton className="ach-game__cover" />
        <div className="ach-game__hero-text">
          <Skeleton width="45%" height={22} />
          <Skeleton width="100%" height={8} />
          <Skeleton width="60%" height={13} />
        </div>
      </div>
      <RowSkeletons count={4} />
    </div>
  )
}

function AchievementGamePage() {
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams()

  const provider = params.provider
  const gameId = decode(params.gameId)
  const validProvider = ACHIEVEMENT_PROVIDERS.includes(provider)
  const { userId, resolving } = useRouteUserWithCache(
    (id) =>
      validProvider &&
      Boolean(gameId) &&
      peekPlatformGames(id, provider) !== undefined &&
      peekPlatformGameAchievements(id, provider, gameId) !== undefined,
  )

  // The game row that was tapped: gives the header and numbers at once.
  const stateGame = useMemo(() => {
    const game = location.state?.game
    return game && String(game.gameId) === gameId ? game : null
  }, [location.state, gameId])
  const stateGameRef = useRef(stateGame)
  stateGameRef.current = stateGame

  // Back from the Game page returns to the same tab, chip and loaded rows, so
  // the page is as tall as it was when App.jsx puts the scroll offset back.
  // Kept per history entry; a fresh visit finds none.
  const { saved, save } = useAchievementsViewState(location.key)
  const [retry, setRetry] = useState(0)
  const key = `${userId}:${provider}:${gameId}:${retry}`

  // Anything the cache already holds is on the first render (no skeleton).
  const [data, setData] = useState(() => {
    const games = userId && validProvider ? peekPlatformGames(userId, provider) : undefined
    const items = userId && validProvider ? peekPlatformGameAchievements(userId, provider, gameId) : undefined
    if (!games || !items) return { key: '', game: null, items: [], error: false }
    const game = games.find((g) => String(g.gameId) === gameId) || null
    return { key, game, items, error: false }
  })
  const [cover, setCover] = useState(() => {
    const id = Number(data.game?.igdbGameId)
    const url = id ? peekPlatformCover(id) : undefined
    return url === undefined ? { id: null, url: null } : { id, url }
  })
  const [picked, setPicked] = useState(() => (TAB_OPTIONS.includes(saved?.tab) ? saved.tab : null))
  const [chip, setChip] = useState(() => (CHIP_OPTIONS.includes(saved?.chip) ? saved.chip : 'all'))
  const [count, setCount] = useState(() =>
    Number.isFinite(saved?.count) && saved.count > PAGE_SIZE ? Math.floor(saved.count) : PAGE_SIZE,
  )
  const [selected, setSelected] = useState(null)
  const [sentinel, setSentinel] = useState(null)
  const shown = useRef(data)
  shown.current = data

  useEffect(() => {
    if (!validProvider || !userId || !gameId) return undefined
    let alive = true
    const force = retry > 0
    const early = stateGameRef.current?.igdbGameId
      ? getCoversByIgdbIdsCached([stateGameRef.current.igdbGameId])
      : null
    Promise.all([
      getPlatformGamesCached(userId, provider, { force }),
      getPlatformGameAchievementsCached(userId, provider, gameId, { force }),
    ])
      .then(([games, items]) => {
        if (!alive) return
        const game = games.find((g) => String(g.gameId) === gameId) || null
        runAfterSlide(
          () => {
            if (!alive) return
            // Same data as on screen: nothing changes, nothing re-renders.
            setData((prev) =>
              prev.key === key && !prev.error && sameData(prev.game, game) && sameData(prev.items, items)
                ? prev
                : { key, game, items, error: false },
            )
          },
          { placeholder: shown.current.key !== key },
        )
        const id = game?.igdbGameId
        if (!id) return
        const pending =
          early && Number(stateGameRef.current?.igdbGameId) === id ? early : getCoversByIgdbIdsCached([id])
        pending.then((found) => {
          if (!alive) return
          const url = found.get(String(id)) || null
          setCover((prev) => (prev.id === id && prev.url === url ? prev : { id, url }))
        })
      })
      .catch((err) => {
        console.error('[achievements] game failed:', err)
        // What is already on screen stays; the error banner is only for an empty page.
        if (alive) {
          setData((prev) => (prev.key === key && !prev.error ? prev : { key, game: null, items: [], error: true }))
        }
      })
    return () => {
      alive = false
    }
  }, [userId, provider, gameId, validProvider, key, retry])

  const unavailable = !validProvider || (!resolving && !userId)
  const loaded = data.key === key
  const loading = !unavailable && (resolving || !loaded)
  const failed = !unavailable && loaded && data.error
  const missing = unavailable || (loaded && !data.error && !data.game)
  const game = loaded && !data.error ? data.game : stateGame

  const items = useMemo(() => {
    if (!data.game || data.key !== key) return []
    return data.items.map((item) => ({
      ...item,
      provider,
      gameId,
      gameTitle: data.game.title ?? null,
      igdbGameId: data.game.igdbGameId ?? null,
    }))
  }, [data, key, provider, gameId])

  const unlockedCount = useMemo(() => items.filter((i) => i.unlocked).length, [items])
  const lockedCount = items.length - unlockedCount
  const upNext = useMemo(() => nextUp(items), [items])
  const tab = picked || (unlockedCount === 0 && lockedCount > 0 ? 'locked' : 'unlocked')
  const list = useMemo(() => filterAchievements(items, { tab, chip }), [items, tab, chip])
  const visible = useMemo(() => list.slice(0, count), [list, count])

  const showMore = useCallback(() => setCount((n) => n + PAGE_SIZE), [])
  useEffect(() => {
    if (count > PAGE_SIZE) save({ count })
  }, [count, save])
  useNearView(sentinel, showMore)

  const pickTab = (next) => {
    if (!TAB_OPTIONS.includes(next) || next === tab) return
    setPicked(next)
    setCount(PAGE_SIZE)
    save({ tab: next, count: PAGE_SIZE })
  }
  const pickChip = (next) => {
    if (next === chip) return
    setChip(next)
    setCount(PAGE_SIZE)
    save({ chip: next, count: PAGE_SIZE })
  }

  const platformName = PLATFORM_NAMES[provider] || provider
  const hours = game ? formatHours(game.minutes) : null
  const title = !unavailable && game?.title ? game.title : 'Achievements'
  const subtitle = !unavailable && game ? `${platformName}${hours ? ` · ${hours} played` : ''}` : null

  const progress = gameProgress(game)
  let emptyLine = 'Nothing here yet'
  if (tab === 'locked' && lockedCount === 0 && progress.unlocked < progress.total) {
    emptyLine = "This platform doesn't list the locked ones for this game."
  }

  const coverId = game?.igdbGameId ?? null
  const coverUrl = coverId && cover.id === coverId ? cover.url : null
  const coverLoading = Boolean(coverId) && cover.id !== coverId

  let content
  if (missing) {
    content = <p className="ach-page__private">Nothing to show here</p>
  } else if (failed) {
    content = (
      <div className="ach-game">
        <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
      </div>
    )
  } else if (game) {
    content = (
      <div className="ach-game">
        <Hero game={game} cover={coverUrl} coverLoading={coverLoading} />

        {game.igdbGameId ? (
          <AchButton
            fullWidth
            iconAfter={<LuChevronRight />}
            onClick={() => navigate(`/game/${game.igdbGameId}`)}
          >
            Game page
          </AchButton>
        ) : null}

        {upNext.length > 0 ? (
          <div className="ach-game__block">
            <div className="ach-game__section">
              <h2 className="ach-page__section-title">Next up</h2>
              <span className="ach-game__note">Easiest of what&apos;s left</span>
            </div>
            <div className="ach-page__box">
              {upNext.map((item) => (
                <AchievementRow
                  key={item.achievementId}
                  item={item}
                  onOpen={setSelected}
                  sub={rowSub(item)}
                  locked
                />
              ))}
            </div>
          </div>
        ) : null}

        <AchSegment
          ariaLabel="Achievements"
          value={tab}
          onChange={pickTab}
          options={[
            { id: 'unlocked', label: 'Unlocked', count: unlockedCount },
            { id: 'locked', label: 'Locked', count: lockedCount },
          ]}
        />

        <div className="ach-game__chips">
          <AchChip selected={chip === 'all'} onClick={() => pickChip('all')}>
            All
          </AchChip>
          <AchChip selected={chip === 'rare'} onClick={() => pickChip('rare')}>
            Rare and up
          </AchChip>
        </div>

        <div className="ach-page__box">
          {visible.length > 0 ? (
            <>
              {visible.map((item) => (
                <AchievementRow
                  key={item.achievementId}
                  item={item}
                  onOpen={setSelected}
                  sub={rowSub(item)}
                  locked={!item.unlocked}
                />
              ))}
              {count < list.length ? (
                <div ref={setSentinel} className="ach-page__sentinel" aria-hidden="true" />
              ) : null}
            </>
          ) : (
            <p className="ach-game__empty">{emptyLine}</p>
          )}
        </div>
      </div>
    )
  } else {
    content = null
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
          <h1 className="ach-page__title ach-game__title text-title">{title}</h1>
          {subtitle ? (
            <p className="ach-page__subtitle ach-game__subtitle text-caption">{subtitle}</p>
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
      />
    </div>
  )
}

export default AchievementGamePage
