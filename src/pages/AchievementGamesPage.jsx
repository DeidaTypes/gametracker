import React, { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft } from 'react-icons/lu'
import { runAfterSlide } from '../motion/xMotion'
import useAchievementsViewState from '../hooks/useAchievementsViewState'
import {
  getCoversByIgdbIdsCached,
  getPlatformGamePrefsCached,
  getPlatformGamesCached,
  peekPlatformCovers,
  peekPlatformGamePrefs,
  peekPlatformGames,
} from '../services/platformService'
import {
  ACHIEVEMENT_PROVIDERS,
  PLATFORM_NAMES,
  filterGames,
  formatCount,
  sortGames,
  withGamePrefs,
} from '../utils/platformDisplay'
import SearchField from '../components/SearchField'
import AchievementViewModal, { GAME_GROUPS, GAME_SORTS } from '../components/AchievementViewModal'
import { AchIconButton, AchTextAction } from '../components/AchUi'
import InlineErrorBanner from '../components/InlineErrorBanner'
import { Arrive } from '../components/motion/ContentSwap'
import {
  GAMES_PAGE,
  LOAD_ERROR,
  NO_FLAGS,
  GameRow,
  GameRowSkeletons,
  displayGroups,
  mainScrollTop,
  sameData,
  useNearView,
  useRouteUserWithCache,
  validFlags,
  validSort,
} from './AchievementsPage'
import './AchievementsPage.css'

/** Lower case, accents removed, trimmed: how titles and the search text are compared. */
function fold(text) {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

/** The games whose title contains the search text anywhere (all of them when it is empty). */
function matchTitles(games, query) {
  const needle = fold(query)
  if (!needle) return games
  return games.filter((game) => fold(game.title).includes(needle))
}

/** The rows after the view (filters + sort) and the search, in display order. */
function visibleRows(merged, { query, sort, flags }) {
  return matchTitles(sortGames(filterGames(merged, flags), sort), query)
}

function AchievementGamesPage() {
  const navigate = useNavigate()
  const location = useLocation()
  const { provider } = useParams()
  const validProvider = ACHIEVEMENT_PROVIDERS.includes(provider)
  const { userId, isOwnProfile, resolving } = useRouteUserWithCache(
    (id) => validProvider && peekPlatformGames(id, provider) !== undefined,
  )

  // Per history entry: Back from a game lands on the same search, view, rows
  // and scroll. A fresh visit finds nothing and starts from the route state.
  const { saved, save } = useAchievementsViewState(location.key)
  const start = useRef(null)
  if (start.current === null) {
    const source = typeof saved?.sort === 'string' ? saved : location.state?.view
    start.current = {
      query: typeof saved?.query === 'string' ? saved.query : '',
      sort: validSort(GAME_SORTS, source?.sort, 'recent'),
      group: validSort(GAME_GROUPS, source?.group, 'none'),
      flags: validFlags(source?.flags),
      count:
        Number.isFinite(saved?.count) && saved.count > GAMES_PAGE ? Math.floor(saved.count) : GAMES_PAGE,
    }
  }

  const [query, setQuery] = useState(start.current.query)
  const [sort, setSort] = useState(start.current.sort)
  const [group, setGroup] = useState(start.current.group)
  const [flags, setFlags] = useState(start.current.flags)
  const [count, setCount] = useState(start.current.count)
  const [viewOpen, setViewOpen] = useState(false)
  const [retry, setRetry] = useState(0)
  const key = `${userId}:${provider}:${retry}`

  // Everything the cache already holds is on the first render, so a remount
  // (Back from a game) paints the list at its restored size, no skeleton.
  const [games, setGames] = useState(() => {
    const warm = userId && validProvider ? peekPlatformGames(userId, provider) : undefined
    return warm ? { key, items: warm, error: false } : { key: '', items: [], error: false }
  })
  const [prefsMap, setPrefsMap] = useState(() => (userId ? peekPlatformGamePrefs(userId) : undefined))
  const [covers, setCovers] = useState(() => {
    const warm = userId && validProvider ? peekPlatformGames(userId, provider) : undefined
    if (!warm) return new Map()
    const merged = withGamePrefs(warm, peekPlatformGamePrefs(userId), provider)
    const ids = displayGroups(visibleRows(merged, start.current), start.current.group, start.current.count)
      .flatMap((part) => part.items)
      .map((g) => g.igdbGameId)
    return peekPlatformCovers(ids)
  })
  const [sentinel, setSentinel] = useState(null)
  const requested = useRef(new Set())
  const mounted = useRef(true)
  const shown = useRef(games)
  shown.current = games

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    if (!validProvider || !userId) return undefined
    let alive = true
    getPlatformGamesCached(userId, provider, { force: retry > 0 })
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
          { placeholder: shown.current.key !== key },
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
  }, [userId, provider, validProvider, key, retry])

  useEffect(() => {
    if (!validProvider || !userId) return undefined
    let alive = true
    const painted = peekPlatformGamePrefs(userId) !== undefined
    getPlatformGamePrefsCached(userId, { force: retry > 0 })
      .then((map) => {
        if (!alive) return
        runAfterSlide(
          () => {
            if (!alive) return
            setPrefsMap((prev) => (prev && sameData([...prev], [...map]) ? prev : map))
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => {
        console.error('[achievements] game prefs failed:', err)
        // Without them the list simply shows no goals, pins or hidden games.
        if (alive) setPrefsMap((prev) => prev || new Map())
      })
    return () => {
      alive = false
    }
  }, [userId, validProvider, retry])

  const merged = useMemo(
    () => (games.key === key ? withGamePrefs(games.items, prefsMap, provider) : []),
    [games, key, prefsMap, provider],
  )
  const rows = useMemo(
    () => visibleRows(merged, { query, sort, flags }),
    [merged, query, sort, flags],
  )
  const groups = useMemo(() => displayGroups(rows, group, count), [rows, group, count])
  const onScreen = useMemo(() => groups.flatMap((part) => part.items), [groups])

  // Covers only for the rows on screen, so a long library is not 20 IGDB calls.
  useEffect(() => {
    const ids = onScreen.map((g) => g.igdbGameId).filter((id) => id && !requested.current.has(id))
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
  }, [onScreen])

  useEffect(() => {
    save({ query, sort, group, flags, count })
  }, [query, sort, group, flags, count, save])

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

  const showMore = useCallback(() => {
    setCount((n) => n + GAMES_PAGE)
  }, [])
  useNearView(sentinel, showMore)

  const unavailable = !validProvider || (!resolving && !userId)
  const loaded = games.key === key && prefsMap !== undefined
  const loading = !unavailable && (resolving || !loaded)
  const failed = !unavailable && loaded && games.error
  const empty = !unavailable && loaded && !games.error && games.items.length === 0
  const ready = !unavailable && loaded && !games.error && games.items.length > 0

  const filterCount = Object.values(flags).filter(Boolean).length
  const viewLabel = `${GAME_SORTS.find((s) => s.id === sort)?.label}${
    filterCount > 0 ? ` · ${filterCount} ${filterCount === 1 ? 'filter' : 'filters'}` : ''
  }`

  const title = PLATFORM_NAMES[provider] ? `${PLATFORM_NAMES[provider]} games` : 'Games'
  const subtitle = ready ? `${formatCount(games.items.length)} synced` : null

  const openGame = (game) => {
    // Record where the list is before leaving, so Back lands here.
    save({ scrollTop: mainScrollTop() })
    const base = location.pathname.replace(/\/+$/, '').replace(new RegExp(`/${provider}/games$`), '')
    navigate(`${base}/${provider}/${encodeURIComponent(game.gameId)}`, { state: { game } })
  }

  const changeQuery = (next) => {
    setQuery(next)
    setCount(GAMES_PAGE)
  }

  let content = null
  if (unavailable || empty) {
    content = <p className="ach-page__private">Nothing to show here</p>
  } else if (failed) {
    content = (
      <div className="ach-page__inline">
        <InlineErrorBanner message={LOAD_ERROR} onRetry={() => setRetry((n) => n + 1)} />
      </div>
    )
  } else if (ready) {
    content = (
      <>
        <div className="ach-games__search">
          <SearchField
            value={query}
            onChange={(e) => changeQuery(e.target.value)}
            onClear={() => changeQuery('')}
            placeholder={isOwnProfile ? 'Search your games' : 'Search games'}
            aria-label={isOwnProfile ? 'Search your games' : 'Search games'}
          />
        </div>

        <div className="ach-games__bar">
          <span>
            {formatCount(rows.length)} {rows.length === 1 ? 'game' : 'games'}
          </span>
          <AchTextAction onClick={() => setViewOpen(true)}>{viewLabel}</AchTextAction>
        </div>

        <div className="ach-page__box">
          {rows.length === 0 ? (
            <div className="ach-page__nomatch">
              <p className="ach-page__nomatch-text">No games match this view</p>
              <AchTextAction
                onClick={() => {
                  setQuery('')
                  setFlags(NO_FLAGS)
                  setCount(GAMES_PAGE)
                }}
              >
                Clear
              </AchTextAction>
            </div>
          ) : null}
          {groups.map((part) => (
            <Fragment key={part.label ?? 'all'}>
              {part.label ? <p className="ach-page__group">{part.label}</p> : null}
              {part.items.map((game) => (
                <GameRow
                  key={game.gameId}
                  game={game}
                  cover={game.igdbGameId ? covers.get(String(game.igdbGameId)) : null}
                  onOpen={openGame}
                />
              ))}
            </Fragment>
          ))}
          {count < rows.length ? (
            <div ref={setSentinel} className="ach-page__sentinel" aria-hidden="true" />
          ) : null}
        </div>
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
          <h1 className="ach-page__title text-title">{title}</h1>
          {subtitle ? <p className="ach-page__subtitle text-caption">{subtitle}</p> : null}
        </div>
        <span className="ach-page__spacer" aria-hidden="true" />
      </header>

      <div className="ach-page__body">
        <Arrive ready={!loading} placeholder={<GameRowSkeletons />}>
          {content}
        </Arrive>
      </div>

      {ready ? (
        <AchievementViewModal
          isOpen={viewOpen}
          onClose={() => setViewOpen(false)}
          games={merged}
          value={{ sort, group, flags }}
          userId={userId}
          isOwnProfile={isOwnProfile}
          onApply={({ sort: nextSort, group: nextGroup, flags: nextFlags }) => {
            setSort(validSort(GAME_SORTS, nextSort, 'recent'))
            setGroup(validSort(GAME_GROUPS, nextGroup, 'none'))
            setFlags(validFlags(nextFlags))
            setCount(GAMES_PAGE)
          }}
        />
      ) : null}
    </div>
  )
}

export default AchievementGamesPage
