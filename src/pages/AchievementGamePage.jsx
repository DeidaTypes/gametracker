import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { LuChevronLeft, LuChevronRight } from 'react-icons/lu'
import { Eye, EyeOff, Gamepad2, MoreVertical, Pin, Plus, Target } from 'lucide-react'
import { runAfterSlide } from '../motion/xMotion'
import useAchievementsViewState from '../hooks/useAchievementsViewState'
import {
  getCoversByIgdbIdsCached,
  getPlatformGameAchievementsCached,
  getPlatformGamePrefsCached,
  getPlatformGamesCached,
  peekPlatformCover,
  peekPlatformGameAchievements,
  peekPlatformGamePrefs,
  peekPlatformGames,
  setPlatformGamePref,
} from '../services/platformService'
import { logSession } from '../services/sessionService'
import {
  ACHIEVEMENT_PROVIDERS,
  PLATFORM_NAMES,
  filterAchievements,
  formatCount,
  formatHours,
  formatLastPlayed,
  gameProgress,
  goalLine,
  itemKey,
  nextUp,
} from '../utils/platformDisplay'
import { hapticImpact, hapticSuccess } from '../utils/haptics'
import { AchButton, AchChip, AchIconButton, AchSegment, AchTextAction } from '../components/AchUi'
import AchievementRow from '../components/AchievementRow'
import AchievementDetailModal, {
  useAchievementMarks,
  useShowcaseState,
} from '../components/AchievementDetailModal'
import AchievementGoalModal from '../components/AchievementGoalModal'
import AchievementShowcaseModal from '../components/AchievementShowcaseModal'
import MenuSheet from '../components/MenuSheet'
import { useConfirmSheet } from '../components/ConfirmSheet'
import LogSheet from '../components/home/LogSheet'
import { showToast } from '../components/Toast'
import InlineErrorBanner from '../components/InlineErrorBanner'
import Skeleton from '../components/Skeleton'
import { Arrive } from '../components/motion/ContentSwap'
import { sameData, useNearView, useRouteUserWithCache } from './AchievementsPage'
import './AchievementsPage.css'
import './AchievementGamePage.css'

const PAGE_SIZE = 30
const LOAD_ERROR = "Couldn't load. Tap to retry."

const TAB_OPTIONS = ['unlocked', 'locked']
const CHIP_OPTIONS = ['all', 'rare', 'notes']

const SAVE_ERROR = "Couldn't save. Try again."
const NO_PREF = { goal: false, goalDate: null, pinned: false, hidden: false }

/** This game's choices from the player's choices map (all off when it has no entry). */
function prefOf(map, provider, gameId) {
  return map?.get(`${provider}:${gameId}`) || NO_PREF
}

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
  const { userId, isOwnProfile, resolving } = useRouteUserWithCache(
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

  // The owner's notes, tracked achievements and Showcase picks (peek-seeded;
  // nothing is read for a visitor). They drive the popup's action tiles and
  // the "Your note" marks and chip.
  const marks = useAchievementMarks(userId, isOwnProfile)
  const showcaseState = useShowcaseState(userId, isOwnProfile)
  const [showcaseOpen, setShowcaseOpen] = useState(false)
  const showcaseCtx = useMemo(
    () => ({ ...showcaseState, onEdit: () => setShowcaseOpen(true) }),
    [showcaseState],
  )
  const noteKeys = useMemo(() => new Set(marks.notes ? marks.notes.keys() : []), [marks.notes])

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

  // This game's choices (goal, pin, hide), seeded from the cache's peek so a
  // back navigation paints them at once. Everyone reads them (a visitor sees
  // the goal); only the owner writes them.
  const [prefsState, setPrefsState] = useState(() => {
    const warm = userId && validProvider ? peekPlatformGamePrefs(userId) : undefined
    return warm
      ? { userId, pref: prefOf(warm, provider, gameId) }
      : { userId: null, pref: NO_PREF }
  })
  const writes = useRef(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const [goalOpen, setGoalOpen] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  const [confirm, confirmSheet] = useConfirmSheet()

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

  useEffect(() => {
    if (!validProvider || !userId || !gameId) return undefined
    let alive = true
    const painted = peekPlatformGamePrefs(userId) !== undefined
    getPlatformGamePrefsCached(userId)
      .then((map) => {
        // A save in flight owns the screen; its own result is the truth.
        if (!alive || writes.current > 0) return
        const pref = prefOf(map, provider, gameId)
        runAfterSlide(
          () => {
            if (!alive || writes.current > 0) return
            setPrefsState((prev) =>
              prev.userId === userId && sameData(prev.pref, pref) ? prev : { userId, pref },
            )
          },
          { placeholder: !painted },
        )
      })
      .catch((err) => {
        console.error('[achievements] game prefs failed:', err)
      })
    return () => {
      alive = false
    }
  }, [userId, provider, gameId, validProvider])

  const prefsReady = prefsState.userId === userId && Boolean(userId)
  const pref = prefsReady ? prefsState.pref : NO_PREF
  const prefRef = useRef(pref)
  prefRef.current = pref

  // Optimistic: the screen changes at once; on a failed write only the keys
  // this change touched go back, with a toast.
  const writePref = useCallback(
    async (patch) => {
      if (!userId) return
      const before = prefRef.current
      const keys = Object.keys(patch)
      setPrefsState({ userId, pref: { ...before, ...patch } })
      writes.current += 1
      try {
        await setPlatformGamePref(provider, gameId, patch)
        // Refresh the cached read so a later Back paints the saved values.
        getPlatformGamePrefsCached(userId, { force: true }).catch(() => {})
      } catch (err) {
        console.error('[achievements] game pref save failed:', err)
        setPrefsState((prev) => ({
          userId,
          pref: {
            ...prev.pref,
            ...Object.fromEntries(keys.map((k) => [k, before[k]])),
          },
        }))
        showToast(SAVE_ERROR, 'error')
      } finally {
        writes.current -= 1
      }
    },
    [userId, provider, gameId],
  )

  const toggleGoal = () => {
    hapticImpact('Light')
    // Turning the goal off drops its date too.
    writePref(pref.goal ? { goal: false, goalDate: null } : { goal: true })
  }

  const togglePin = () => {
    hapticImpact('Light')
    writePref({ pinned: !pref.pinned })
  }

  const toggleHidden = async () => {
    if (!pref.hidden) {
      const ok = await confirm({
        title: 'Hide this game?',
        message: "Other people won't see this game or its achievements. You still will.",
        confirmLabel: 'Hide',
      })
      if (!ok) return
    }
    hapticImpact('Light')
    writePref({ hidden: !pref.hidden })
  }

  // Logs a session the way GameSessions' "Log a session" does: the same
  // logSession write, success haptic and toast (with XP refs), error toast
  // with Retry.
  const handleLogSubmit = useCallback(({ game: targetGame, hours, notes, mood }) => {
    logSession({
      gameId: targetGame.id,
      hours,
      notes,
      mood,
      gameTitle: targetGame.title,
      gameImage: targetGame.image,
    }).then((result) => {
      if (result) {
        hapticSuccess()
        showToast(`Logged ${hours}h`, 'success', null, null, null, {
          image: targetGame.image || null,
          sub: targetGame.title,
          tone: 'saved',
          xp: [
            { source: 'session', ref: String(result.sessionRow.id) },
            ...(result.journalEntry?.id
              ? [{ source: 'journal', ref: String(result.journalEntry.id) }]
              : []),
          ],
        })
      } else {
        showToast("Couldn't log your session", 'error', 5000, {
          label: 'Retry',
          onClick: () => handleLogSubmit({ game: targetGame, hours, notes, mood }),
        }, null, { sub: targetGame.title })
      }
    })
  }, [])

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
  // "With notes" is the owner's chip: a visitor's saved choice falls back to All.
  const activeChip = chip === 'notes' && !isOwnProfile ? 'all' : chip
  const list = useMemo(
    () => filterAchievements(items, { tab, chip: activeChip, noteKeys }),
    [items, tab, activeChip, noteKeys],
  )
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
  const goalText = goalLine(pref.goalDate)
  let emptyLine = 'Nothing here yet'
  if (tab === 'locked' && lockedCount === 0 && progress.unlocked < progress.total) {
    emptyLine = "This platform doesn't list the locked ones for this game."
  }

  const coverId = game?.igdbGameId ?? null
  const coverUrl = coverId && cover.id === coverId ? cover.url : null
  const coverLoading = Boolean(coverId) && cover.id !== coverId

  // Owner only: the "..." menu and everything it opens.
  const canManage = isOwnProfile && Boolean(game) && !missing && !failed
  const menuItems = [
    {
      icon: <Target aria-hidden="true" />,
      label: pref.goal ? 'Stop going for 100%' : 'Going for 100%',
      onClick: toggleGoal,
    },
    {
      icon: <Pin aria-hidden="true" />,
      label: pref.pinned ? 'Unpin' : 'Pin to top',
      onClick: togglePin,
    },
    {
      icon: pref.hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />,
      label: pref.hidden ? 'Show on my profile' : 'Hide from my profile',
      onClick: toggleHidden,
    },
  ]
  const logGame = game?.igdbGameId
    ? { id: game.igdbGameId, title: game.title, image: coverUrl }
    : null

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

        {pref.goal ? (
          <div className="ach-game__goal">
            <Target className="ach-game__goal-icon" size={18} aria-hidden="true" />
            {progress.complete ? (
              <span className="ach-game__goal-text">
                <b>100% complete</b>
              </span>
            ) : (
              <>
                <span className="ach-game__goal-text">
                  <b>Going for 100%</b>
                  {goalText ? <span>{` · ${goalText}`}</span> : null}
                </span>
                {isOwnProfile ? (
                  <AchTextAction onClick={() => setGoalOpen(true)}>Edit</AchTextAction>
                ) : null}
              </>
            )}
          </div>
        ) : null}

        {isOwnProfile && pref.hidden ? (
          <p className="ach-game__hidden">
            <EyeOff size={14} aria-hidden="true" />
            <span>Hidden from your profile</span>
          </p>
        ) : null}

        {game.igdbGameId ? (
          isOwnProfile ? (
            <div className="ach-game__actions">
              <AchButton fullWidth icon={<Plus />} onClick={() => setLogOpen(true)}>
                Log session
              </AchButton>
              <AchButton
                fullWidth
                iconAfter={<LuChevronRight />}
                onClick={() => navigate(`/game/${game.igdbGameId}`)}
              >
                Game page
              </AchButton>
            </div>
          ) : (
            <AchButton
              fullWidth
              iconAfter={<LuChevronRight />}
              onClick={() => navigate(`/game/${game.igdbGameId}`)}
            >
              Game page
            </AchButton>
          )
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
                  hasNote={noteKeys.has(itemKey(item))}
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
          <AchChip selected={activeChip === 'all'} onClick={() => pickChip('all')}>
            All
          </AchChip>
          <AchChip selected={activeChip === 'rare'} onClick={() => pickChip('rare')}>
            Rare and up
          </AchChip>
          {isOwnProfile ? (
            <AchChip selected={activeChip === 'notes'} onClick={() => pickChip('notes')}>
              With notes
            </AchChip>
          ) : null}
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
                  hasNote={noteKeys.has(itemKey(item))}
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
        {canManage ? (
          <AchIconButton
            label="More"
            icon={<MoreVertical aria-hidden="true" />}
            disabled={!prefsReady}
            onClick={() => setMenuOpen(true)}
          />
        ) : (
          <span className="ach-page__spacer" aria-hidden="true" />
        )}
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
        canAct={isOwnProfile}
        marks={marks}
        showcase={showcaseCtx}
      />

      {isOwnProfile ? (
        <AchievementShowcaseModal
          isOpen={showcaseOpen}
          onClose={() => setShowcaseOpen(false)}
          userId={userId}
          picks={showcaseState.picks}
          sections={showcaseState.sections}
          showcaseMode={showcaseState.showcaseMode}
          onSaved={showcaseState.onSaved}
        />
      ) : null}

      {canManage ? (
        <>
          <MenuSheet
            isOpen={menuOpen}
            onClose={() => setMenuOpen(false)}
            title={game.title || 'Game'}
            items={menuItems}
          />
          <AchievementGoalModal
            isOpen={goalOpen}
            onClose={() => setGoalOpen(false)}
            goalDate={pref.goalDate}
            onSave={(goalDate) => writePref({ goalDate })}
          />
          {logGame ? (
            <LogSheet
              isOpen={logOpen}
              onClose={() => setLogOpen(false)}
              game={logGame}
              onLogIt={handleLogSubmit}
            />
          ) : null}
          {confirmSheet}
        </>
      ) : null}
    </div>
  )
}

export default AchievementGamePage
