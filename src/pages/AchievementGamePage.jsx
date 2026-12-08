import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu'
import { Gamepad2 } from 'lucide-react'
import { useProfileRouteUser } from '../hooks/useProfileRouteUser'
import {
  getCoversByIgdbIds,
  getPlatformGameAchievements,
  getPlatformGames,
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
import { useNearView } from './AchievementsPage'
import './AchievementsPage.css'
import './AchievementGamePage.css'

const PAGE_SIZE = 30
const LOAD_ERROR = "Couldn't load. Tap to retry."

const TAB_OPTIONS = ['unlocked', 'locked']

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
  const { userId, resolving } = useProfileRouteUser()

  const provider = params.provider
  const gameId = decode(params.gameId)
  const validProvider = ACHIEVEMENT_PROVIDERS.includes(provider)

  // The game row that was tapped: gives the header and numbers at once.
  const stateGame = useMemo(() => {
    const game = location.state?.game
    return game && String(game.gameId) === gameId ? game : null
  }, [location.state, gameId])
  const stateGameRef = useRef(stateGame)
  stateGameRef.current = stateGame

  const [retry, setRetry] = useState(0)
  const [data, setData] = useState({ key: '', game: null, items: [], error: false })
  const [cover, setCover] = useState({ id: null, url: null })
  const [picked, setPicked] = useState(null)
  const [chip, setChip] = useState('all')
  const [count, setCount] = useState(PAGE_SIZE)
  const [selected, setSelected] = useState(null)
  const [sentinel, setSentinel] = useState(null)

  const key = `${userId}:${provider}:${gameId}:${retry}`

  useEffect(() => {
    if (!validProvider || !userId || !gameId) return undefined
    let alive = true
    const early = stateGameRef.current?.igdbGameId
      ? getCoversByIgdbIds([stateGameRef.current.igdbGameId])
      : null
    Promise.all([
      getPlatformGames(userId, provider),
      getPlatformGameAchievements(userId, provider, gameId),
    ])
      .then(([games, items]) => {
        if (!alive) return
        const game = games.find((g) => String(g.gameId) === gameId) || null
        setData({ key, game, items, error: false })
        const id = game?.igdbGameId
        if (!id) return
        const pending =
          early && Number(stateGameRef.current?.igdbGameId) === id ? early : getCoversByIgdbIds([id])
        pending.then((found) => {
          if (alive) setCover({ id, url: found.get(String(id)) || null })
        })
      })
      .catch((err) => {
        console.error('[achievements] game failed:', err)
        if (alive) setData({ key, game: null, items: [], error: true })
      })
    return () => {
      alive = false
    }
  }, [userId, provider, gameId, validProvider, key])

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
  useNearView(sentinel, showMore)

  const pickTab = (next) => {
    if (!TAB_OPTIONS.includes(next) || next === tab) return
    setPicked(next)
    setCount(PAGE_SIZE)
  }
  const pickChip = (next) => {
    if (next === chip) return
    setChip(next)
    setCount(PAGE_SIZE)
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
