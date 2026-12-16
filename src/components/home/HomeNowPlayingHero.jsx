import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { formatDistanceToNowStrict } from 'date-fns'
import { LuClock, LuCheck } from 'react-icons/lu'
import { ArrowLeftRight, CircleHelp, Gamepad2, ChevronRight, History, MoreHorizontal } from 'lucide-react'
import ActionSheet from '../ActionSheet'
import HomeNowPlayingPicker from './HomeNowPlayingPicker'
import { getDominantColor, peekDominantColor } from '../../services/colorExtract'
import { setHomeNowPlayingGameId } from '../../services/userSettingsService'
import { getManualSessionsForGame } from '../../services/sessionService'
import { getCachedTimeToBeatSync } from '../../services/timeToBeatService'
import { COVER_FALLBACK } from '../../utils/coverFallback'
import { getGameNavStub } from '../../utils/gameNavStub'
import { openQaAsk, qaGamePreset } from '../../pages/qa/qaComposer'
import './HomeNowPlayingHero.css'

function humanTimeAgo(dateStr) {
  if (!dateStr) return null
  try {
    return formatDistanceToNowStrict(new Date(dateStr), { addSuffix: true })
  } catch {
    return null
  }
}

function buildHeroSubline(sessions, mainStoryHours) {
  if (sessions == null) return null

  const segments = []
  const sessionCount = sessions.length
  const totalHours = Math.round(
    sessions.reduce((sum, s) => sum + (Number(s.hours) || 0), 0)
  )

  if (sessionCount === 0) {
    segments.push('Just started')
    segments.push('0h logged')
  } else {
    const lastDate = sessions[0]?.playedOn || sessions[0]?.createdAt || sessions[0]?.startedAt
    const relative = humanTimeAgo(lastDate)
    if (relative) segments.push(`Last played ${relative}`)
    if (totalHours > 0) segments.push(`${totalHours}h logged`)
  }

  if (mainStoryHours != null) {
    segments.push(`Main story ~${mainStoryHours}h`)
  }

  return segments.length ? segments.join(' · ') : null
}

function readMainStoryHours(gameId) {
  if (gameId == null) return null
  const cached = getCachedTimeToBeatSync(gameId)
  if (cached?.normallySeconds == null) return null
  return Math.round(cached.normallySeconds / 3600)
}

// Progress already on the library row. Used while a swap's sessions are
// still on the way, so the status line doesn't collapse into a skeleton.
function lineFromProgress(game, mainStoryHours) {
  if (!game) return null
  const segments = []
  const hours = Number(game.hoursPlayed)
  if (hours > 0) {
    const relative = humanTimeAgo(game.lastPlayedAt)
    if (relative) segments.push(`Last played ${relative}`)
    segments.push(`${Math.round(hours)}h logged`)
  } else {
    // No time logged yet. Moving a game to Currently Playing stamps
    // lastPlayedAt with "now", so a game picked a moment ago read "Last played
    // 0 seconds ago" here and then flipped to "Just started" when its (empty)
    // session list arrived. Say what buildHeroSubline will say for no
    // sessions, so the line does not change.
    segments.push('Just started')
    segments.push('0h logged')
  }
  if (mainStoryHours != null) segments.push(`Main story ~${mainStoryHours}h`)
  return segments.length ? segments.join(' · ') : null
}

// Sessions already fetched this app session, keyed by game id. A swap back
// to a game paints its line immediately instead of a status skeleton.
const sessionCache = new Map()

// ── Backlog nudge — fallback #2, shown when there's no active Playing game ──

function BacklogNudge({ game, onOpen }) {
  return (
    <button type="button" className="nph-backlog" onClick={onOpen}>
      {game?.image ? (
        <img
          src={game.image}
          alt=""
          className="nph-backlog__cover"
          loading="lazy"
          onError={(e) => { e.target.src = COVER_FALLBACK }}
        />
      ) : (
        <div className="nph-backlog__icon" aria-hidden="true">
          <Gamepad2 size={20} />
        </div>
      )}
      <div className="nph-backlog__meta">
        <span className="nph-backlog__title">Start something from your backlog</span>
        {game?.title && <span className="nph-backlog__sub">{game.title} is waiting</span>}
      </div>
      <ChevronRight size={16} aria-hidden="true" className="nph-backlog__chevron" />
    </button>
  )
}

/**
 * HomeNowPlayingHero — the "Now Playing" hero surfaced directly under
 * Home's compact header.
 *
 * Fallback rotation (never an empty shell):
 *   1. `activeGame` — cover, title, "Just started" or relative last-
 *      played time, and Log a session / Finish.
 *   2. `backlogGame` — slim nudge when there's no active game but the
 *      backlog isn't empty.
 *   3. Neither — renders null. The parent hides the section wrapper.
 *
 * Finish calls `onFinish` (Home's handleFinishedIt → setGameStatus
 * 'played'). This component does not write status itself.
 *
 * Props:
 *   activeGame    { id, title, image, lastPlayedAt } | null
 *   backlogGame   { id, title, image } | null
 *   onLogSession  (game) => void — opens the one LogSheet modal
 *   onFinish      (game) => void — Home's handleFinishedIt
 *   pinned        boolean — a home game has been chosen and is still
 *                 Currently Playing. Shows "Show my latest game".
 */
function HomeNowPlayingHero({ activeGame, backlogGame, onLogSession, onFinish, pinned = false }) {
  const navigate = useNavigate()
  const [fetchedColor, setFetchedColor] = useState(null)
  const [colorFor, setColorFor] = useState(null)
  const [finishing, setFinishing] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [sessionTick, setSessionTick] = useState(0)
  const arrival = useRef({ id: null, quiet: false })
  // No usable IGDB id (or title) means Ask could not name the game: no action.
  const canAsk = !!activeGame && qaGamePreset(activeGame) != null

  useEffect(() => {
    let cancelled = false
    const image = activeGame?.image
    if (!image) return undefined
    const peeked = peekDominantColor(image)
    if (peeked !== undefined) return undefined
    getDominantColor(image).then((c) => {
      if (cancelled) return
      setColorFor(image)
      setFetchedColor(c)
    })
    return () => { cancelled = true }
  }, [activeGame?.image])

  useEffect(() => {
    let cancelled = false
    const gameId = activeGame?.id
    if (gameId == null) return undefined

    const fetchSessions = () => {
      getManualSessionsForGame(gameId).then((rows) => {
        if (cancelled) return
        const id = String(gameId)
        const previous = sessionCache.get(id)
        sessionCache.set(id, rows)
        if (previous !== rows) setSessionTick((tick) => tick + 1)
      })
    }

    fetchSessions()
    window.addEventListener('libraryUpdated', fetchSessions)
    window.addEventListener('activityUpdated', fetchSessions)
    return () => {
      cancelled = true
      window.removeEventListener('libraryUpdated', fetchSessions)
      window.removeEventListener('activityUpdated', fetchSessions)
    }
  }, [activeGame?.id])

  const moreItems = useMemo(() => {
    if (!activeGame) return []
    const items = [
      {
        icon: <ArrowLeftRight size={18} aria-hidden="true" />,
        label: 'Change game',
        onClick: () => setPickerOpen(true),
      },
    ]
    if (pinned) {
      items.push({
        icon: <History size={18} aria-hidden="true" />,
        label: 'Show my latest game',
        onClick: () => setHomeNowPlayingGameId(null),
      })
    }
    items.push({
      icon: <LuCheck size={18} aria-hidden="true" />,
      label: 'Finish',
      detail: 'Marks it Played',
      disabled: finishing,
      onClick: () => {
        if (finishing) return
        setFinishing(true)
        onFinish?.(activeGame)
        setFinishing(false)
      },
    })
    if (canAsk) {
      items.push({
        icon: <CircleHelp size={18} aria-hidden="true" />,
        label: 'Stuck? Ask',
        detail: 'Ask the community about this game',
        onClick: () => openQaAsk({ game: activeGame }),
      })
    }
    return items
  }, [activeGame, canAsk, finishing, onFinish, pinned])

  if (!activeGame) {
    if (!backlogGame) return null
    return (
      <BacklogNudge
        game={backlogGame}
        onOpen={() => navigate(`/game/${backlogGame.id}`, { state: getGameNavStub(backlogGame) })}
      />
    )
  }

  const gameId = String(activeGame.id)
  if (arrival.current.id !== gameId) {
    arrival.current = { id: gameId, quiet: arrival.current.id != null }
  }
  const peeked = activeGame.image ? peekDominantColor(activeGame.image) : undefined
  const color = peeked !== undefined
    ? peeked
    : colorFor === activeGame.image
      ? fetchedColor
      : null
  const dominantStyle = color
    ? { '--dominant-rgb': `${color.r} ${color.g} ${color.b}` }
    : undefined
  const sessions = sessionCache.has(gameId) ? sessionCache.get(gameId) : null
  const mainStoryHours = readMainStoryHours(activeGame.id)
  const line = sessions != null
    ? buildHeroSubline(sessions, mainStoryHours)
    : arrival.current.quiet
      ? lineFromProgress(activeGame, mainStoryHours)
      : null
  const showStatusSkeleton = !line && !arrival.current.quiet && sessionTick >= 0

  const goToGame = () => {
    navigate(`/game/${activeGame.id}`, { state: getGameNavStub(activeGame) })
  }

  const handleLogSession = (e) => {
    e.stopPropagation()
    onLogSession(activeGame)
  }

  const handleOpenMore = (e) => {
    e.stopPropagation()
    setMoreOpen(true)
  }

  return (
    <>
      <section
        className={`nph${color ? ' nph--tinted' : ''}`}
        style={dominantStyle}
        aria-label={`Now playing: ${activeGame.title}`}
      >
        <button
          type="button"
          className="nph__upper"
          onClick={goToGame}
          aria-label={`View ${activeGame.title}`}
        >
          <img
            src={activeGame.image || COVER_FALLBACK}
            alt=""
            className="nph__cover"
            loading="eager"
            onError={(e) => { e.target.src = COVER_FALLBACK }}
          />
          <div className="nph__meta">
            <span className="nph__eyebrow">Now Playing</span>
            <h2 className="nph__title">{activeGame.title}</h2>
            <div className="nph__status">
              {line ? (
                <span className="nph__status-text">{line}</span>
              ) : showStatusSkeleton ? (
                <span className="skeleton nph__status-skeleton" aria-hidden="true" />
              ) : null}
            </div>
          </div>
        </button>

        <div className="nph__lower">
          <button type="button" className="nph__btn nph__btn--primary" onClick={handleLogSession}>
            <LuClock size={18} aria-hidden="true" />
            Log a session
          </button>
          <button
            type="button"
            className="nph__more"
            onClick={handleOpenMore}
            aria-label={`More for ${activeGame.title}`}
          >
            <MoreHorizontal size={22} aria-hidden="true" />
          </button>
        </div>
      </section>

      <ActionSheet
        isOpen={moreOpen}
        onClose={() => setMoreOpen(false)}
        title={activeGame.title}
        items={moreItems}
      />
      <HomeNowPlayingPicker
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        showingId={activeGame.id}
      />
    </>
  )
}

export default HomeNowPlayingHero
