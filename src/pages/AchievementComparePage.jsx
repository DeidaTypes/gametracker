import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft } from 'react-icons/lu'
import { runAfterSlide } from '../motion/xMotion'
import { useAuth } from '../contexts/AuthContext'
import { useCachedResource } from '../hooks/useCachedResource'
import { getUserById } from '../services/userService'
import {
  getGameCircleCached,
  getPlatformGameAchievementsCached,
  getPlatformGamesCached,
  peekGameCircle,
  peekPlatformGameAchievements,
  peekPlatformGames,
} from '../services/platformService'
import { ACHIEVEMENT_PROVIDERS, PLATFORM_NAMES, compareAchievements } from '../utils/platformDisplay'
import { AchChip, AchIconButton, AchSegment } from '../components/AchUi'
import AchievementRow from '../components/AchievementRow'
import AchievementDetailModal from '../components/AchievementDetailModal'
import InlineErrorBanner from '../components/InlineErrorBanner'
import Skeleton from '../components/Skeleton'
import { Arrive } from '../components/motion/ContentSwap'
import { sameData, useNearView } from './AchievementsPage'
import './AchievementsPage.css'
import './AchievementComparePage.css'

const PAGE_SIZE = 30
const LOAD_ERROR = "Couldn't load. Tap to retry."
// The three lists, in the order of the segment.
const SIDES = ['onlyMe', 'onlyThem', 'both']

function decode(value) {
  try {
    return decodeURIComponent(value || '')
  } catch {
    return ''
  }
}

function findGame(games, gameId) {
  return (Array.isArray(games) ? games : []).find((g) => String(g.gameId) === gameId) || null
}

const makeKey = (me, otherId, provider, gameId, retry) => `${me}:${otherId}:${provider}:${gameId}:${retry}`

/**
 * Everything both lists need, from the cache alone (null when either list has
 * never loaded this session), so a Back or a remount paints with no
 * placeholder.
 */
function readSeed(me, otherId, provider, gameId) {
  if (!me || !otherId || !provider || !gameId) return null
  const mine = peekPlatformGameAchievements(me, provider, gameId)
  const theirs = peekPlatformGameAchievements(otherId, provider, gameId)
  if (mine === undefined || theirs === undefined) return null
  return {
    mine,
    theirs,
    mineGame: findGame(peekPlatformGames(me, provider), gameId),
    theirGame: findGame(peekPlatformGames(otherId, provider), gameId),
    error: false,
  }
}

const EMPTY = { key: '', mine: [], theirs: [], mineGame: null, theirGame: null, error: false }

/** The text under an achievement's name. */
function rowSub(item) {
  return item.description || ''
}

function personName(person) {
  return person?.username || person?.displayName || person?.display_name || 'them'
}

function CompareSkeleton() {
  return (
    <div className="ach-cmp" aria-busy="true">
      <Skeleton className="ach-cmp__sk-who" />
      <Skeleton className="ach-cmp__sk-seg" />
      <div className="ach-page__box" aria-hidden="true">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="ach-page__row ach-page__row--sk">
            <Skeleton width={40} height={40} style={{ borderRadius: 10 }} />
            <span className="ach-page__row-text">
              <Skeleton width="55%" height={15} />
              <Skeleton width="40%" height={13} />
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function AchievementComparePage() {
  const navigate = useNavigate()
  const location = useLocation()
  const params = useParams()
  const { user: authUser } = useAuth()
  const me = authUser?.id || null

  const provider = params.provider
  const gameId = decode(params.gameId)
  const validProvider = ACHIEVEMENT_PROVIDERS.includes(provider)
  const [otherId, setOtherId] = useState(() => decode(params.otherUserId))
  const ready = validProvider && Boolean(gameId) && Boolean(me) && Boolean(otherId)

  const [retry, setRetry] = useState(0)
  const key = makeKey(me, otherId, provider, gameId, retry)

  // Anything the cache already holds is on the first render (no skeleton).
  const [data, setData] = useState(() => {
    const seed = ready ? readSeed(me, otherId, provider, gameId) : null
    return seed ? { key, ...seed } : EMPTY
  })
  const shown = useRef(data)
  shown.current = data

  const [circle, setCircle] = useState(() =>
    me && validProvider && gameId ? peekGameCircle(me, provider, gameId) : undefined,
  )
  const [picked, setPicked] = useState(null)
  const [count, setCount] = useState(PAGE_SIZE)
  const [selected, setSelected] = useState(null)
  const [sentinel, setSentinel] = useState(null)

  // Both players' lists, then each one's game row (title, IGDB id).
  useEffect(() => {
    if (!ready) return undefined
    let alive = true
    const force = retry > 0
    Promise.all([
      getPlatformGameAchievementsCached(me, provider, gameId, { force }),
      // A list the viewer may not see comes back empty; a failed read counts as not visible.
      getPlatformGameAchievementsCached(otherId, provider, gameId).catch(() => []),
      getPlatformGamesCached(me, provider).catch(() => []),
      getPlatformGamesCached(otherId, provider).catch(() => []),
    ])
      .then(([mine, theirs, myGames, theirGames]) => {
        if (!alive) return
        const next = {
          key,
          mine,
          theirs,
          mineGame: findGame(myGames, gameId),
          theirGame: findGame(theirGames, gameId),
          error: false,
        }
        runAfterSlide(
          () => {
            if (!alive) return
            // Same data as on screen: nothing changes, nothing re-renders.
            setData((prev) => (prev.key === key && !prev.error && sameData(prev, next) ? prev : next))
          },
          { placeholder: shown.current.key !== key },
        )
      })
      .catch((err) => {
        console.error('[achievements] compare failed:', err)
        // What is already on screen stays; the error banner is only for an empty page.
        if (alive) setData((prev) => (prev.key === key && !prev.error ? prev : { ...EMPTY, key, error: true }))
      })
    return () => {
      alive = false
    }
  }, [ready, me, otherId, provider, gameId, key, retry])

  // The followed people who have this game (the chips).
  useEffect(() => {
    if (!me || !validProvider || !gameId) return undefined
    let alive = true
    const painted = peekGameCircle(me, provider, gameId) !== undefined
    getGameCircleCached(me, provider, gameId)
      .then((list) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (alive) setCircle((prev) => (sameData(prev, list) ? prev : list))
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => console.error('[achievements] circle failed:', err))
    return () => {
      alive = false
    }
  }, [me, provider, gameId, validProvider])

  const people = Array.isArray(circle) ? circle : []
  const circlePerson = people.find((p) => p.userId === otherId)?.profile || null
  const fetchKey = otherId && !circlePerson ? `ach:cmp:user:${otherId}` : null
  const { data: fetchedUser } = useCachedResource(fetchKey, () => getUserById(otherId), {
    enabled: Boolean(fetchKey),
  })
  const name = personName(circlePerson || fetchedUser)

  const loaded = data.key === key
  const failed = loaded && data.error
  const mine = loaded ? data.mine : EMPTY.mine
  const theirs = loaded ? data.theirs : EMPTY.theirs
  const platformName = PLATFORM_NAMES[provider] || provider
  // Either side missing the game (or hiding it) leaves nothing to compare.
  const comparable = loaded && !failed && mine.length > 0 && theirs.length > 0

  const game = loaded ? data.mineGame || data.theirGame : null
  const gameTitle = game?.title || (location.state?.title ?? null)
  const igdbGameId = game?.igdbGameId ?? location.state?.igdbGameId ?? null

  const groups = useMemo(() => {
    if (!comparable) return { onlyMe: [], onlyThem: [], both: [] }
    const result = compareAchievements(mine, theirs)
    // Every row is the achievement as the viewer sees it: one only they have
    // is still locked for you. The popup reads these fields.
    const withGame = (entry, mineHas) => ({
      ...entry,
      ...(mineHas ? null : { unlocked: false, unlockedAt: null }),
      provider,
      gameId,
      gameTitle: gameTitle ?? null,
      igdbGameId: igdbGameId ?? null,
    })
    return {
      onlyMe: result.onlyMe.map((e) => withGame(e, true)),
      onlyThem: result.onlyThem.map((e) => withGame(e, false)),
      both: result.both.map((e) => withGame(e, true)),
    }
  }, [comparable, mine, theirs, provider, gameId, gameTitle, igdbGameId])

  const tab = SIDES.includes(picked) ? picked : SIDES.find((id) => groups[id].length > 0) || 'both'
  const list = groups[tab]
  const visible = useMemo(() => list.slice(0, count), [list, count])

  const showMore = useCallback(() => setCount((n) => n + PAGE_SIZE), [])
  useNearView(sentinel, showMore)

  const pickTab = (next) => {
    if (!SIDES.includes(next) || next === tab) return
    setPicked(next)
    setCount(PAGE_SIZE)
  }

  // In-page state only: the chips change who you compare with; the address stays.
  const pickPerson = (id) => {
    if (id === otherId) return
    const seed = readSeed(me, id, provider, gameId)
    // A warm cache paints the other person's lists in the same frame.
    setData(seed ? { key: makeKey(me, id, provider, gameId, retry), ...seed } : EMPTY)
    setOtherId(id)
    setCount(PAGE_SIZE)
  }

  const myUnlocked = mine.filter((i) => i.unlocked).length
  const theirUnlocked = theirs.filter((i) => i.unlocked).length
  const bar = (unlocked, total) => `${total > 0 ? Math.round((unlocked / total) * 100) : 0}%`

  const unavailable = !validProvider || !gameId || !me || !otherId
  let content
  if (unavailable) {
    content = <p className="ach-page__private">Nothing to show here</p>
  } else if (failed) {
    content = (
      <div className="ach-cmp">
        <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
      </div>
    )
  } else {
    content = (
      <div className="ach-cmp">
        {comparable ? (
          <>
            <div className="ach-page__box ach-cmp__who">
              <div className="ach-cmp__who-row">
                <span className="ach-cmp__who-name">You</span>
                <span className="ach-cmp__bar" aria-hidden="true">
                  <span
                    className="ach-cmp__bar-fill ach-cmp__bar-fill--you"
                    style={{ width: bar(myUnlocked, mine.length) }}
                  />
                </span>
                <span className="ach-cmp__who-count">{myUnlocked}</span>
              </div>
              <div className="ach-cmp__who-row">
                <span className="ach-cmp__who-name">{name}</span>
                <span className="ach-cmp__bar" aria-hidden="true">
                  <span
                    className="ach-cmp__bar-fill ach-cmp__bar-fill--them"
                    style={{ width: bar(theirUnlocked, theirs.length) }}
                  />
                </span>
                <span className="ach-cmp__who-count">{theirUnlocked}</span>
              </div>
            </div>

            <AchSegment
              ariaLabel="Compare"
              value={tab}
              onChange={pickTab}
              options={[
                { id: 'onlyMe', label: 'Only you', count: groups.onlyMe.length },
                { id: 'onlyThem', label: `Only ${name}`, count: groups.onlyThem.length },
                { id: 'both', label: 'Both', count: groups.both.length },
              ]}
            />

            <div className="ach-page__box">
              {visible.length > 0 ? (
                <>
                  {visible.map((item) => {
                    const youHave = tab !== 'onlyThem'
                    const theyHave = tab !== 'onlyMe'
                    return (
                      <div
                        key={item.achievementId}
                        className="ach-cmp__item"
                        role="group"
                        aria-label={`${item.name}. You: ${youHave ? 'unlocked' : 'locked'}. ${name}: ${
                          theyHave ? 'unlocked' : 'locked'
                        }.`}
                      >
                        <AchievementRow
                          item={{ ...item, percent: null }}
                          onOpen={() => setSelected(item)}
                          sub={rowSub(item)}
                          locked={!item.unlocked}
                        />
                        <span className="ach-cmp__dots" aria-hidden="true">
                          <span className={`ach-cmp__dot ach-cmp__dot--you${youHave ? ' ach-cmp__dot--on' : ''}`} />
                          <span className={`ach-cmp__dot ach-cmp__dot--them${theyHave ? ' ach-cmp__dot--on' : ''}`} />
                        </span>
                      </div>
                    )
                  })}
                  {count < list.length ? (
                    <div ref={setSentinel} className="ach-page__sentinel" aria-hidden="true" />
                  ) : null}
                </>
              ) : (
                <p className="ach-cmp__empty">Nothing here yet</p>
              )}
            </div>
          </>
        ) : (
          <p className="ach-cmp__muted">{`You both need this game on ${platformName} to compare`}</p>
        )}
      </div>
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
          <h1 className="ach-page__title ach-cmp__title text-title">Compare</h1>
          {gameTitle ? (
            <p className="ach-page__subtitle ach-cmp__title text-caption">{gameTitle}</p>
          ) : null}
        </div>
        <span className="ach-page__spacer" aria-hidden="true" />
      </header>

      <div className="ach-page__body">
      {!unavailable && people.length > 1 ? (
        <div className="ach-cmp__chips">
          {people.map((person) => (
            <AchChip
              key={person.userId}
              selected={person.userId === otherId}
              onClick={() => pickPerson(person.userId)}
            >
              {personName(person.profile)}
            </AchChip>
          ))}
        </div>
      ) : null}

        <Arrive ready={unavailable || loaded} placeholder={<CompareSkeleton />}>
          {content}
        </Arrive>
      </div>

      <AchievementDetailModal item={selected} isOpen={!!selected} onClose={() => setSelected(null)} />
    </div>
  )
}

export default AchievementComparePage
